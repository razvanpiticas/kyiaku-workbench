# sh, dash and ksh read the file that ENV names. The member may have one too.
ENV=$WORKBENCH_ENV
unset WORKBENCH_ENV
if [ -n "$ENV" ]; then
  export ENV
  [ -r "$ENV" ] && . "$ENV"
else
  unset ENV
fi
. "${WORKBENCH_COMMANDS%/*}/shells/first.sh"
