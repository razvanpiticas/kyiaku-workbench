#!/bin/sh
# Runs inside the container as root. Screenshots end up in artifacts/screens.
set -eu
cd /workbench
TESTS="node node_modules/@playwright/test/cli.js test"
KEYRING=""
DESKTOP=""
failed=0
as_member() {
  install -d artifacts/screens
  chown -R member test-results artifacts/screens
  runuser -u member -- env -i HOME=/home/member USER=member LOGNAME=member SHELL=/bin/bash PATH="$PATH" LANG=C.UTF-8 CI=1 \
    $KEYRING xvfb-run -a -s "-screen 0 1600x1000x24" $DESKTOP $TESTS "$@"
}

$TESTS --project=native install.linux --grep @package
apt-get update -qq
apt-get install -y -qq ./artifacts/packages/workbench-test-0.1.0-linux-amd64.deb > /dev/null
as_member --project=native install.linux --grep @clean
# The built app needs the libraries the package brought.
# Nothing after these three depends on them, so a failure is told at the end.
as_member --project=e2e realm --grep "without a keyring" || failed=1
apt-get install -y -qq --no-install-recommends gnome-keyring > /dev/null
KEYRING="sh tests/native/linux/keyring.sh locked"
as_member --project=e2e realm --grep "locked keyring" || failed=1
KEYRING="sh tests/native/linux/keyring.sh"
as_member --project=e2e || failed=1
as_member --project=native restart.spec
# Only a window manager lets a mouse move a window.
apt-get install -y -qq --no-install-recommends openbox xdotool > /dev/null
DESKTOP="sh tests/native/linux/desktop.sh"
as_member --project=native pointer.linux || failed=1
DESKTOP=""
KEYRING=""
# OpenAI's real installer with a small package, as a member without curl or wget.
runuser -u member -- env -i HOME=/home/member PATH="$PATH" LANG=C.UTF-8 node node_modules/vitest/vitest.mjs run tests/contracts/agents.test.ts -t "installing Codex"
as_member --project=native install.linux --grep @publishers
as_member --project=native update.spec
as_member --project=native full-disk.linux
apt-get install -y -qq git python3 > /dev/null
# Both agents reach a stand-in for Treg at its real address. Only this container trusts it.
sh tests/native/linux/treg.sh
as_member --project=native tools.linux
as_member --project=native install.linux --grep @sessions
# dex runs a desktop's autostart entries the way a sign-in does. Its helper is updated next, and then there for the removal.
apt-get install -y -qq --no-install-recommends dex > /dev/null
as_member --project=native presence.linux
as_member --project=native update.linux
$TESTS --project=native remove.linux
apt-get install -y -qq zsh fish tcsh > /dev/null
as_member --project=native shells.linux
# A newer package installed by hand wins over an older update that still waits in the member's home.
apt-get install -y -qq ./artifacts/packages/workbench-test-0.1.0-linux-amd64.deb > /dev/null
as_member --project=native overtaken.linux --grep @waiting
apt-get install -y -qq ./artifacts/updates/0.7.0/workbench-test-0.7.0-linux-amd64.deb > /dev/null
as_member --project=native overtaken.linux --grep @overtaken
apt-get install -y -qq ./artifacts/packages/workbench-0.1.0-linux-amd64.deb > /dev/null
as_member --project=native released.linux
exit $failed
