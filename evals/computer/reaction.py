import argparse
import json
import math
from pathlib import Path
import select
import statistics
import subprocess
import tempfile
import time


def read(process):
    if not select.select([process.stdout], [], [], 8)[0]:
        raise TimeoutError("no reply")
    line = process.stdout.readline()
    if not line:
        raise RuntimeError("process ended")
    return line.strip()


def buttons(tree, label):
    if tree["role"] == "AXButton" and label in (tree.get("title"), tree.get("description"), tree.get("label")):
        yield tree["id"]
    for child in tree.get("children", []):
        yield from buttons(child, label)


def measure(helper, app, count):
    seq = 0

    def call(op, **args):
        nonlocal seq
        seq += 1
        helper.stdin.write(json.dumps(dict(op=op, pid=app.pid, id=str(seq), **args)) + "\n")
        helper.stdin.flush()
        reply = json.loads(read(helper))
        if not reply["ok"]:
            raise RuntimeError(reply["error"]["code"])
        return reply["result"]

    if read(app) != "ready" or not call("selfcheck")["axTrusted"]:
        raise RuntimeError("Mac accessibility access required")
    tree = call("observe")["tree"]
    times = []
    stages = []
    for i in range(count + 3):
        start = time.perf_counter()
        label = f"Next {i}"
        matches = list(buttons(tree, label))
        if len(matches) != 1:
            raise RuntimeError(f"expected one {label}, got {len(matches)}")
        action = dict(kind="press-action", ref=matches[0], action="AXPress", expect=dict(role="AXButton", name=label))
        plan = call("prepare", action=action)
        prepared = time.perf_counter()
        if plan["required"]:
            if app.poll() is not None or "Ondra reaction test" not in plan["summary"] or label not in plan["summary"]:
                raise RuntimeError("unexpected approval")
            result = call("commit-approval", approval=plan["approval"])
        else:
            result = call("act", action=action)
        if read(app) != str(i + 1):
            raise RuntimeError(f"wrong button at step {i + 1}")
        if not result["backgroundPreserved"] and not result.get("userInput"):
            before, after = result["envBefore"], result["env"]
            changed = [k for k in ("frontmostPid", "frontmostWindowId", "frontmostKeyWindow", "mouse") if before.get(k) != after.get(k)]
            raise RuntimeError(f"background check failed at step {i + 1}: {changed}, fixture active={after.get('frontmostPid') == app.pid}")
        tree = result["tree"]
        if i >= 3:
            stages.append(((prepared - start) * 1000, result["actionMs"], result["settleMs"]))
            times.append((time.perf_counter() - start) * 1000)
    if len(list(buttons(tree, f"Next {count + 3}"))) != 1:
        raise RuntimeError("last screen is stale")
    print(json.dumps(dict(verified=len(times), stages_ms=[round(statistics.median(x), 1) for x in zip(*stages)], median_ms=round(statistics.median(times), 1),
                          p95_ms=round(sorted(times)[math.ceil(len(times) * .95) - 1], 1),
                          local_actions_per_min=round(len(times) * 60000 / sum(times)))))


def run(binary, fixture, count):
    with subprocess.Popen([str(fixture)], stdout=subprocess.PIPE, text=True) as app:
        try:
            with subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as helper:
                try:
                    measure(helper, app, count)
                finally:
                    helper.stdin.close()
                    try:
                        helper.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        helper.kill()
        finally:
            app.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("helper", nargs="+")
    parser.add_argument("--count", type=int, default=50, choices=range(1, 301), metavar="1..300")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "targets"
        subprocess.run(["xcrun", "swiftc", str(Path(__file__).with_name("targets.swift")), "-o", str(target)], check=True)
        for binary in args.helper:
            print(binary, flush=True)
            run(binary, target, args.count)
