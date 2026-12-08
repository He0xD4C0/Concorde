#!/bin/sh
set -eu

if ! getent passwd concorde >/dev/null; then
    useradd --system --user-group --home-dir /var/lib/concorde --shell /usr/sbin/nologin concorde
fi
install -d -m 0750 -o root -g concorde /etc/concorde
install -d -m 0750 -o concorde -g concorde /var/lib/concorde /var/lib/concorde/projects

if [ ! -e /etc/concorde/server.env ]; then
    umask 077
    credential=$(mktemp /etc/concorde/.server-env.XXXXXX)
    trap 'rm -f -- "$credential"' EXIT
    password=$(openssl rand -hex 32)
    printf 'CONCORDE_PASSWORD=%s\n' "$password" > "$credential"
    ln -T "$credential" /etc/concorde/server.env
fi

if [ -d /run/systemd/system ]; then
    systemctl daemon-reload
    systemctl try-restart concorde.service
fi
