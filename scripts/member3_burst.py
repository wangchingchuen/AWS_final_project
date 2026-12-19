"""Shared fixed workload for the local and isolated AWS mock fixtures."""
import argparse
import csv
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import subprocess
import time
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
PORT = 8765


def measurements(group):
    """Nearest-rank percentile over successful end-to-end calls only."""
    sent = [r for r in group if not r.get('skipped')]
    times = sorted(r['elapsed_ms'] for r in sent if r['ok'])
    return dict(planned=len(group), sent=len(sent), completed=len(times),
                failed=len(sent)-len(times), skipped=len(group)-len(sent),
                max_lag_ms=round(max((r['start_s']-r['slot'] for r in sent), default=0)*1000, 2),
                mean_ms=round(sum(times)/len(times), 2) if times else None,
                p95_ms=times[math.ceil(.95*len(times))-1] if times else None)


def summarize(trace, mode):
    results = {}
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    for kind, users, period in [('chat', 5, 5), ('photo', 0 if mode == 'N' else 3, 10)]:
        group = [r for r in rows if r['kind'] == kind]
        rooms = {r['room'] for r in group}
        slots = [(r['room'], r['slot']) for r in group]
        if len(rooms) != users or sorted(slots) != sorted(
                (room, t) for room in rooms for t in range(0, 30, period)):
            raise RuntimeError(f'Incomplete {kind} trace: {trace}')
        if group:
            results[kind] = measurements(group)
    return results


def report(folder):
    manifest = json.loads((folder / 'manifest.json').read_text())
    runs = json.loads((folder / 'summary.json').read_text())
    expected = [f'{i}_{mode}' for i in range(1, manifest['repeats'] + 1) for mode in 'NSA']
    if [run['label'] for run in runs] != expected:
        raise ValueError('Incomplete experiment, check summary.json')
    output = []
    for mode in 'NSA':
        events = []
        for run in runs:
            if run['mode'] != mode:
                continue
            trace = folder / (run['label'] + '.jsonl')
            if summarize(trace, mode) != run['metrics']:
                raise ValueError(f'Inconsistent summary and trace: {trace}')
            with (folder / (run['label'] + '_stats.csv')).open(newline='') as stats:
                counts = {r['Name']: (int(r['Request Count']), int(r['Failure Count']))
                          for r in csv.DictReader(stats)}
            for kind, metric in run['metrics'].items():
                name = 'photo_complete' if kind == 'photo' else 'chat'
                if counts.get(name, (0, 0)) != (metric['sent'], metric['failed']):
                    raise ValueError(f'Locust totals differ from {trace} for {name}')
            events.extend(json.loads(line) for line in trace.read_text().splitlines())
        for kind in ('chat', 'photo'):
            group = [e for e in events if e['kind'] == kind]
            if not group:
                continue
            values = measurements(group)
            rate = 100 * values['completed'] / values['sent'] if values['sent'] else None
            output.append(dict(environment=manifest['target'], mode=mode, kind=kind,
                               success_pct=round(rate, 2) if rate is not None else None, **values))
    with (folder / 'performance.csv').open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=output[0].keys())
        writer.writeheader()
        writer.writerows(output)


def run_round(args, mode, label, aws):
    output = args.output
    trace = output / (label + '.jsonl')
    users = 5 if mode == 'N' else 8
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', EXPERIMENT_MODE=mode, EXPERIMENT_PORT=str(PORT),
               MEMBER3_BURST='1', MEMBER3_TRACE=str(trace.resolve()), CHAT_USERS='5',
               PHOTO_USERS='3', CHAT_PERIOD='5', PHOTO_PERIOD='10',
               MOCK_CHAT_DELAY_MS='2000', MOCK_COUPLE_DELAY_MS='5000')
    script = 'scripts/experiment-server.mjs'
    if aws:
        script = 'scripts/experiment-aws.mjs'
        env.update(aws.fixture_env())
    with (output / f'{label}_server.log').open('w') as log, (output / f'{label}_locust.log').open('w') as load:
        server = subprocess.Popen([args.node, script, mode], cwd=ROOT, env=env,
                                  stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError(f'{label}: server exited, check {log.name}')
                if '"ready":true' in Path(log.name).read_text():
                    with urlopen(f'http://127.0.0.1:{PORT}/health', timeout=2) as response:
                        if response.status == 200:
                            break
                time.sleep(.1)
            else:
                raise RuntimeError('Server startup timeout')
            command = [args.locust] if args.locust else ['uvx', '--offline', '--from', 'locust', 'locust']
            command += ['-f', 'scripts/locust_member3.py', '--headless', '-u', str(users),
                        '-r', str(users), '--host', f'http://127.0.0.1:{PORT}',
                        '--csv', str(output / label), '--only-summary', '--exit-code-on-error', '0']
            subprocess.run(command, env=env, cwd=ROOT, stdout=load, stderr=subprocess.STDOUT,
                           timeout=150, check=True)
        finally:
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
    row = dict(label=label, mode=mode, metrics=summarize(trace, mode))
    if not aws and mode == 'A':
        row['worker'] = json.loads(Path(log.name).read_text().splitlines()[-1])
    return row


def main(aws=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--node', default='node')
    parser.add_argument('--locust', default='.venv/bin/locust' if aws else None)
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--report', type=Path, help='Only summarize an existing run directory')
    args = parser.parse_args()
    if args.report:
        return report(args.report)
    if args.repeats < 1:
        parser.error('repeats must be positive')
    target = 'aws' if aws else 'local'
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    args.output = (args.output or ROOT / 'output' / 'member3' / f'{target}-{stamp}').resolve()
    args.output.mkdir(parents=True, exist_ok=False)
    print(args.output, flush=True)
    manifest = dict(target=target, repeats=args.repeats, seconds=30, chat_users=5,
                    photo_users=3, chat_period=5, photo_period=10, concurrency=3)
    if aws:
        manifest.update(aws.preflight())
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2))
    results = []
    for i in range(args.repeats):
        for mode in 'NSA':
            label = f'{i+1}_{mode}'
            row = run_round(args, mode, label, aws)
            results.append(row)
            (args.output / 'summary.json').write_text(json.dumps(results, indent=2)+'\n')
            print(json.dumps(row), flush=True)
            if aws and mode == 'A':
                aws.check_drained()
    report(args.output)


if __name__ == '__main__':
    main()
