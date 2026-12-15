"""Offline checks for the Function URL proxy. No AWS SDK or credentials required."""

import base64
import importlib.util
from email.message import Message
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location(
    "onlyyou_proxy", Path(__file__).resolve().parents[1] / "deploy" / "https" / "handler.py"
)
proxy = importlib.util.module_from_spec(spec)
with patch.dict("sys.modules", {"boto3": Mock(), "botocore": Mock(), "botocore.config": Mock()}):
    spec.loader.exec_module(proxy)


DOMAIN = "staging.example"
ORIGIN = "https://" + DOMAIN
JOB = "b6ab6cde-1357-4bad-89ab-fedcba987654"
ROOM = "2bfa89d1-2468-4def-9731-8c8d8f74dc72"
CANCEL = "/api/schedules/" + JOB


def event(method, path, body="", *, encoded=False):
    return {
        "requestContext": {"domainName": DOMAIN, "http": {"method": method}},
        "rawPath": path,
        "headers": {"Content-Type": "application/json", "Origin": ORIGIN},
        "body": body,
        "isBase64Encoded": encoded,
    }


class ProxyTests(unittest.TestCase):
    def setUp(self):
        self.env = self.enterContext(patch.dict(proxy.os.environ, {
            "ONLYYOU_UPSTREAM_HOST": "internal.example",
            "ONLYYOU_UPSTREAM_PORT": "80",
        }, clear=True))
        self.http = self.enterContext(patch.object(proxy.http.client, "HTTPConnection"))
        self.conn = self.http.return_value
        self.response = self.conn.getresponse.return_value
        self.response.status = 200
        self.response.headers = Message()
        self.response.getheaders.return_value = [("Content-Type", "application/json")]
        self.response.read.return_value = b'{"ok":true}'

    def test_delete_preserves_room_host_and_identity(self):
        req = event("DELETE", CANCEL)
        req["rawQueryString"] = "room=" + ROOM
        req["headers"].update({"Host": "ignored.example", "X-OnlyYou-Viewer": "viewer",
                               "X-Session-Id": ROOM, "X-Forwarded-Host": "ignored.example"})
        req["cookies"] = ["first=a", "second=b"]
        self.assertEqual(proxy.handler(req, None)["statusCode"], 200)
        self.http.assert_called_once_with("internal.example", 80, timeout=100)
        self.conn.request.assert_called_once_with("DELETE", CANCEL + "?room=" + ROOM, body=b"", headers={
            "Host": DOMAIN, "Cookie": "first=a; second=b", "origin": ORIGIN,
            "content-type": "application/json", "x-onlyyou-viewer": "viewer", "x-session-id": ROOM,
        })
        self.conn.close.assert_called_once()

    def test_delete_is_limited_to_a_single_uuid_v4(self):
        for path in ("/api/schedules", "/api/schedules/", CANCEL + "/", CANCEL + "/extra",
                     CANCEL.replace("-4bad-", "-1bad-"), CANCEL.replace("-89ab-", "-09ab-"),
                     "/api/schedules/invalid", "/api/session/" + JOB, "/api/Schedules/" + JOB):
            with self.subTest(path=path):
                self.assertEqual(proxy.handler(event("DELETE", path), None)["statusCode"], 405)
        self.assertEqual(proxy.handler(event("PATCH", CANCEL), None)["statusCode"], 405)
        self.http.assert_not_called()
        uppercase = "/api/schedules/" + JOB.upper()
        self.assertEqual(proxy.handler(event("DELETE", uppercase), None)["statusCode"], 200)

    def test_delete_requires_this_function_origin(self):
        for origin in (None, "null", "http://" + DOMAIN, "https://production.example", ORIGIN + ".invalid"):
            with self.subTest(origin=origin):
                req = event("DELETE", CANCEL)
                req["headers"] = {"host": "production.example"}
                if origin is not None:
                    req["headers"]["origin"] = origin
                self.assertEqual(proxy.handler(req, None)["statusCode"], 403)
        self.http.assert_not_called()

    def test_app_authorization_and_conflict_responses_are_preserved(self):
        for status in (401, 403, 404, 409, 503):
            with self.subTest(status=status):
                self.response.status = status
                self.response.read.return_value = b'{"error":"unavailable"}'
                out = proxy.handler(event("DELETE", CANCEL), None)
                self.assertEqual(out["statusCode"], status)
                self.assertEqual(base64.b64decode(out["body"]), self.response.read.return_value)

    def test_existing_methods_and_fallback_preserve_origin_for_the_app(self):
        self.env.clear()
        self.env["ONLYYOU_EC2_PRIVATE_IP"] = "10.0.0.1"
        for method, path in (("GET", "/health"), ("PUT", "/api/session/partner"), ("POST", "/auth/login")):
            with self.subTest(method=method):
                req = event(method, path)
                req["headers"]["Origin"] = "https://other.example"
                self.assertEqual(proxy.handler(req, None)["statusCode"], 200)
                self.http.assert_called_with("10.0.0.1", 8000, timeout=100)
                args, options = self.conn.request.call_args
                self.assertEqual(args, (method, path))
                self.assertEqual(options["headers"]["Host"], DOMAIN)
                self.assertEqual(options["headers"]["origin"], "https://other.example")

    def test_couple_upload_limits_apply_after_decoding(self):
        limit = 2 * 1024 * 1024
        for path in ("/api/couple", "/api/couple/jobs"):
            for encoded in (False, True):
                with self.subTest(path=path, encoded=encoded):
                    data = b"x" * limit
                    wire = base64.b64encode(data).decode() if encoded else data.decode()
                    self.assertEqual(proxy.handler(event("POST", path, wire, encoded=encoded), None)["statusCode"], 200)
                    self.assertEqual(self.conn.request.call_args.kwargs["body"], data)
                    oversized = base64.b64encode(data + b"x").decode() if encoded else wire + "x"
                    req = event("POST", path, oversized, encoded=encoded)
                    self.assertEqual(proxy.handler(req, None)["statusCode"], 413)
        self.assertEqual(self.http.call_count, 4)

    def test_small_requests_keep_their_byte_limit(self):
        for method, path in (("POST", "/api/chat"), ("PUT", "/api/couple"), ("POST", "/api/couple/jobs/")):
            with self.subTest(method=method, path=path):
                self.assertEqual(proxy.handler(event(method, path, "測" * 22000), None)["statusCode"], 413)
        self.assertEqual(proxy.handler(event("POST", "/api/couple", "!", encoded=True), None)["statusCode"], 400)
        self.http.assert_not_called()

    def test_largest_webp_result_fits_the_buffered_response(self):
        data = b'{"image":"' + base64.b64encode(b"x" * (2 * 1024 * 1024)) + b'","type":"image/webp"}'
        self.response.read.return_value = data
        out = proxy.handler(event("GET", "/api/couple/jobs/" + JOB), None)
        self.assertEqual(out["statusCode"], 200)
        self.assertLess(len(out["body"]), 6 * 1024 * 1024)
        self.assertEqual(base64.b64decode(out["body"]), data)


if __name__ == "__main__":
    unittest.main()
