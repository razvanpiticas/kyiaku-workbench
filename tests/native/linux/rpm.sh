#!/bin/sh
# Installs and removes the rpm on Fedora. Run as root with the packages folder mounted at /packages.
set -eu
entry=com.kyiaku.workbench.test.helper.desktop
dnf install -y -q /packages/workbench-test-0.1.0-linux-x86_64.rpm util-linux xorg-x11-server-Xvfb
useradd -m member
runuser -u member -- mkdir -p /home/member/.config/autostart /home/member/.local/bin
runuser -u member -- touch "/home/member/.config/autostart/$entry" /home/member/.config/autostart/independent.desktop /home/member/.local/bin/claude
runuser -u member -- env HOME=/home/member xvfb-run -a "/opt/Workbench Test/workbench-test" --helper identity | grep '"protocol":1'

dnf remove -y -q workbench-test
test ! -e "/opt/Workbench Test"
test ! -e /usr/bin/workbench-test
test ! -e "/home/member/.config/autostart/$entry"
test -e /home/member/.config/autostart/independent.desktop
test -e /home/member/.local/bin/claude
echo "rpm removal keeps only what isn't Workbench's"
