"""Forward the OnlyYou Function URL to the internal ALB or fallback EC2."""

import base64
import binascii
import http.client
import os
import re

import boto3
from botocore.config import Config


# A buffered Lambda response must fit in 6 MiB after base64 and JSON encoding.
INLINE_BYTES = 4 * 1024 * 1024
# Match the UUID v4 accepted by identifier() in chat/session.mjs.
CANCEL_PATH = re.compile(r"/api/schedules/(?i:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})")
REQUEST_HEADERS = {"content-type", "origin", "x-session-id", "x-onlyyou-viewer"}
RESPONSE_HEADERS = {"content-type", "cache-control", "location", "referrer-policy",
                    "x-content-type-options"}


def handler(event, context):
    request = event["requestContext"]
    path = event["rawPath"]
    if not path.startswith("/") or path.startswith("//"):
        return {"statusCode": 400}
    method = request["http"]["method"]
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items() if k.lower() in REQUEST_HEADERS}
    if method == "DELETE" and CANCEL_PATH.fullmatch(path):
        # The app still checks the signed-in account and room ownership.
        if headers.get("origin") != "https://" + request["domainName"]:
            return {"statusCode": 403}
    elif method not in {"GET", "PUT", "POST"}:
        return {"statusCode": 405}
    raw_body = event.get("body") or ""
    # Both sync and queued couple submissions contain a resized image.
    request_limit = 2 * 1024 * 1024 if method == "POST" and path in ("/api/couple", "/api/couple/jobs") else 65536
    # The Function URL may wrap the entire request in base64. Limit the decoded HTTP body.
    encoded = event.get("isBase64Encoded")
    wire_limit = 4 * ((request_limit + 2) // 3) if encoded else request_limit
    if len(raw_body) > wire_limit:
        return {"statusCode": 413}
    try:
        body = base64.b64decode(raw_body, validate=True) if encoded else raw_body.encode()
    except (binascii.Error, ValueError):
        return {"statusCode": 400}
    if len(body) > request_limit:
        return {"statusCode": 413}
    headers["Host"] = request["domainName"]
    if event.get("cookies"):
        headers["Cookie"] = "; ".join(event["cookies"])
    query = event.get("rawQueryString")
    target = path + ("?" + query if query else "")
    conn = http.client.HTTPConnection(
        os.environ.get("ONLYYOU_UPSTREAM_HOST") or os.environ["ONLYYOU_EC2_PRIVATE_IP"],
        int(os.environ.get("ONLYYOU_UPSTREAM_PORT", "8000")),
        timeout=100,
    )
    try:
        conn.request(method, target, body=body, headers=headers)
        res = conn.getresponse()
        data = res.read(INLINE_BYTES + 1)
        if len(data) > INLINE_BYTES:
            # Larger portraits stay in their existing private bucket. The signed link expires in a minute.
            image = re.fullmatch(r"/portraits/([a-f0-9]{64})", path)
            if method != "GET" or res.status != 200 or not image:
                return {"statusCode": 502}
            s3 = boto3.client("s3", config=Config(signature_version="s3v4", s3={"us_east_1_regional_endpoint": "regional"}))
            url = s3.generate_presigned_url("get_object", Params={
                "Bucket": os.environ["ONLYYOU_PORTRAIT_BUCKET"], "Key": "portraits/" + image[1]
            }, ExpiresIn=60)
            return {"statusCode": 307, "headers": {"location": url, "cache-control": "no-store"}}
        fields = {k.lower(): v for k, v in res.getheaders() if k.lower() in RESPONSE_HEADERS}
        fields["strict-transport-security"] = "max-age=31536000"
        return {"statusCode": res.status, "headers": fields, "cookies": res.headers.get_all("Set-Cookie") or [],
                "isBase64Encoded": True, "body": base64.b64encode(data).decode("ascii")}
    except (OSError, http.client.HTTPException):
        return {"statusCode": 503, "headers": {"cache-control": "no-store"}, "body": "OnlyYou is temporarily unavailable."}
    finally:
        conn.close()
