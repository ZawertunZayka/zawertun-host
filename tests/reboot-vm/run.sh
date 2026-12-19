#!/usr/bin/env bash
# No host Docker socket, guest login, shared folders, TAP or port forwards.
set -euo pipefail
umask 077
[[ $EUID != 0 && $(uname -m) == x86_64 && -w /dev/kvm ]] || {
  echo 'Run as a non-root x86_64 user with KVM access.' >&2; exit 64; }
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
case ${ZH_BOOT_POOLS:-1} in
  1) size=18G ;;
  300) size=184G ;;
  *) echo 'Use ZH_BOOT_POOLS=1 or 300.' >&2; exit 64 ;;
esac
case ${ZH_BOOT_SERVICES:-0} in
  0) ;;
  1) command -v skopeo >/dev/null || { echo 'Install skopeo for the services profile.' >&2; exit 64; } ;;
  *) echo 'Use ZH_BOOT_SERVICES=0 or 1.' >&2; exit 64 ;;
esac
artifacts=
if [[ $# -gt 0 ]]; then
  artifacts=$(realpath -e -- "$1")
  [[ -d $artifacts ]]
fi
work=$(mktemp -d /tmp/zh-reboot-XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
mkdir seed
printf '%s\n' "${ZH_BOOT_POOLS:-1}" >seed/pools
# Copy to private files before validating and using externally supplied inputs.
fetch(){
  if [[ -n $artifacts ]]; then
    cp -- "$artifacts/$1" "$3"
  else
    curl -q --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 900 -o "$3" "$2"
  fi
}
fetch ubuntu.img https://cloud-images.ubuntu.com/releases/26.04/release-20261212/ubuntu-26.04-server-cloudimg-amd64.img base.img
echo '3deac6366b7ab3a2f0c60e96292362ec707ea245c8a5d3cbdff02f5afaa6f1c0  base.img' | sha256sum --check
while read -r hash file; do
  name=${file##*/}
  fetch "packages/$name" "https://download.docker.com/linux/ubuntu/$file" "seed/$name"
  printf '%s  %s\n' "$hash" "seed/$name" | sha256sum --check
done <"$here/docker.lock"
if [[ ${ZH_BOOT_SERVICES:-0} == 1 ]]; then
  # Only the reviewed Linux amd64 manifests, never a floating tag.
  while read -r name version parent digest; do
    definition="$root/docker-compose.yml"
    [[ $name != php ]] || definition="$root/docker/php/Dockerfile"
    grep -Fq "$name:$version@sha256:$parent" "$definition" || {
      echo "Image lock out of date for $name" >&2; exit 1; }
    src="docker://docker.io/library/$name@sha256:$digest"
    if [[ -n $artifacts ]]; then
      src="dir:$artifacts/images/$name"
    fi
    skopeo copy --quiet --preserve-digests --digestfile "$name.digest" "$src" \
      "oci-archive:seed/$name.tar:localhost/zh-lab-$name"
    [[ $(<"$name.digest") == "sha256:$digest" ]] || {
      echo "Unexpected manifest for $name" >&2; exit 1; }
  done <"$here/services.lock"
  cp "$root/docker/php/"{pool.conf,php.ini} "$here/services.py" seed/
fi
cp "$root/scripts/"{storage,storage_policy,shared_account_storage,init-env,configure-storage-policy}.py seed/
cp "$root/.env.example" seed/env-template
cp "$root/infra/ubuntu/"{network-guard.sh,zawertun-storage.service,zawertun-host-guard.service,docker.service.d/zawertun.conf} seed/
cp "$here/setup.sh" seed/user-data
cp "$here/check.py" seed/
printf 'instance-id: zh-boot-lab\nlocal-hostname: zh-boot-lab\n' >seed/meta-data
# An internal dummy link for network-online.target. No external
# DHCP/DNS dependencies, host route, TAP, bridge or port forwarding.
cat >seed/network-config <<'NET'
version: 2
dummy-devices:
  lab0:
    addresses: [192.0.2.10/24]
    nameservers:
      addresses: [192.0.2.10]
NET
xorriso -as mkisofs -quiet -V cidata -J -r -o seed.iso seed
qemu-img create -q -f qcow2 -F qcow2 -b "$work/base.img" boot.qcow2 "$size"
# Limit any individual file grown by QEMU to 3 GiB, including the sparse overlay.
ulimit -f 3145728
for phase in provision restored fenced recovered; do
  echo "Booting $phase"
  options=(-accel kvm -cpu host -smp 2 -m 2048
      -nodefaults -display none -nic none -monitor none -no-reboot
      -smbios type=1,serial=ZH-DISPOSABLE-REBOOT
      -drive if=virtio,format=qcow2,file=boot.qcow2,discard=unmap,detect-zeroes=unmap
      -drive media=cdrom,readonly=on,file=seed.iso,format=raw
      -serial "file:$phase.log" -serial "file:$phase.result")
  if [[ $phase == restored && ${ZH_BOOT_POOLS:-1} == 300 ]]; then
    # Extra cold boot. Kill only a child created by this invocation.
    python3 "$here/interrupt.py" "${options[@]}"
  fi
  if ! timeout -k 8 650 qemu-system-x86_64 "${options[@]}" ||
     ! grep -aq "ZH_BOOT_OK $phase " "$phase.result"; then
    echo "Failed at $phase" >&2
    { grep -aiE 'ZH_SETUP|error:|failed to start|dependency failed|Traceback|ordering cycle' "$phase.log" || true
      tail -c 7200 "$phase.result"
    } | grep -aviE 'ssh|key|ed255|rsa|ecdsa|fingerprint' | tr -cd '\11\12\15\40-\176' >&2
    exit 1
  fi
  if [[ ${ZH_BOOT_SERVICES:-0} == 1 && $phase != fenced ]]; then
    grep -aq "ZH_BOOT_OK $phase .* postgres=ok mariadb=ok php=ok rows_per_db=" "$phase.result"
  fi
  grep -aoE "ZH_BOOT_OK $phase [a-z0-9_= .-]+" "$phase.result"
done
