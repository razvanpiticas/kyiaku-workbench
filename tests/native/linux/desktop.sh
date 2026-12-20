#!/bin/sh
# Runs a command on a desktop with a window manager, which a real mouse needs to move a window. The screen must be there.
set -eu
openbox --sm-disable > /dev/null 2>&1 &
until xdotool get_desktop > /dev/null 2>&1; do sleep 0.1; done
exec "$@"
