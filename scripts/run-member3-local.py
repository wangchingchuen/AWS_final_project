"""Repeatable local mock load smoke test; it never targets an external host."""

import argparse
import csv
from datetime import date
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
PORT = 8765
RUNS = (
    (2, 4, 1, 25),
    (5, 10, 3, 30),
    (10, 21, 4, 20),
)


def ready():
    try:
        with urlopen(f"http://127.0.0.1:{PORT}/health", timeout=1) as response:
            return response.status == 200
    except Exception:
        return False


def read_stats(path):
    with path.open(newline="") as handle:
        rows = list(csv.DictReader(handle))
    return {row["Name"]: {
        "count": int(row["Request Count"]),
        "failures": int(row["Failure Count"]),
        "rps": round(float(row["Requests/s"]), 3),
        "p50_ms": float(row["50%"]),
        "p95_ms": float(row["95%"]),
    } for row in rows if row["Name"] in ("chat", "photo_submit", "photo_complete", "photo_poll")}


def run_one(node, duration, output, rate, mode, chat_users, photo_users, photo_period):
    label = f"{rate}rps_{mode}"
    env = dict(os.environ, EXPERIMENT_MODE=mode, EXPERIMENT_PORT=str(PORT),
               CHAT_USERS=str(chat_users), PHOTO_USERS=str(photo_users),
               CHAT_PERIOD="2.05", PHOTO_PERIOD=str(photo_period))
    server_log = output / f"{label}_server.log"
    locust_log = output / f"{label}_locust.log"
    prefix = output / label
    with server_log.open("w") as server_output, locust_log.open("w") as locust_output:
        server = subprocess.Popen([node, "scripts/experiment-server.mjs", mode], cwd=ROOT,
                                  env=env, stdout=server_output, stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if ready():
                    break
                if server.poll() is not None:
                    raise RuntimeError(f"{label}: server exited early")
                time.sleep(0.1)
            else:
                raise RuntimeError(f"{label}: server did not become ready")
            users = chat_users + (photo_users if mode != "N" else 0)
            command = ["uvx", "--offline", "--from", "locust", "locust",
                       "-f", "scripts/locust_member3.py", "--headless",
                       "-u", str(users), "-r", "5", "-t", f"{duration}s",
                       "--host", f"http://127.0.0.1:{PORT}",
                       "--csv", str(prefix), "--only-summary", "--stop-timeout", "60"]
            result = subprocess.run(command, cwd=ROOT, env=env, stdout=locust_output,
                                    stderr=subprocess.STDOUT, timeout=duration + 90, check=False)
            if mode == "A":
                # Let work already accepted by the local queue finish before stopping it.
                time.sleep(30)
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
    metrics = read_stats(output / f"{label}_stats.csv")
    worker = {}
    for line in server_log.read_text().splitlines():
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            continue
        if "peakQueue" in data:
            worker = data
    return {"label": label, "mode": mode, "target_chat_rps": rate,
            "duration_s": duration, "locust_exit": result.returncode,
            "metrics": metrics, "worker": worker}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--node", default="node", help="Node 24 executable")
    parser.add_argument("--duration", type=int, default=60)
    parser.add_argument("--rates", type=int, nargs="+", choices=(2, 5, 10), default=(2, 5, 10))
    parser.add_argument("--modes", nargs="+", choices=("N", "S", "A"), default=("N", "S", "A"))
    parser.add_argument("--output", type=Path,
                        default=ROOT / "docs" / "evidence" / f"member3-local-{date.today().isoformat()}" / "initial")
    args = parser.parse_args()
    if args.duration < 20:
        parser.error("duration must be at least 20 seconds")
    args.output.mkdir(parents=True, exist_ok=True)
    summary_path = args.output / "summary.json"
    results = json.loads(summary_path.read_text()) if summary_path.exists() else []
    for rate, chat_users, photo_users, photo_period in RUNS:
        if rate not in args.rates:
            continue
        for mode in ("N", "S", "A"):
            if mode not in args.modes:
                continue
            row = run_one(args.node, args.duration, args.output, rate, mode,
                          chat_users, photo_users, photo_period)
            results = [previous for previous in results if previous["label"] != row["label"]]
            results.append(row)
            summary_path.write_text(json.dumps(results, indent=2) + "\n")
            print(json.dumps(row), flush=True)


if __name__ == "__main__":
    main()
