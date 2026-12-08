#!/usr/bin/env bash
set -euo pipefail
format=$1
image=$2
checksum=$3
version=$4
scratch=$(mktemp -d "${RUNNER_TEMP}/concorde-vm.XXXXXX")
vm_pid=
trap 'if [[ -n $vm_pid ]]; then kill -TERM "$vm_pid" 2>/dev/null || true; wait "$vm_pid" || true; fi; rm -rf -- "$scratch"' EXIT

curl --fail --silent --show-error --location --retry 3 "$image" -o "$scratch/base.qcow2"
if [[ ${#checksum} == 128 ]]; then checksum_command=sha512sum; else checksum_command=sha256sum; fi
printf '%s  %s\n' "$checksum" "$scratch/base.qcow2" | "$checksum_command" -c -
qemu-img create -f qcow2 -F qcow2 -b "$scratch/base.qcow2" "$scratch/guest.qcow2" 20G
ssh-keygen -q -t ed25519 -N '' -f "$scratch/key"
cat > "$scratch/user-data" <<EOF
#cloud-config
users:
  - name: concorde-ci
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - $(cat "$scratch/key.pub")
EOF
cloud-localds "$scratch/seed.iso" "$scratch/user-data"
if [[ ${GITHUB_ACTIONS:-} == true && -c /dev/kvm && ( ! -r /dev/kvm || ! -w /dev/kvm ) ]]; then
    sudo setfacl -m "u:$(id -un):rw" /dev/kvm
fi
if [[ -r /dev/kvm && -w /dev/kvm ]]; then
    echo 'Using KVM hardware acceleration'
    accel=(-enable-kvm -cpu host)
else
    echo 'Using QEMU software emulation because /dev/kvm is unavailable to the runner'
    accel=(-cpu max)
fi
qemu-system-x86_64 "${accel[@]}" -m 4096 -smp 4 -display none -serial "file:$scratch/console.log" \
    -drive "file=$scratch/guest.qcow2,if=virtio" -drive "file=$scratch/seed.iso,format=raw,if=virtio" \
    -nic 'user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:22022-:22' &
vm_pid=$!
ssh_options=(-o StrictHostKeyChecking=accept-new -o "UserKnownHostsFile=$scratch/known_hosts" -o ConnectionAttempts=1 -o ConnectTimeout=4 -i "$scratch/key")
client=concorde-ci@127.0.0.1
for _ in {1..100}; do
    if ssh "${ssh_options[@]}" -p 22022 "$client" true 2>/dev/null; then break; fi
    sleep 3
done
ssh "${ssh_options[@]}" -p 22022 "$client" 'cloud-init status --wait'
scp "${ssh_options[@]}" -P 22022 script/test-linux-packages.sh script/test-linux-desktop.py dist/installers/linux/*."$format" "$client":
if [[ -n ${CONCORDE_UPGRADE_FIXTURE_DIR:-} ]]; then
    ssh "${ssh_options[@]}" -p 22022 "$client" mkdir -p previous
    scp "${ssh_options[@]}" -P 22022 "$CONCORDE_UPGRADE_FIXTURE_DIR"/*."$format" "$client":previous/
fi
ssh "${ssh_options[@]}" -p 22022 "$client" sudo bash test-linux-packages.sh "$format" "$version"
