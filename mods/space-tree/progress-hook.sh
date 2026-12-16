#!/bin/sh
# Claude Code SessionStart hook: googletest runs of this session report their progress.
[ -n "$HC_TERMINAL_ID" ] && [ -n "$CLAUDE_ENV_FILE" ] || exit 0
echo '. "$HOME/.config/herdr-app/mods/space-tree/gtest-env.sh"' >> "$CLAUDE_ENV_FILE"
