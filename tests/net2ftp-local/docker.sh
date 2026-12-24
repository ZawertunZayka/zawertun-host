#!/usr/bin/env bash
# Run component and browser tests with the real nginx/FPM/OpenSSH
# images with no published ports, shared key volumes or production files.
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} == 1 ]] || exit 64
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH BUILDX_BUILDER BUILDKIT_HOST
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
token=$(cat /proc/sys/kernel/random/uuid)
containers=()
networks=()
volumes=()
cleanup(){
 trap - EXIT
 for id in "${containers[@]}"; do docker rm -f "$id" >/dev/null || true; done
 for vol in "${volumes[@]}"; do docker volume rm "$vol" >/dev/null || true; done
 for net in "${networks[@]}"; do docker network rm "$net" >/dev/null || true; done
 rm -rf -- "$work"
}
trap cleanup EXIT
for kind in net2ftp net2ftp-sftp net2ftp-gateway; do
 docker build --quiet -t "lab-$kind:$token" "docker/$kind"
done
declare -A gateway private sftp apps
for side in a b; do
 id=$(cat /proc/sys/kernel/random/uuid)
 if [[ $side == a ]]; then id=123e4567-e89b-42d3-a456-426614174000; fi
 private[$side]="private-$id"
 ingress="ingress-$id"
 for net in "${private[$side]}" "$ingress"; do
  networks+=("$(docker network create --internal "$net")")
 done
 openssl rand -hex 32 >"$work/password-$side"
 chmod 444 "$work/password-$side"
 secret="$work/password-$side:/run/secrets/sftp-password:ro"
 flags=(--read-only --cap-drop ALL --security-opt no-new-privileges)
 sftp[$side]=$(docker run -d "${flags[@]}" --network "${private[$side]}" --network-alias zh-sftp \
  --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add SETUID --cap-add SETGID --cap-add SYS_CHROOT \
  --memory 32m --memory-swap 32m --cpus .1 --pids-limit 24 -v "$secret" \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=8m --tmpfs /keys:rw,nosuid,nodev,noexec,size=1m \
  --tmpfs /run/sshd:rw,nosuid,nodev,noexec,size=1m --tmpfs /run/auth:rw,nosuid,nodev,noexec,size=1m,mode=700 \
  --tmpfs /srv/files:rw,nosuid,nodev,noexec,size=4m,uid=1000,gid=1000 "lab-net2ftp-sftp:$token")
 containers+=("${sftp[$side]}")
 app=$(docker run -d "${flags[@]}" --network "${private[$side]}" --network-alias net2ftp \
  --memory 128m --memory-swap 128m --cpus .25 --pids-limit 48 -v "$secret" \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82 \
  --tmpfs /var/www/html/temp:rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82 \
  --tmpfs /var/www/html/logs:rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82 \
  -e "PROJECT_PATH=/_net2ftp/$id" "lab-net2ftp:$token")
 containers+=("$app")
 apps[$side]=$app
 # Exercise the fixed private transport independently from FPM. Diagnostics
 # include only the exception type and source location, never arguments.
 docker exec "$app" php -d auto_prepend_file= -d error_reporting=24575 -r '
  require "/var/www/html/plugins/phpseclib/autoload.php";
  $ssh=new phpseclib3\Net\SFTP("zh-sftp",2222,4);
  try{
   if(!$ssh->login("net2ftp",trim(file_get_contents("/run/secrets/sftp-password")))) exit(2);
   echo "PASS internal SFTP authentication\n";
  }catch(Throwable $e){echo get_class($e)." ".basename($e->getFile()).":".$e->getLine()."\n";exit(3);}
 '

 gate=$(docker run -d "${flags[@]}" --network "$ingress" --memory 16m --memory-swap 16m \
  --cpus .1 --pids-limit 24 --tmpfs /tmp:rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101 \
  -e "PROJECT_ID=$id" "lab-net2ftp-gateway:$token")
 containers+=("$gate")
 ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$ingress\").IPAddress}}" "$gate")
 [[ $ip =~ ^[0-9.]+$ ]]
 gateway[$side]="http://$ip:8080/_net2ftp/$id"
 if [[ $side == a ]]; then export LAB_INGRESS=$ip; fi
 docker network connect --alias zh-n2f-gateway "${private[$side]}" "$gate"
 docker exec -u 1000:1000 "${sftp[$side]}" touch "/srv/files/marker-$side.txt"
