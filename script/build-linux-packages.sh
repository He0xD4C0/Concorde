#!/usr/bin/env bash
set -euo pipefail

export OPENCODE_VERSION
OPENCODE_VERSION=$(bun script/product-version.ts)
export OPENCODE_CHANNEL=latest
export CONCORDE_PACKAGE_REVISION="${CONCORDE_PACKAGE_REVISION:-2}"
[[ $CONCORDE_PACKAGE_REVISION =~ ^[1-9][0-9]*$ ]]

OPENCODE_TARGET=linux-x64-baseline bun run --cwd packages/cli script/build.ts --skip-install
OPENCODE_TARGET=linux-x64 bun run --cwd packages/desktop build
OPENCODE_TARGET=linux-x64 bun run --cwd packages/desktop pack

output=dist/installers/linux
mkdir -p "$output"
cp dist/desktop/Concorde-linux-amd64.deb "$output/concorde-desktop_${OPENCODE_VERSION}-${CONCORDE_PACKAGE_REVISION}_amd64.deb"
cp dist/desktop/Concorde-linux-x86_64.rpm "$output/concorde-desktop-${OPENCODE_VERSION}-${CONCORDE_PACKAGE_REVISION}.x86_64.rpm"
nfpm package -f packaging/linux/server-package.yaml -p deb -t "$output/"
nfpm package -f packaging/linux/server-package.yaml -p rpm -t "$output/"

# Package the same Core with the preceding package revision to exercise native upgrade hooks.
if [[ $CONCORDE_PACKAGE_REVISION -gt 1 && -n ${CONCORDE_UPGRADE_FIXTURE_DIR:-} ]]; then
    mkdir -p "$CONCORDE_UPGRADE_FIXTURE_DIR"
    for format in deb rpm; do
        CONCORDE_PACKAGE_REVISION=$((CONCORDE_PACKAGE_REVISION - 1)) \
            nfpm package -f packaging/linux/server-package.yaml -p "$format" -t "$CONCORDE_UPGRADE_FIXTURE_DIR/"
    done
fi
