import base64
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import urllib.request

import pyatspi
from gi.repository import GLib


launcher, *pairing = sys.argv[1:]
app = subprocess.Popen(
    [launcher, "--force-renderer-accessibility=complete", *pairing[:1]],
    env={**os.environ, "ACCESSIBILITY_ENABLED": "1"},
)


def visible_nodes(root):
    pending = [root]
    while pending:
        node = pending.pop()
        try:
            if not node.getState().contains(pyatspi.STATE_DEFUNCT):
                if node.getState().contains(pyatspi.STATE_SHOWING):
                    yield node
                pending.extend(child for child in node if child is not None)
        except (GLib.Error, LookupError, RuntimeError):
            continue


def test_pairing():
    deadline = time.monotonic() + 90
    desktop = pyatspi.Registry.getDesktop(0)
    observed_buttons = set()
    while time.monotonic() < deadline:
        if app.poll() is not None:
            raise RuntimeError(f"Concorde desktop exited before pairing ({app.returncode})")
        for button in visible_nodes(desktop):
            if button.getRole() != pyatspi.ROLE_PUSH_BUTTON:
                continue
            if button.name and "://" not in button.name:
                observed_buttons.add(button.name)
            if button.name == "Add server" and button.getState().contains(pyatspi.STATE_ENABLED):
                if button.queryAction().doAction(0):
                    return
        time.sleep(0.5)
    applications = [child.name for child in desktop if child is not None]
    raise RuntimeError(
        "No visible, enabled Add server button appeared for the pairing link. "
        f"Accessible applications: {applications}; visible buttons: {sorted(observed_buttons)}"
    )


def paired_password(url):
    config = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    database = (config / "app.concorde.desktop" / "drafts.sqlite").as_uri() + "?mode=ro"
    for _ in range(90):
        try:
            with sqlite3.connect(database, uri=True) as connection:
                row = connection.execute(
                    "SELECT value FROM state WHERE name=? AND key=?", ("opencode.global.dat", "server")
                ).fetchone()
            if row:
                for entry in json.loads(row[0])["list"]:
                    http = entry["http"]
                    if http["url"] == url and http.get("password"):
                        return http["password"]
        except sqlite3.OperationalError:
            pass
        if app.poll() is not None:
            raise RuntimeError(f"Concorde desktop exited during pairing ({app.returncode})")
        time.sleep(1)
    raise RuntimeError("The desktop did not persist the paired connection")


def test_offline():
    desktop = pyatspi.Registry.getDesktop(0)
    deadline = time.monotonic() + 60
    observed = set()
    while time.monotonic() < deadline:
        if app.poll() is not None:
            raise RuntimeError(f"Concorde desktop exited with the service stopped ({app.returncode})")
        for node in visible_nodes(desktop):
            label = node.name
            if not label and node.getRole() in {pyatspi.ROLE_STATIC, pyatspi.ROLE_LABEL, pyatspi.ROLE_HEADING}:
                try:
                    label = node.queryText().getText(0, -1)
                except (GLib.Error, NotImplementedError):
                    continue
            if label and "://" not in label:
                observed.add(label)
            if label in {"Can't reach this server", "Unreachable"}:
                print("Desktop reports that the stopped service is unreachable")
                return
        time.sleep(0.5)
    raise RuntimeError(f"Desktop did not report the stopped service as unreachable. Visible labels: {sorted(observed)}")


def test_connection():
    _, url, main_pid = pairing
    test_pairing()
    credentials = base64.b64encode(f"opencode:{paired_password(url)}".encode()).decode()
    request = urllib.request.Request(
        url + "/api/session",
        data=json.dumps({"title": "Paired desktop test", "location": {"directory": "/var/lib/concorde/projects"}}).encode(),
        headers={"Authorization": f"Basic {credentials}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        session = json.load(response)["data"]["id"]
    assert session.startswith("ses_"), "The paired desktop grant did not create a session"

    cores = []
    for process in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            arguments = process.read_bytes().split(b"\0")
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        if arguments[0].split(b"/")[-1] in {b"concorde", b"opencode-cli"} and b"serve" in arguments[1:]:
            cores.append(process.parent.name)
    assert cores == [main_pid], f"Expected only systemd Core {main_pid}, found {cores}"
    print("Desktop window, pairing, paired session and systemd Core verified")


try:
    if pairing:
        test_connection()
    else:
        test_offline()
finally:
    if app.poll() is None:
        app.terminate()
        app.wait(timeout=15)