done
bridge=$(openssl rand -hex 32)
request(){ curl --noproxy '*' -fsS --max-time 12 -H 'X-ZH-Standalone: 1' -H "X-ZH-Bridge: $bridge" "$@"; }
for side in a b; do
 other=a; if [[ $side == a ]]; then other=b; fi
 for _ in {1..10}; do
  if request "${gateway[$side]}/client" >"$work/list" && grep -q "marker-$side.txt" "$work/list"; then break; fi
  sleep 1
 done
 if ! grep -q "marker-$side.txt" "$work/list"; then
  for c in "${containers[@]}"; do docker inspect -f '{{.State.Status}} oom={{.State.OOMKilled}}' "$c"; docker logs --tail 8 "$c" 2>&1 | grep -E 'nginx:|PHP Fatal|ERROR:|emerg|Permission denied' || true; done
  address=$(docker inspect -f "{{(index .NetworkSettings.Networks \"${private[$side]}\").IPAddress}}" "${apps[$side]}")
  request -o /dev/null -w 'Direct nginx/FPM HTTP %{http_code}\n' "http://$address:8080/client" || true
  echo 'Missing project listing' >&2; exit 1
 fi
 ! grep -q "marker-$other.txt" "$work/list" || exit 1
 grep -q 'name="BrowseForm"' "$work/list"
 grep -q "proof = '$bridge'" "$work/list"
 echo "PASS own project listing $side"
 foreign_path=${gateway[$other]##*/}
 status=$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "${gateway[$side]%/*}/$foreign_path/client")
 [[ $status == 404 ]]
 status=$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "${gateway[$side]}/skins/shinra/missing.css")
 [[ $status == 404 ]]
 head -c 8192 /dev/urandom >"$work/transfer"
 request -F state=upload -F screen=2 -F directory=/files -F "file[]=@$work/transfer;filename=transfer-$side.bin" "${gateway[$side]}/client" >"$work/response"
 docker exec -u 1000:1000 "${sftp[$side]}" cat "/srv/files/transfer-$side.bin" >"$work/result"
 cmp "$work/transfer" "$work/result"
 echo "PASS binary upload $side"
 docker exec -u 1000:1000 "${sftp[$other]}" test ! -e "/srv/files/transfer-$side.bin"
 [[ $(docker network inspect -f '{{.Internal}} {{len .Containers}}' "${private[$side]}") == 'true 3' ]]
