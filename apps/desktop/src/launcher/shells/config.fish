set -gx PATH $WORKBENCH_COMMANDS $PATH
set -l start $WORKBENCH_START
set -e WORKBENCH_START
if test -n "$start"
    $start
end
