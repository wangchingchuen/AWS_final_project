"""Exercise the inline share reader without waiting a day or connecting to AWS."""

import os
import textwrap
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


class ShareExpirationTests(unittest.TestCase):
    def test_link_stops_working_at_expiry_before_dynamodb_removes_the_row(self):
        template = Path(__file__).resolve().parents[1] / "deploy/share/sharing.yaml"
        source = template.read_text(encoding="utf-8").split("ZipFile: |\n", 1)[1].split("\n  Api:", 1)[0]
        reader = {}
        with patch.dict("sys.modules", {"boto3": Mock()}):
            exec(compile(textwrap.dedent(source), str(template), "exec"), reader)
        event = {"pathParameters": {"token": "q" * 43}}
        expiry = 1_800_000_000_000
        reader["db"].get_item.return_value = {"Item": {
            "expiresAt": {"N": str(expiry)},
            "prompt": {"S": "sample question"}, "reply": {"S": "sample reply"},
        }}
        with patch.dict(os.environ, {"TABLE": "test-only"}):
            for offset, expected in [(-1, 200), (0, 404), (1, 404)]:
                with self.subTest(offset=offset), patch("time.time_ns", return_value=(expiry + offset) * 1_000_000):
                    response = reader["handler"](event, None)
                    self.assertEqual(response["statusCode"], expected)
                    self.assertEqual("sample reply" in response["body"], expected == 200)
                    self.assertIn("no-store", response["headers"]["Cache-Control"])
