ZDOTDIR=$WORKBENCH_ZDOTDIR
unset WORKBENCH_ZDOTDIR
# macOS chose the file for the history before this one ran.
[[ $HISTFILE == $workbench_files/* ]] && HISTFILE=$ZDOTDIR/.zsh_history
[[ -r $ZDOTDIR/.zshrc ]] && . $ZDOTDIR/.zshrc
[[ $ZDOTDIR == $HOME ]] && unset ZDOTDIR
unset workbench_files
. ${WORKBENCH_COMMANDS:h}/shells/first.sh
