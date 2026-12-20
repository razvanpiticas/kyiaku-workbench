# Puts Workbench's own claude and codex before the real ones, and starts the agent that the tab was opened for. Every
# shell reads this after the member's own files, because those may put other folders first.
if command -v cygpath >/dev/null 2>&1; then
  PATH="$(cygpath -u "$WORKBENCH_COMMANDS"):$PATH"
else
  PATH="$WORKBENCH_COMMANDS:$PATH"
fi
export PATH
workbench_start=$WORKBENCH_START
unset WORKBENCH_START
if [ -n "$workbench_start" ]; then "$workbench_start"; fi
unset workbench_start
