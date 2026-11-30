#!/bin/sh
# Claude Code PostToolUse hook (SendMessage): marks the sender's terminal so space-tree can animate the send.
[ -n "$HC_TERMINAL_ID" ] || exit 0
to=$(jq -r '.tool_input.to // empty' | sed 's/ \[.*\]$//')
[ -n "$to" ] || exit 0
hc label "$HC_TERMINAL_ID" "claude.zap=$to|$(date +%s%3N)" >/dev/null 2>&1
exit 0
