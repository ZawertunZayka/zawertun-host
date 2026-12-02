#!/bin/bash
set -euo pipefail
umask 077
[[ ${ZAWERTUN_DISPOSABLE_STACK:-} == true && -f /etc/zsti-disposable-test && $EUID -eq 0 ]] || {
  echo 'Run only as root in the explicitly disposable test VM.' >&2
  exit 1
}
[[ $(getenforce) == Enforcing ]] || { echo 'SELinux Enforcing is required.' >&2; exit 1; }
docker image inspect zawertun/net2ftp-sftp:local zawertun/net2ftp:local >/dev/null
fixture_root=$(mktemp -d /run/zsti-net2ftp-smoke-XXXXXXXX)
suffix=${fixture_root##*-}
network="zsti-n2f-smoke-$suffix"
app="zsti-n2f-app-$suffix"
sftp="zsti-n2f-sftp-$suffix"
keys="zsti-n2f-keys-$suffix"
cleanup() {
  local result=$?
  trap - EXIT
  set +e
  if ((result)); then
    docker logs --tail 30 "$app" >&2
    docker logs --tail 30 "$sftp" >&2
  fi
  docker rm -f "$app" "$sftp" >/dev/null 2>&1
  docker volume rm "$keys" >/dev/null 2>&1
  docker network rm "$network" >/dev/null 2>&1
  rm -rf -- "$fixture_root"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
install -d -m 755 "$fixture_root/files"
chown 1000:1000 "$fixture_root/files"
openssl rand -base64 32 > "$fixture_root/sftp-password"
chmod 444 "$fixture_root/sftp-password"
docker network create --internal --driver bridge --opt "com.docker.network.bridge.name=zhprobe${suffix:0:8}" "$network" >/dev/null
docker volume create "$keys" >/dev/null
docker run -d --name "$sftp" --network "$network" --network-alias zh-sftp \
  --read-only --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add SETUID --cap-add SETGID --cap-add SYS_CHROOT \
  --security-opt no-new-privileges --memory 32m --memory-swap 32m --cpus .1 --pids-limit 24 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=8m \
  --tmpfs /run/sshd:rw,nosuid,nodev,noexec,size=1m \
  --tmpfs /run/auth:rw,nosuid,nodev,noexec,size=1m,mode=700 \
  -v "$fixture_root/files:/srv/files:rw,z" -v "$keys:/keys" \
  -v "$fixture_root/sftp-password:/run/secrets/sftp-password:ro,z" \
  zawertun/net2ftp-sftp:local >/dev/null
docker run -d --name "$app" --network "$network" \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 128m --memory-swap 128m --cpus .25 --pids-limit 48 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82 \
  --tmpfs /var/www/html/temp:rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82 \
  --tmpfs /var/www/html/logs:rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82 \
  -e PROJECT_PATH=/_net2ftp/123e4567-e89b-42d3-a456-426614174000 \
  -v "$fixture_root/sftp-password:/run/secrets/sftp-password:ro,z" \
  zawertun/net2ftp:local >/dev/null
docker exec "$sftp" /usr/sbin/sshd -t -f /etc/ssh/sshd_config
for container in "$app" "$sftp"; do
  [[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.State.Running}} {{.State.OOMKilled}}' "$container") == 'true true false' ]]
  if docker exec -u 0 "$container" sh -c 'touch /etc/.zsti-rootfs-probe' 2>/dev/null; then
    echo 'Container root filesystem accepted a write.' >&2
    exit 1
  fi
done
docker exec -i "$app" php -d auto_prepend_file= <<'PHP'
<?php
require '/var/www/html/plugins/phpseclib/autoload.php';
use phpseclib3\Net\SFTP;
function requireProbe($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}
$password = trim(file_get_contents('/run/secrets/sftp-password'));
$client = null;
for ($attempt = 0; $attempt < 10; $attempt++) {
    try {
        $candidate = new SFTP('zh-sftp', 2222, 3);
        if ($candidate->login('net2ftp', $password)) { $client = $candidate; break; }
    } catch (Throwable $error) { }
    usleep(300000);
}
requireProbe($client !== null, 'The isolated SFTP password login did not succeed.');
$file = '/files/zsti-sftp-probe-' . bin2hex(random_bytes(6)) . '.txt';
$content = bin2hex(random_bytes(32));
try {
    requireProbe($client->put($file, $content), 'SFTP upload failed.');
    requireProbe($client->get($file) === $content, 'SFTP download did not match.');
    requireProbe($client->get('/etc/passwd') === false, 'SFTP escaped the chroot.');
    requireProbe($client->get('/files/../../etc/passwd') === false, 'SFTP traversal escaped the chroot.');
} finally {
    $client->delete($file);
    $client->disconnect();
}
$denied = new SFTP('zh-sftp', 2222, 3);
requireProbe(!$denied->login('net2ftp', 'incorrect-disposable-password'), 'SFTP accepted an incorrect password.');
echo "PASS read-only Net2FTP SFTP login, upload, download, chroot and wrong-password checks\n";
PHP
for container in "$app" "$sftp"; do
  [[ $(docker inspect --format '{{.State.Running}} {{.State.OOMKilled}}' "$container") == 'true false' ]]
done
echo 'PASS isolated Net2FTP image smoke under SELinux Enforcing'
