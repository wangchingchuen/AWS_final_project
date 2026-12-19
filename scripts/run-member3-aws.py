"""Run Member 3's mock N/S/A load against only the dedicated AWS test resources."""

import argparse
import csv
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
ACCOUNT = "637423242670"
REGION = "us-east-1"
TABLE = "OnlyYouChatMember3Test"
BUCKET = "onlyyou-couple-637423242670-us-east-1"
QUEUE = "https://sqs.us-east-1.amazonaws.com/637423242670/onlyyou-couple-jobs-m3"
DLQ = "https://sqs.us-east-1.amazonaws.com/637423242670/onlyyou-couple-dlq-m3"
PORT = 8765
RUNS = ((2, 4, 1, 25), (5, 10, 3, 30), (10, 21, 4, 20))


def aws(*args):
    output = subprocess.check_output(["aws", *args, "--region", REGION, "--output", "json"], text=True)
    return json.loads(output) if output.strip() else {}


def queue_depth(url):
    data = aws("sqs", "get-queue-attributes", "--queue-url", url,
               "--attribute-names", "ApproximateNumberOfMessages",
               "ApproximateNumberOfMessagesNotVisible")
    return {key: int(value) for key, value in data["Attributes"].items()}


def preflight():
    identity = aws("sts", "get-caller-identity")
    if identity["Account"] != ACCOUNT:
        raise RuntimeError("Wrong AWS account; refusing to run")
    table = aws("dynamodb", "describe-table", "--table-name", TABLE)["Table"]
    if table["TableStatus"] != "ACTIVE":
        raise RuntimeError("Member 3 DynamoDB table is not ACTIVE")
    aws("s3api", "head-bucket", "--bucket", BUCKET)
    if any(any(queue_depth(url).values()) for url in (QUEUE, DLQ)):
        raise RuntimeError("Member 3 queue or DLQ is not empty; inspect it before starting")
    sha = os.environ.get("MEMBER3_SOURCE_SHA", "").strip()
    if not sha:
        try:
            sha = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"],
                                          cwd=ROOT, text=True, stderr=subprocess.DEVNULL).strip()
        except (OSError, subprocess.CalledProcessError) as error:
            raise RuntimeError("Set MEMBER3_SOURCE_SHA to the Git commit used for the source archive") from error
    return {"account": ACCOUNT, "region": REGION, "table": TABLE,
            "bucket": BUCKET, "queue": QUEUE, "dlq": DLQ, "sha": sha,
            "started_at": datetime.now(timezone.utc).isoformat()}


def fixture_env():
    return dict(AWS_REGION=REGION, DYNAMODB_TABLE=TABLE, ONLYYOU_COUPLE_TABLE=TABLE,
                ONLYYOU_COUPLE_BUCKET=BUCKET, ONLYYOU_COUPLE_QUEUE_URL=QUEUE,
                MOCK_CHAT_DELAY_MS="2000", MOCK_COUPLE_DELAY_MS="5000")


def check_drained():
    for _ in range(30):
        if any(queue_depth(DLQ).values()):
            raise RuntimeError("DLQ contains messages; inspect before continuing")
        if not any(queue_depth(QUEUE).values()):
            return
        time.sleep(2)
    raise RuntimeError("Pending work from the previous run; stopping before next round")