done
# The browser reaches the internal gateway through local Caddy forward_auth.
docker exec -u 1000:1000 "${sftp[a]}" sh -ec 'mkdir /srv/files/sub; echo test >/srv/files/probe.txt'
edge_image=$(awk '/^FROM caddy:/{print $2}' infra/caddy/Dockerfile)
edge=$(docker create --network none "$edge_image")
project_containers=("${containers[@]}")
containers+=("$edge")
docker cp "$edge:/usr/bin/caddy" "$work/caddy"
export PATH="$work:$(pg_config --bindir):$PATH"
LAB_SFTP_ID=${sftp[a]} ZAWERTUN_DISPOSABLE_STACK=true bash tests/net2ftp-local/run.sh
docker exec -u 1000:1000 "${sftp[b]}" test ! -e /srv/files/sub
for c in "${project_containers[@]}"; do
 [[ $(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.State.Running}} {{.State.OOMKilled}} {{len .HostConfig.PortBindings}}' "$c") == 'true true false 0' ]]
done
echo 'PASS two distinct Net2FTP projects, private networks, real gateways, binary upload and no published ports'

# Use the production backend image without Docker access, two random project
# roots and a real broker. The previous browser fixture used a fixed gateway.
root=/opt/zawertun-host
[[ ! -e $root && ! -L $root ]] || exit 64
for kind in net2ftp net2ftp-sftp net2ftp-gateway; do
 if docker image inspect "zawertun/$kind:local" >/dev/null 2>&1; then exit 64; fi
 docker tag "lab-$kind:$token" "zawertun/$kind:local"
done
docker build --quiet -t "lab-broker:$token" apps/runtime
docker build --quiet -t "lab-api:$token" apps/backend
first=$(cat /proc/sys/kernel/random/uuid)
second=$(cat /proc/sys/kernel/random/uuid)
sudo -n mkdir -m 700 "$root"
sudo -n mkdir -m 700 "$root/data" "$root/data/projects" "$root/data/net2ftp-secrets"
for id in "$first" "$second"; do
 sudo -n install -d -o 1000 -g 1000 -m 750 "$root/data/projects/$id"
 sudo -n touch "$root/data/projects/$id/marker-$id.txt"
done
# Match Compose's named volumes. Only the broker gets the daemon socket.
sockets=$(docker volume create "zh-lab-sockets-$token")
volumes+=("$sockets")
writer=$(docker volume create "zh-lab-writer-$token")
volumes+=("$writer")
broker=$(docker run -d --network none "${flags[@]}" -v /var/run/docker.sock:/var/run/docker.sock \
 -v "$sockets:/run/zawertun-runtime" -v "$writer:/run/zawertun-writer" "lab-broker:$token")
containers+=("$broker")
control=$(docker network create --internal "control-$token")
networks+=("$control")
cat > "$work/Caddyfile" <<EOF_EDGE
{
 admin off
}
:8080 {
 reverse_proxy /_net2ftp/$first/* zh-n2f-gateway-$first:8080
 reverse_proxy /_net2ftp/$second/* zh-n2f-gateway-$second:8080
}
EOF_EDGE
chmod 444 "$work/Caddyfile"
proxy=$(docker run -d --name zh-caddy --network "$control" -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" "$edge_image")
containers+=("$proxy")
lifecycle(){
 docker run --rm --network none "${flags[@]}" --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \
  -v "$sockets:/run/zawertun-runtime:ro" -v "$root/data/net2ftp-secrets:/run/zawertun-net2ftp-secrets" \
  -v "$PWD/tests/net2ftp-local/broker.mjs:/app/broker.mjs:ro" \
  -e ZAWERTUN_DISPOSABLE_STACK=true -e NET2FTP_ENABLED=true "lab-api:$token" \
  node --import tsx broker.mjs "$first" "$second" "$1"
}
ready=false
for _ in {1..30}; do
 if docker exec "$broker" node -e "require('node:http').get({socketPath:'/run/zawertun-runtime/runtime.sock',path:'/_ping'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))" >/dev/null 2>&1; then
  ready=true
  break
 fi
 sleep 1
done
if ! "$ready"; then
 docker inspect -f 'Broker {{.State.Status}} code={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$broker"
 docker logs --tail 8 "$broker" 2>&1 | grep -E 'writer|Runtime requires|Error:|denied' || true
 exit 1
fi
echo 'PASS runtime broker ping'
proxy_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"control-$token\").IPAddress}}" "$proxy")
[[ $proxy_ip =~ ^[0-9.]+$ ]]
for phase in start recreate recover; do
 lifecycle "$phase"
 for id in "$first" "$second"; do
  for _ in {1..10}; do
   if request "http://$proxy_ip:8080/_net2ftp/$id/client" >"$work/current" && grep -q "marker-$id.txt" "$work/current"; then break; fi
   sleep 1
  done
  grep -q "marker-$id.txt" "$work/current"
  [[ $id == "$first" ]] && foreign=$second || foreign=$first
  ! grep -q "marker-$foreign.txt" "$work/current" || exit 1
 done
done
lifecycle remove
for id in "$first" "$second"; do
 sudo -n unlink "$root/data/projects/$id/marker-$id.txt"
 sudo -n rmdir "$root/data/projects/$id"
done
sudo -n rmdir "$root/data/projects" "$root/data/net2ftp-secrets" "$root/data"
docker stop "$broker" >/dev/null
sudo -n rmdir "$root"
echo 'PASS real RuntimeBroker, Caddy, isolated project lifecycle and repeated cleanup'
