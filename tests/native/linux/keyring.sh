#!/bin/sh
# Runs a command in a session with an unlocked keyring, like the one a desktop has after the sign-in.
set -eu
[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ] || exec dbus-run-session -- sh "$0" "$@"
printf 'workbench-test' | gnome-keyring-daemon --unlock --components=secrets > /dev/null
# Whoever asks before the daemon has its name on the bus makes the bus start a second one, whose keyring is locked.
until dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets | grep -q "boolean true"; do sleep 0.1; done
export XDG_CURRENT_DESKTOP=GNOME
exec "$@"
