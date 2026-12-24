#!/usr/bin/env bash
# Disposable runner only. Neither application nor database publishes a port.
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} == 1 ]] || exit 64
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH BUILDX_BUILDER BUILDKIT_HOST
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
token=$(cat /proc/sys/kernel/random/uuid)
image="lab-wordpress:$token"
cleanup(){
 trap - EXIT
 for id in "${php:-}" "${db:-}"; do
  if [[ -n $id ]]; then docker rm -fv "$id" >/dev/null || true; fi
 done
 if [[ -n ${volume:-} ]]; then docker volume rm "$volume" >/dev/null || true; fi
 if [[ -n ${network:-} ]]; then docker network rm "$network" >/dev/null || true; fi
 rm -rf -- "$work"
}
trap cleanup EXIT

# All downloads finish before any project exists. Only the internal network
# and immutable image are available when provisioning the WordPress site.
python3 tests/test_wordpress_cache.py
python3 scripts/prepare-wordpress.py --download
docker build --quiet --build-arg WORDPRESS_ENABLED=true -t "$image" docker/php
maria=$(awk '/^    image: mariadb:11[.]4@sha256:/ {print $2}' docker-compose.yml)
[[ $maria =~ ^mariadb:11\.4@sha256:[a-f0-9]{64}$ ]]
docker pull -q "$maria"
network=$(docker network create --internal "wp-$token")
volume=$(docker volume create "wp-$token")
docker run --rm --network none --read-only --user 0:0 --cap-drop ALL --cap-add CHOWN \
 --security-opt no-new-privileges -v "$volume:/site" "$image" chown 1000:1000 /site

openssl rand -hex 32 >"$work/root"
chmod 444 "$work/root"
db=$(docker run -d --network "$network" --network-alias database --log-driver none \
 -e MARIADB_ROOT_PASSWORD_FILE=/run/secrets/root -v "$work/root:/run/secrets/root:ro" \
 --memory 384m --memory-swap 384m --cpus .5 --pids-limit 100 "$maria" \
 --innodb-buffer-pool-size=96M --max-connections=50 --performance-schema=OFF \
 --skip-name-resolve --local-infile=0 --max-allowed-packet=20M)
php=$(docker run -d --network "$network" --read-only --user 1000:1000 \
 --name "zh-p-$token" --label "zawertun.project=$token" --label "zawertun.approved-image-ref=zawertun/php:local" \
 --cap-drop ALL --security-opt no-new-privileges --log-driver none --pids-limit 64 \
 --memory 128m --memory-swap 128m --cpus .25 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000 \
 --mount "type=volume,source=$volume,target=/var/www/html,volume-nocopy" "$image")
[[ $(docker network inspect -f '{{.Internal}} {{len .Containers}}' "$network") == 'true 2' ]]
docker exec "$php" php -r '
 require "/usr/local/share/zsti-wordpress/wp-includes/version.php";
 if ($wp_local_package !== "pl_PL" || version_compare(PHP_VERSION, $required_php_version, "<")) exit(1);
 foreach (array_merge($required_php_extensions, ["mysqli", "pdo_mysql"]) as $extension) {
   if (!extension_loaded($extension)) {fwrite(STDERR,"Missing PHP extension: $extension\n"); exit(1);}
 }
'
cd apps/backend
timeout -k 10 240 node --import tsx ../../tests/wordpress-docker/install.mjs "$db" "$php" "$work/root"
[[ $(docker exec "$php" stat -c '%u:%g:%a' /var/www/html/wp-config.php) == '1000:1000:600' ]]
for id in "$db" "$php"; do
 [[ $(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}} {{len .HostConfig.PortBindings}}' "$id") == 'true false 0' ]]
done
