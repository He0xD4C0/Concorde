#!/usr/bin/env bash
set -Eeuo pipefail
diagnose() {
    trap - ERR
    printf 'Linux installer check failed on line %s (callers: %s)\n' "$1" "$2" >&2
    sleep 2
    journalctl -u concorde.service --no-pager -n 100 >&2 || true
    journalctl -k --since '5 minutes ago' --no-pager | grep -Ei 'avc:|segfault|general protection|trap|concorde' >&2 || true
    systemctl show concorde.service -p Result -p ExecMainCode -p ExecMainStatus -p NRestarts >&2 || true
    if [[ $format == rpm ]] && command -v bwrap >/dev/null; then
        ls -lZ /usr/bin/bwrap /usr/libexec/concorde/sandbox/lxc-exec >&2 || true
        if [[ -r /var/log/audit/audit.log ]]; then
            grep -E 'type=(AVC|USER_AVC).*comm="(bwrap|bwrap-probe|lxc-exec|concorde|dbus[^" ]*|at-spi[^" ]*)"' /var/log/audit/audit.log | tail -20 >&2 || true
        fi
        runuser -u concorde -- /usr/bin/bwrap --version >&2 || true
        systemd-run --quiet --wait --collect --pipe -p User=concorde -p PrivateTmp=yes /usr/bin/bwrap --version >&2 || true
    fi
}
trap 'diagnose "$LINENO" "${BASH_LINENO[*]}"' ERR

format=$1
version=$2
case "$format" in
    deb) install=(apt-get install -y --no-install-recommends); remove=(apt-get remove -y) ;;
    rpm) install=(dnf install -y --setopt=localpkg_gpgcheck=0 --setopt=install_weak_deps=False); remove=(dnf remove -y) ;;
    *) exit 2 ;;
esac

export DEBIAN_FRONTEND=noninteractive
if [[ $format == deb ]]; then
    apt-get update
    apt-get install -y curl python3
