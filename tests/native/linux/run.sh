#!/bin/sh
# Runs inside the container as root. Screenshots end up in artifacts/screens.
# With spec files as arguments, as pnpm test:affected prints them, only their stages run, with the stages they need first.
# Without any, everything runs.
set -eu
cd /workbench
TESTS="node node_modules/@playwright/test/cli.js test"
DESKTOP=""
WANTED=" $* "
failed=0
as_member() {
  install -d test-results artifacts/screens
  chown -R member test-results artifacts/screens
  runuser -u member -- env -i HOME=/home/member USER=member LOGNAME=member SHELL=/bin/bash PATH="$PATH" LANG=C.UTF-8 CI=1 \
    xvfb-run -a -s "-screen 0 1600x1000x24" $DESKTOP $TESTS "$@"
}
# True without a list, or when the list names one of these native specs, such as update.linux for tests/native/update.linux.spec.ts.
want() {
  [ "$WANTED" = "  " ] && return 0
  for name in "$@"; do
    case "$WANTED" in *" tests/native/$name.spec.ts "*) return 0 ;; esac
  done
  return 1
}
# An update stays in the member's home until the removal, and overtaken.linux needs a home without one.
if want update.linux && want overtaken.linux && ! want remove.linux; then WANTED="$WANTED""tests/native/remove.linux.spec.ts "; fi
E2E=""
for spec in "$@"; do
  case "$spec" in tests/e2e/*) E2E="$E2E $spec" ;; esac
done

if want install.linux; then $TESTS --project=native install.linux --grep @package; fi
apt-get update -qq
apt-get install -y -qq ./artifacts/packages/workbench-test-linux-x64.deb > /dev/null
if want install.linux; then as_member --project=native install.linux --grep @clean; fi
# The built app needs the libraries the package brought.
# Nothing after it depends on these tests, so a failure is told at the end.
if [ "$WANTED" = "  " ] || [ -n "$E2E" ]; then
  # One worker: every window shares the one screen of xvfb-run, where only one of them has the keyboard.
  as_member --project=e2e --workers=1 --pass-with-no-tests $E2E || failed=1
  as_member --project=e2e-alone --pass-with-no-tests $E2E || failed=1
fi
if want restart; then as_member --project=native restart.spec; fi
if want pointer.linux; then
  # Only a window manager lets a mouse move a window.
  apt-get install -y -qq --no-install-recommends openbox xdotool > /dev/null
  DESKTOP="sh tests/native/linux/desktop.sh"
  as_member --project=native pointer.linux || failed=1
  DESKTOP=""
fi
# The real agents that the later stages use come from their publishers.
if want install.linux tools.linux remove.linux; then
  # OpenAI's real installer with a small package, as a member without curl or wget.
  runuser -u member -- env -i HOME=/home/member PATH="$PATH" LANG=C.UTF-8 node node_modules/vitest/vitest.mjs run tests/contracts/agents.test.ts -t "installing Codex"
  as_member --project=native install.linux --grep @publishers
fi
if want update; then as_member --project=native update.spec; fi
if want full-disk.linux; then
  # The video engine writes with ffmpeg. The system's own says of a full disk what ours does.
  apt-get install -y -qq --no-install-recommends ffmpeg > /dev/null
  as_member --project=native full-disk.linux
fi
if want install.linux tools.linux; then
  apt-get install -y -qq git python3 > /dev/null
  # Both agents reach a stand-in for Treg at its real address. Only this container trusts it.
  sh tests/native/linux/treg.sh
fi
if want tools.linux; then as_member --project=native tools.linux; fi
if want install.linux; then as_member --project=native install.linux --grep @sessions; fi
# dex runs a desktop's autostart entries the way a sign-in does.
if want background.linux presence.linux update.linux remove.linux; then
  apt-get install -y -qq --no-install-recommends dex > /dev/null
fi
if want background.linux; then as_member --project=native background.linux; fi
# Its helper is updated next, and then there for the removal.
if want presence.linux update.linux remove.linux; then as_member --project=native presence.linux; fi
if want update.linux remove.linux; then as_member --project=native update.linux; fi
if want remove.linux; then $TESTS --project=native remove.linux; fi
if want plugin-entry.linux; then
  apt-get install -y -qq --no-install-recommends cron > /dev/null
  as_member --project=native plugin-entry.linux
fi
if want shells.linux; then
  apt-get install -y -qq zsh fish tcsh > /dev/null
  as_member --project=native shells.linux
fi
if want overtaken.linux; then
  # A newer package installed by hand wins over an older update that still waits in the member's home.
  apt-get install -y -qq ./artifacts/packages/workbench-test-linux-x64.deb > /dev/null
  as_member --project=native overtaken.linux --grep @waiting
  apt-get install -y -qq ./artifacts/updates/0.7.0/workbench-test-linux-x64.deb > /dev/null
  as_member --project=native overtaken.linux --grep @overtaken
fi
if want released.linux; then
  apt-get install -y -qq ./artifacts/packages/workbench-linux-x64.deb > /dev/null
  as_member --project=native released.linux
fi
exit $failed
