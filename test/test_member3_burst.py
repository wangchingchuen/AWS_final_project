"""Offline checks for the 30-second Member 3 fixture."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import member3_burst as burst


class BurstTest(unittest.TestCase):
    def test_percentiles_exclude_failed_and_missed_slots(self):
        group = [dict(ok=True, elapsed_ms=i, start_s=0, slot=0) for i in range(1, 21)]
        group.extend([dict(ok=False, elapsed_ms=9000, start_s=0, slot=0), dict(skipped=True)])
        metrics = burst.measurements(group)
        self.assertEqual((metrics['planned'], metrics['sent'], metrics['completed']), (22, 21, 20))
        self.assertEqual((metrics['failed'], metrics['skipped']), (1, 1))
        self.assertEqual(metrics['p95_ms'], 19)

    def test_slots_require_distinct_rooms_and_exact_schedule(self):
        rows = [dict(room=str(room), kind=kind, slot=t, start_s=t, ok=True, elapsed_ms=100)
                for kind, count, interval in [('chat', 5, 5), ('photo', 3, 10)]
                for room in range(count) for t in range(0, 30, interval)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'trace.jsonl'
            path.write_text('\n'.join(map(json.dumps, rows)))
            for mode in ['S', 'A']:
                result = burst.summarize(path, mode)
                self.assertEqual(result['chat']['sent'], 30)
                self.assertEqual(result['photo']['sent'], 9)
            with self.assertRaises(RuntimeError):
                burst.summarize(path, 'N')
            rows[-1]['slot'] = 10
            path.write_text('\n'.join(map(json.dumps, rows)))
            with self.assertRaises(RuntimeError):
                burst.summarize(path, 'A')

    def test_worker_pool_starts_three_mock_consumers_and_stops_them(self):
        spec = importlib.util.spec_from_file_location('aws_fixture', burst.ROOT / 'scripts/run-member3-aws.py')
        aws = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(aws)
        with patch.object(aws, 'preflight', return_value={}), patch('sys.argv', ['workers']), \
                patch('subprocess.Popen') as launch, patch('time.sleep', side_effect=KeyboardInterrupt):
            launch.return_value.poll.return_value = None
            aws.worker_pool()
            self.assertEqual(launch.call_count, 3)
            self.assertEqual(launch.return_value.wait.call_count, 3)
            for call in launch.call_args_list:
                self.assertEqual(call.args[0][-1], 'worker')
                self.assertEqual(call.kwargs['env']['ONLYYOU_COUPLE_TABLE'], 'OnlyYouChatMember3Test')
                self.assertEqual(call.kwargs['env']['MOCK_COUPLE_DELAY_MS'], '5000')
