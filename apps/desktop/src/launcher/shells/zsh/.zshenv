# zsh looks for its files where ZDOTDIR says. These read the member's own ones first.
workbench_files=$ZDOTDIR
ZDOTDIR=$WORKBENCH_ZDOTDIR
[[ -r $ZDOTDIR/.zshenv ]] && . $ZDOTDIR/.zshenv
WORKBENCH_ZDOTDIR=$ZDOTDIR
ZDOTDIR=$workbench_files
