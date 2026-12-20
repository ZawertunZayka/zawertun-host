#!/usr/bin/env bash
# Independent of the browser fixture. Exercise the real nginx/FPM/OpenSSH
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
cleanup(){
 trap - EXIT
 for id in "${containers[@]}"; do docker rm -f "$id" >/dev/null || true; done
 for net in "${networks[@]}"; do docker network rm "$net" >/dev/null || true; done
 rm -rf -- "$work"
}
trap cleanup EXIT
for kind in net2ftp net2ftp-sftp net2ftp-gateway; do
 docker build --quiet -t "lab-$kind:$token" "docker/$kind"
done
declare -A gateway private sftp
for side in a b; do
 id=$(cat /proc/sys/kernel/random/uuid)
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
 # Exercise the fixed private transport independently from FPM. Diagnostics
 # include only the exception type and source location, never arguments.
 docker exec "$app" php -d auto_prepend_file= -r '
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
  docker exec "$app" php -d auto_prepend_file= -r '
   $_SERVER["HTTP_HOST"]="localhost";
   $_SERVER["REMOTE_ADDR"]="127.0.0.1";
   $_SERVER["SCRIPT_NAME"]=$_SERVER["PHP_SELF"]="/index.php";
   $_SERVER["REQUEST_URI"]="/client";
   $_SERVER["HTTP_X_ZH_STANDALONE"]="1";
   $_SERVER["HTTP_X_ZH_BRIDGE"]=str_repeat("a",64);
   register_shutdown_function(function() {
    $error=error_get_last();
    if($error)fwrite(STDERR,"Net2FTP PHP ".basename($error["file"]).":".$error["line"]." type=".$error["type"]."\n");
   });
   try{require "/usr/local/lib/net2ftp-bootstrap.php";require "index.php";}
   catch(Throwable $e){fwrite(STDERR,get_class($e)." ".basename($e->getFile()).":".$e->getLine()."\n");}
  ' >/dev/null
  echo 'Missing project listing' >&2; exit 1
 fi
 ! grep -q "marker-$other.txt" "$work/list" || exit 1
 grep -q 'name="BrowseForm"' "$work/list"
 grep -q "proof = '$bridge'" "$work/list"
 status=$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "${gateway[$side]}/skins/shinra/missing.css")
 [[ $status == 404 ]]
 head -c 8192 /dev/urandom >"$work/transfer"
 request -F state=upload -F screen=2 -F directory=/files -F "file[]=@$work/transfer;filename=transfer-$side.bin" "${gateway[$side]}/client" >"$work/response"
 docker exec -u 1000:1000 "${sftp[$side]}" cat "/srv/files/transfer-$side.bin" >"$work/result"
 cmp "$work/transfer" "$work/result"
 docker exec -u 1000:1000 "${sftp[$other]}" test ! -e "/srv/files/transfer-$side.bin"
 [[ $(docker network inspect -f '{{.Internal}} {{len .Containers}}' "${private[$side]}") == 'true 3' ]]
done
for c in "${containers[@]}"; do
 [[ $(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.State.Running}} {{.State.OOMKilled}} {{len .HostConfig.PortBindings}}' "$c") == 'true true false 0' ]]
done
echo 'PASS two distinct Net2FTP projects, private networks, real gateways, binary upload and no published ports'
