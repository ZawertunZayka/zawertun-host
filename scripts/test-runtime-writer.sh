#!/usr/bin/env bash
# Real image/entrypoint regression on an explicitly disposable GitHub runner.
set -euo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${CI:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted || ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} != 1 ]]; then
  echo 'An explicitly disposable GitHub-hosted Docker runner is required.' >&2; exit 64
fi
repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
docker(){ command timeout --kill-after=5s 45s docker --host unix:///var/run/docker.sock "$@"; }
token=$(python3 -c 'import uuid; print(uuid.uuid4())')
image="zawertun-disposable/runtime-writer:$token"
first='' second='' writer='' sockets=''
label=zawertun.disposable-writer
cleanup(){
  local result=$? failed=0 item
  trap - EXIT INT TERM
  set +e
  for item in "$first" "$second"; do
    [[ -z $item ]] && continue
    if [[ $(docker inspect "$item" --format "{{index .Config.Labels \"$label\"}}") == "$token" ]]; then
      docker rm -f "$item" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned writer-test container' >&2; failed=1; fi
  done
  for item in "$writer" "$sockets"; do
    [[ -z $item ]] && continue
    if [[ $(docker volume inspect "$item" --format "{{index .Labels \"$label\"}}") == "$token" ]]; then
      docker volume rm "$item" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned writer-test volume' >&2; failed=1; fi
  done
  if docker image inspect "$image" >/dev/null 2>&1; then
    if [[ $(docker image inspect "$image" --format "{{index .Config.Labels \"$label\"}}") == "$token" ]]; then
      docker image rm "$image" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned writer-test image' >&2; failed=1; fi
  fi
  if (( result == 0 && failed != 0 )); then result=1; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
command timeout --kill-after=10s 600s docker --host unix:///var/run/docker.sock build \
  --label "$label=$token" --tag "$image" "$repo/apps/runtime"
writer=$(docker volume create --label "$label=$token" "zh-writer-test-$token")
sockets=$(docker volume create --label "$label=$token" "zh-writer-socket-test-$token")
create(){
  docker create --label "$label=$token" --restart=no --network none --read-only \
    --cap-drop ALL --security-opt no-new-privileges:true --memory 96m --pids-limit 32 \
    --volume "$writer:/run/zawertun-writer" --volume "$sockets:/run/zawertun-runtime" \
    --volume /var/run/docker.sock:/var/run/docker.sock "$image"
}
probe(){
  docker exec "$1" node -e "require('node:http').get({socketPath:'/run/zawertun-runtime/runtime.sock',path:'/_ping'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))" >/dev/null 2>&1
}
ready(){
  for _ in {1..30}; do
    if probe "$1"; then return; fi
    sleep 1
  done
  echo 'Runtime writer test did not become ready' >&2
  docker logs "$1" >&2 || true
  return 1
}
first=$(create); second=$(create)
docker start "$first" >/dev/null
ready "$first"
docker exec "$first" apk info -v flock
# Second writer must fail BEFORE unlinking the first broker's Unix socket.
docker start "$second" >/dev/null
[[ $(docker wait "$second") == 75 ]] || { echo 'Second writer was not excluded' >&2; exit 1; }
probe "$first"
# This lab issued only completed Docker ping calls; no pending mutations/sessions.
docker kill --signal KILL "$first" >/dev/null
[[ $(docker wait "$first") == 137 ]]
docker start "$second" >/dev/null
ready "$second"
# The production entrypoint must also take the graceful broker drain path.
# Only completed ping calls occurred; no mutation/session quiescence is inferred.
docker kill --signal TERM "$second" >/dev/null
[[ $(docker wait "$second") == 0 ]] || { echo 'Idle SIGTERM drain did not exit cleanly' >&2; exit 1; }
docker start "$first" >/dev/null
ready "$first"
docker kill --signal TERM "$first" >/dev/null
[[ $(docker wait "$first") == 0 ]]
echo 'Verified real Node writer exclusion, intact live socket, SIGKILL recovery and idle SIGTERM drain/reacquisition'
