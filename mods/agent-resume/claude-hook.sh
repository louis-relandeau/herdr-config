#!/bin/sh
# Claude Code SessionStart/SessionEnd hook: tags the herdr terminal with its session.
[ -n "$HC_TERMINAL_ID" ] || exit 0
in=$(cat)
# A new terminal reports no foreground program, or still its shell, for a moment.
tries=20
while :; do
  fg=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | jq -r '.foreground.pid // empty')
  name=$([ -n "$fg" ] && cat /proc/"$fg"/comm 2>/dev/null)
  case "$name" in ''|sh|bash|zsh|fish) ;; *) break ;; esac
  tries=$((tries - 1))
  [ "$1" = start ] && [ "$tries" -gt 0 ] || exit 0
  sleep 0.1
done
# Only the terminal's top-level claude, not a nested `claude -p` inside it.
p=$PPID
while [ "$p" -gt 1 ] && [ "$(cat /proc/"$p"/comm 2>/dev/null)" != "$name" ]; do
  p=$(awk '/^PPid:/{print $2}' /proc/"$p"/status 2>/dev/null || echo 1)
done
[ "$p" = "$fg" ] || exit 0
case "$1" in
  start)
    id=$(printf %s "$in" | jq -r .session_id)
    cwd=$(printf %s "$in" | jq -r .cwd)
    hc label "$HC_TERMINAL_ID" "claude.session=$id" "claude.cwd=$cwd" "claude.resume-tried=" ;;
  end)
    hc label "$HC_TERMINAL_ID" claude.session= claude.cwd= ;;
esac >/dev/null 2>&1
[ "$1" = start ] && echo "Herdr session tags: the sidebar shows each Claude session as [xx], the start of its session id. When the user names a session by such a tag (\"tell 9a ...\"), run \`$HOME/.config/herdr-app/mods/space-tree/peer 9a\` to get its name, then message it by that name."
exit 0