def worker_pool():
    """Run this on the dedicated worker host only. No App or load generator."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    preflight()
    processes = []
    try:
        for _ in range(3):
            processes.append(subprocess.Popen(
                [args.node, "scripts/experiment-aws.mjs", "worker"], cwd=ROOT,
                env=dict(os.environ, **fixture_env())))
        while all(process.poll() is None for process in processes):
            time.sleep(1)
        raise RuntimeError("Worker exited; stop the experiment and inspect worker logs")
    except KeyboardInterrupt:
        pass
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()
        for process in processes:
            stop(process)


def ready(mode):
    try:
        with urlopen(f"http://127.0.0.1:{PORT}/api/couple/status", timeout=1) as response:
            data = json.load(response)
        return data["asyncEnabled"] is (mode == "A") and data["enabled"] is (mode != "N")
    except Exception:
        return False


def stop(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=25)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def stats(path):
    with path.open(newline="") as handle:
        rows = list(csv.DictReader(handle))
    return {row["Name"]: {
        "count": int(row["Request Count"]),
        "failures": int(row["Failure Count"]),
        "rps": round(float(row["Requests/s"]), 3),
        "p50_ms": float(row["50%"]),
        "p95_ms": float(row["95%"]),
    } for row in rows if row["Name"] in ("chat", "photo_submit", "photo_complete", "photo_poll")}


def one(node, locust, seconds, output, rate, mode, chat_users, photo_users, photo_period):
    label = f"{rate}rps_{mode}"
    env = dict(os.environ, AWS_REGION=REGION, DYNAMODB_TABLE=TABLE,
               ONLYYOU_COUPLE_BUCKET=BUCKET, ONLYYOU_COUPLE_QUEUE_URL=QUEUE,
               MOCK_CHAT_DELAY_MS="2000", MOCK_COUPLE_DELAY_MS="5000",
               EXPERIMENT_PORT=str(PORT), EXPERIMENT_MODE=mode,
               CHAT_USERS=str(chat_users), PHOTO_USERS=str(photo_users),
               CHAT_PERIOD="2.05", PHOTO_PERIOD=str(photo_period))
    users = chat_users + (photo_users if mode != "N" else 0)
    server = worker = None
    result = None
    with (output / f"{label}_server.log").open("w") as server_log, \
         (output / f"{label}_worker.log").open("w") as worker_log, \
         (output / f"{label}_locust.log").open("w") as locust_log:
        try:
            if mode == "A":
                worker = subprocess.Popen([node, "scripts/experiment-aws.mjs", "worker"],
                                          cwd=ROOT, env=env, stdout=worker_log, stderr=subprocess.STDOUT)
            server = subprocess.Popen([node, "scripts/experiment-aws.mjs", mode],
                                      cwd=ROOT, env=env, stdout=server_log, stderr=subprocess.STDOUT)
            for _ in range(100):
                if ready(mode):
                    break
                if server.poll() is not None or (worker and worker.poll() is not None):
                    raise RuntimeError(f"{label}: App or Worker exited; inspect logs")
                time.sleep(0.2)
            else:
                raise RuntimeError(f"{label}: App did not become ready")
            command = [locust, "-f", "scripts/locust_member3.py", "--headless",
                       "-u", str(users), "-r", "5", "-t", f"{seconds}s",
                       "--host", f"http://127.0.0.1:{PORT}",
                       "--csv", str(output / label), "--only-summary", "--stop-timeout", "60"]
            result = subprocess.run(command, cwd=ROOT, env=env, stdout=locust_log,
                                    stderr=subprocess.STDOUT, timeout=seconds + 100, check=False)
            if mode == "A":
                # Allow already accepted jobs to settle before stopping the worker.
                for _ in range(30):
                    if not any(queue_depth(QUEUE).values()):
                        break
                    time.sleep(2)
        finally:
            stop(server)
            stop(worker)
    return {"label": label, "target_chat_rps": rate, "mode": mode,
            "duration_s": seconds, "locust_exit": result.returncode if result else None,
            "metrics": stats(output / f"{label}_stats.csv") if result else {},
            "queue_after": queue_depth(QUEUE), "dlq_after": queue_depth(DLQ),
            "finished_at": datetime.now(timezone.utc).isoformat()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--node", default="node")
    parser.add_argument("--locust", default=".venv/bin/locust")
    parser.add_argument("--duration", type=int, default=60)
    parser.add_argument("--rates", type=int, nargs="+", choices=(2, 5, 10), default=(2, 5, 10))
    parser.add_argument("--modes", nargs="+", choices=("N", "S", "A"), default=("N", "S", "A"))
    parser.add_argument("--output", type=Path,
                        default=ROOT / "docs" / "evidence" / f"member3-aws-{date.today().isoformat()}" / "load")
    args = parser.parse_args()
    if args.duration < 20:
        parser.error("duration must be at least 20 seconds")
    if not Path(args.locust).exists() and not Path(args.locust).is_absolute():
        parser.error("Locust executable not found; install it in .venv or pass --locust")
    manifest = preflight()
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    summary_path = args.output / "summary.json"
    results = json.loads(summary_path.read_text()) if summary_path.exists() else []
    for rate, chat_users, photo_users, photo_period in RUNS:
        if rate not in args.rates:
            continue
        for mode in ("N", "S", "A"):
            if mode not in args.modes:
                continue
            row = one(args.node, args.locust, args.duration, args.output,
                      rate, mode, chat_users, photo_users, photo_period)
            results = [previous for previous in results if previous["label"] != row["label"]]
            results.append(row)
            summary_path.write_text(json.dumps(results, indent=2) + "\n")
            print(json.dumps(row), flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["burst"]:
        import member3_burst
        del sys.argv[1]
        member3_burst.main(aws=sys.modules[__name__])
    elif sys.argv[1:2] == ["workers"]:
        del sys.argv[1]
        signal.signal(signal.SIGTERM, signal.default_int_handler)
        worker_pool()
    else:
        main()
