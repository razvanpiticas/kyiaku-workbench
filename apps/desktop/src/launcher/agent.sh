#!/bin/sh
# Workbench's own claude and codex, in the tabs of its console only. It asks the window how to start the real one, and then
# becomes it. Without an answer the real one starts as in any other terminal.
command=${0##*/}
if [ -n "$WORKBENCH_TAB" ]; then
  start=$({ [ $# -eq 0 ] || printf '%s\0' "$@"; } | "$WORKBENCH_PROGRAM" ${WORKBENCH_SOURCE:+"$WORKBENCH_SOURCE"} --join "$WORKBENCH_TAB" "$command" "$$" 2>/dev/null) && eval "$start"
  echo "Workbench couldn't connect this agent. It runs without Workbench's tools." >&2
fi
rest=$PATH:
while [ -n "$rest" ]; do
  folder=${rest%%:*}
  rest=${rest#*:}
  if [ "$folder" != "${0%/*}" ] && [ -f "$folder/$command" ] && [ -x "$folder/$command" ]; then exec "$folder/$command" "$@"; fi
done
echo "$command: command not found" >&2
exit 127
