# Sourced before each Claude Bash command: live googletest results go to gtest-progress.py.
__gp_up() { (exec 3<>/dev/tcp/127.0.0.1/47371) 2>/dev/null; }
if ! __gp_up; then
  systemd-run --user --quiet --collect --unit=herdr-gtest-progress -p Restart=on-failure --setenv=PATH="$PATH" \
    python3 "$HOME/.config/herdr-app/mods/space-tree/gtest-progress.py" >/dev/null 2>&1 &&
    for __gp_i in 1 2 3 4 5; do __gp_up && break; sleep 0.1; done
fi
if __gp_up; then export GTEST_STREAM_RESULT_TO=127.0.0.1:47371; else unset GTEST_STREAM_RESULT_TO; fi
unset -f __gp_up; unset __gp_i
