"""Turns googletest's result stream (GTEST_STREAM_RESULT_TO) into herdr.progress labels.

A run's share done is weighted by each test's last known duration.
"""
import glob
import json
import os
import socket
import statistics
import subprocess
import threading
import time
from urllib.parse import parse_qs

PORT = 47371
DURATIONS = os.path.expanduser("~/.config/herdr-app/data/gtest-durations.json")
LINGER_PASSED, LINGER_FAILED = 5, 30

lock = threading.Lock()
runs = []
try:
    with open(DURATIONS) as f:
        durations = json.load(f)
except (OSError, ValueError):
    durations = {}


def peer_pid(port):
    with open("/proc/net/tcp") as f:
        for line in f.readlines()[1:]:
            col = line.split()
            if int(col[1].split(":")[1], 16) == port and int(col[2].split(":")[1], 16) == PORT:
                link = f"socket:[{col[9]}]"
                break
        else:
            return None
    for fd in glob.glob("/proc/[0-9]*/fd/*"):
        try:
            if os.readlink(fd) == link:
                return int(fd.split("/")[2])
        except OSError:
            pass
    return None


def read_proc(pid, name):
    with open(f"/proc/{pid}/{name}", "rb") as f:
        return [os.fsdecode(x) for x in f.read().split(b"\0")[:-1]]


def list_tests(exe, args, cwd, env):
    out = subprocess.run([exe, *args, "--gtest_list_tests"], cwd=cwd, env=env, text=True, errors="replace",
                         stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20).stdout
    disabled = any("also_run_disabled_tests" in a for a in args)
    tests, suite = [], ""
    for line in out.splitlines():
        name = line.split("#")[0].rstrip()
        if line.startswith("  ") and suite:
            if disabled or "DISABLED_" not in suite + name:
                tests.append(suite + name.strip())
        elif name.endswith("."):
            suite = name
    return tests


class Run:
    def __init__(self, pid):
        env = dict(x.split("=", 1) for x in read_proc(pid, "environ") if "=" in x)
        self.terminal = env.get("HC_TERMINAL_ID")
        env.pop("GTEST_STREAM_RESULT_TO", None)
        self.exe = os.readlink(f"/proc/{pid}/exe")
        args = [a for a in read_proc(pid, "cmdline")[1:] if "gtest_stream_result_to" not in a]
        tests = list_tests(self.exe, args, os.readlink(f"/proc/{pid}/cwd"), env)
        self.known = dict(durations.get(self.exe, {}))
        self.typical = statistics.median(self.known.values()) if self.known else 1000
        self.weights = {t: self.weight(t) for t in tests}
        self.reset()

    def weight(self, test):
        return max(self.known.get(test, self.typical), 1)

    def reset(self):
        self.suite = self.test = ""
        self.started = 0
        self.done = {}
        self.failed = self.failed_before = 0
        self.ended = None

    def event(self, e):
        kind = e.get("event")
        if kind == "TestIterationStart":
            self.reset()
        elif kind == "TestCaseStart":
            self.suite, self.failed_before = e["name"], self.failed
        elif kind == "TestCaseEnd" and e["passed"] == "1":
            self.failed = self.failed_before  # skipped tests also end with passed=0
        elif kind == "TestStart":
            self.test, self.started = f"{self.suite}.{e['name']}", time.time()
        elif kind == "TestEnd":
            self.done[self.test] = int(e["elapsed_time"].removesuffix("ms"))
            self.failed += e["passed"] != "1"
            self.test = ""
        elif kind == "TestProgramEnd":
            self.end()

    def end(self):
        if self.ended:
            return
        self.ended = time.time()
        if self.test:
            self.failed += 1
        durations.setdefault(self.exe, {}).update(self.done)
        tmp = DURATIONS + ".tmp"
        with open(tmp, "w") as f:
            json.dump(durations, f)
        os.replace(tmp, DURATIONS)

    def expired(self):
        return self.ended and time.time() - self.ended > (LINGER_FAILED if self.failed else LINGER_PASSED)

    def spent(self):
        spent = sum(self.weights.get(t, 0) for t in self.done)
        if self.test:
            weight = self.weights.get(self.test, 0)
            spent += min((time.time() - self.started) * 1000, weight * 0.95)
        return spent


def publish():
    shown = {}
    while True:
        time.sleep(0.5)
        with lock:
            runs[:] = [r for r in runs if not r.expired()]
            labels = {}
            for terminal in {r.terminal for r in runs}:
                mine = [r for r in runs if r.terminal == terminal]
                mine = [r for r in mine if not r.ended] or mine[-1:]
                total = sum(len(r.weights) for r in mine)
                done = sum(len(r.done) for r in mine)
                share = sum(r.spent() for r in mine) / max(sum(sum(r.weights.values()) for r in mine), 1)
                labels[terminal] = f"{min(share, 1):.2f}|{done}/{total}|{sum(r.failed for r in mine)}"
        for terminal in shown.keys() | labels.keys():
            value = labels.get(terminal, "")
            if shown.get(terminal, "") != value:
                subprocess.run(["hc", "label", terminal, f"herdr.progress={value}"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        shown = labels


def publish_forever():
    while True:
        try:
            publish()
        except Exception as e:
            print("publish:", repr(e), flush=True)


def serve(conn, port):
    # Always drains to EOF: closing early would kill the test program with SIGPIPE.
    run = None
    with conn, conn.makefile(encoding="utf-8", errors="replace") as stream:
        for line in stream:
            try:
                e = {k: v[0] for k, v in parse_qs(line.strip(), keep_blank_values=True).items()}
                if e.get("event") == "TestProgramStart":
                    pid = peer_pid(port)
                    run = Run(pid) if pid else None
                    if run and run.terminal and run.weights:
                        with lock:
                            runs.append(run)
                elif run:
                    with lock:
                        run.event(e)
            except Exception as e:
                print("stream:", repr(e), flush=True)
    if run:
        with lock:
            run.end()


def main():
    server = socket.create_server(("127.0.0.1", PORT), backlog=64)
    threading.Thread(target=publish_forever, daemon=True).start()
    while True:
        conn, (_, port) = server.accept()
        threading.Thread(target=serve, args=(conn, port), daemon=True).start()


main()
