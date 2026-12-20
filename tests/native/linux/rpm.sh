#!/bin/sh
# Installs and removes the rpm on Fedora. Run as root with the packages folder mounted at /packages.
set -eu
entry=com.kyiaku.workbench.test.helper.desktop
dnf install -y -q /packages/workbench-test-0.1.0-linux-x86_64.rpm util-linux xorg-x11-server-Xvfb
useradd -m member
runuser -u member -- mkdir -p /home/member/.config/autostart /home/member/.local/bin
runuser -u member -- touch "/home/member/.config/autostart/$entry" /home/member/.config/autostart/independent.desktop /home/member/.local/bin/claude
runuser -u member -- env HOME=/home/member xvfb-run -a "/opt/Workbench Test/workbench-test" --helper identity | grep '"protocol":1'
runuser -u member -- mkdir -p /home/member/.local/share/workbench-test/versions/0.2.0

# A helper that is turned on runs while the package is removed.
data="/home/member/.config/Workbench Test"
runuser -u member -- mkdir -p "$data/helper"
printf '{"deviceId":"8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11","secret":"%064d"}' 0 | runuser -u member -- tee "$data/helper/enrolment.json" > /dev/null
runuser -u member -- env HOME=/home/member "/opt/Workbench Test/workbench-test" --helper run "--user-data-dir=$data" &
helper=$!
for attempt in $(seq 60); do
  [ -S "$data/helper/control.sock" ] && break
  sleep 1
done
kill -0 "$helper"
test -S "$data/helper/control.sock"

dnf remove -y -q workbench-test
test ! -e "/opt/Workbench Test"
if kill -0 "$helper" 2> /dev/null; then echo "The helper still runs"; exit 1; fi
test ! -e /usr/bin/workbench-test
test ! -e "/home/member/.config/autostart/$entry"
test ! -e /home/member/.local/share/workbench-test
test -e /home/member/.config/autostart/independent.desktop
test -e /home/member/.local/bin/claude
echo "rpm removal keeps only what isn't Workbench's"
