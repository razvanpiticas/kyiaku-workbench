#!/bin/sh
# Runs inside the container as root. Screenshots end up in artifacts/screens.
set -eu
cd /workbench
TESTS="node node_modules/@playwright/test/cli.js test"
as_member() {
  install -d artifacts/screens
  chown -R member test-results artifacts/screens
  runuser -u member -- env -i HOME=/home/member USER=member LOGNAME=member SHELL=/bin/bash PATH="$PATH" LANG=C.UTF-8 CI=1 \
    xvfb-run -a -s "-screen 0 1600x1000x24" $TESTS "$@"
}

$TESTS --project=native install.linux --grep @package
apt-get update -qq
apt-get install -y -qq ./artifacts/packages/workbench-test-0.1.0-linux-amd64.deb > /dev/null
as_member --project=native install.linux --grep @clean
# The built app needs the libraries the package brought.
as_member --project=e2e
apt-get install -y -qq curl > /dev/null
as_member --project=native install.linux --grep @publishers
$TESTS --project=native remove.linux
apt-get install -y -qq zsh fish tcsh > /dev/null
as_member --project=native shells.linux