fi
server=(./concorde-server*."$format")
desktop=(./concorde-desktop*."$format")
[[ ${#server[@]} == 1 && ${#desktop[@]} == 1 ]]
previous=(./previous/concorde-server*."$format")
if [[ -f ${previous[0]} ]]; then
    "${install[@]}" "${previous[0]}"
else
    "${install[@]}" "${server[0]}"
fi
if systemctl is-active --quiet concorde.service; then
    echo "The package started the service before the administrator enabled it" >&2
    exit 1
fi
systemctl enable --now concorde.service
source /etc/concorde/server.env
credential=$CONCORDE_PASSWORD
unset CONCORDE_PASSWORD
url=http://127.0.0.1:4096
api() { curl --fail --silent --show-error --max-time 120 --user "opencode:$credential" "$@"; }
ready() {
    local info
    for _ in {1..90}; do
        if info=$(api "$url/api/info" 2>/dev/null); then
            MAIN_PID=$(systemctl show --property MainPID --value concorde.service)
            VERSION=$version INFO=$info MAIN_PID=$MAIN_PID python3 -c 'import json,os; data=json.loads(os.environ["INFO"]); assert data["version"] == os.environ["VERSION"]; assert int(data["pid"]) == int(os.environ["MAIN_PID"])'
            return
        fi
        sleep 1
    done
    journalctl -u concorde.service --no-pager -n 60
    return 1
}
ready
[[ $(curl -s -o /dev/null -w '%{http_code}' "$url/api/info") == 401 ]]
[[ $(stat -c '%U:%a' /etc/concorde/server.env) == root:600 ]]
[[ $(stat -c %U "/proc/$MAIN_PID") == concorde ]]
script=$(curl -fsS "$url/" | sed -n 's/.*src="\([^"]*\.js\)".*/\1/p' | head -n 1)
[[ -n $script ]]
curl -fsS "$url/${script#/}" >/dev/null
echo 'Creating a session and executing the packaged sandbox'
session=$(api -H 'Content-Type: application/json' -d '{"title":"Installed package test","location":{"directory":"/var/lib/concorde/projects"}}' "$url/api/session" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["id"])')
api -H 'Content-Type: application/json' -d '{"command":"printf sandbox-ok > installer-sandbox-test"}' "$url/api/session/$session/shell" >/dev/null
marker=/var/lib/concorde/projects/installer-sandbox-test
if [[ ! -f $marker || $(cat "$marker") != sandbox-ok ]]; then
    api "$url/api/session/$session/message" | python3 -c 'import json,sys; print(json.dumps([{key: item.get(key) for key in ("status", "exit", "output")} for item in json.load(sys.stdin)["data"] if item["type"] == "shell"]))'
    echo 'The packaged workspace sandbox did not write the marker' >&2
    false
fi
if [[ -f ${previous[0]} ]]; then
    "${install[@]}" "${server[0]}"
    systemctl is-enabled --quiet concorde.service
    systemctl is-active --quiet concorde.service
    ready
    api "$url/api/session/$session" >/dev/null
fi
systemctl restart concorde.service
ready
api "$url/api/session/$session" >/dev/null
systemctl stop concorde.service
if curl --silent --max-time 2 "$url/api/info" >/dev/null; then
    echo "The service still accepts connections after systemctl stop" >&2
    exit 1
fi
systemctl start concorde.service
ready

"${install[@]}" "${desktop[0]}"
if [[ $format == deb ]]; then
    "${install[@]}" xvfb xauth dbus-daemon at-spi2-core python3-pyatspi
else
    "${install[@]}" xorg-x11-server-Xvfb dbus-broker at-spi2-core gobject-introspection gsettings-desktop-schemas python3-pyatspi
    desktop_uid=$(id -u concorde-ci)
    systemctl start "user@$desktop_uid.service"
    desktop_runtime=/run/user/$desktop_uid
    test -S "$desktop_runtime/bus"
fi
desktop_test() {
    if [[ $format == deb ]]; then
        runuser -u concorde-ci -- env LANG=C.UTF-8 dbus-run-session -- xvfb-run -a \
            python3 "$PWD/test-linux-desktop.py" "$@"
    else
        # Use the Fedora user manager to activate the accessibility bus under SELinux.
        runuser -u concorde-ci -- env LANG=C.UTF-8 XDG_RUNTIME_DIR="$desktop_runtime" \
            DBUS_SESSION_BUS_ADDRESS="unix:path=$desktop_runtime/bus" xvfb-run -a bash -ec '
                systemctl --user import-environment DISPLAY XAUTHORITY
                systemctl --user restart at-spi-dbus-bus.service
                exec python3 "$@"
            ' bash "$PWD/test-linux-desktop.py" "$@"
    fi
}
desktop_entry=$(find /usr/share/applications -maxdepth 1 -name 'app.concorde.desktop.desktop' -print -quit)
test -f "$desktop_entry"
launcher=$(python3 - "$desktop_entry" <<'PY'
import configparser
import shlex
import sys

entry = configparser.ConfigParser(interpolation=None)
entry.read(sys.argv[1], encoding="utf-8")
print(shlex.split(entry["Desktop Entry"]["Exec"])[0])
PY
)
test -x "$launcher"
pair_url=$(CONCORDE_PASSWORD="$credential" concorde pair --server "$url" --url "$url" |
    sed -n 's/^ *\(concorde:\/\/pair[^ ]*\).*$/\1/p' | head -n 1)
[[ -n $pair_url ]]
desktop_test "$launcher" "$pair_url" "$url" "$MAIN_PID"
api "$url/api/pair/clients" | python3 -c 'import json,sys; assert len(json.load(sys.stdin)) == 1, "Desktop did not complete pairing"'
test "$(systemctl show --property MainPID --value concorde.service)" = "$MAIN_PID"
systemctl stop concorde.service
desktop_test "$launcher"
systemctl start concorde.service
ready
"${remove[@]}" concorde-desktop
test ! -e "$launcher"
test ! -e "$desktop_entry"
systemctl is-active --quiet concorde.service
api "$url/api/session/$session" >/dev/null
"${remove[@]}" concorde-server
test "$(systemctl show --property LoadState --value concorde.service)" = not-found
if curl --silent --max-time 2 "$url/api/info" >/dev/null; then
    echo "Core still accepts connections after uninstall" >&2
    exit 1
fi
test -s /etc/concorde/server.env
test -d /var/lib/concorde/projects
