"""N/S/A fixture for the isolated mock servers on loopback only."""

import base64
import json
import os
import random
import struct
import time
import uuid
import zlib
from functools import wraps

import gevent
from gevent.event import Event
from locust import HttpUser, constant_pacing, events, task


MODE = os.environ.get("EXPERIMENT_MODE", "N")
if MODE not in ("N", "S", "A"):
    raise ValueError("EXPERIMENT_MODE must be N, S or A")


def png_chunk(kind, payload):
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))


def sample_photo():
    width = height = 256
    pixels = b"".join(b"\0" + b"\xb3\x7b\x91" * width for _ in range(height))
    image = (b"\x89PNG\r\n\x1a\n"
             + png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
             + png_chunk(b"IDAT", zlib.compress(pixels))
             + png_chunk(b"IEND", b""))
    return base64.b64encode(image).decode("ascii")


PHOTO = sample_photo()
PHOTO_PERIOD = float(os.environ.get("PHOTO_PERIOD", "25"))


BURST = os.environ.get("MEMBER3_BURST") == "1"
PARTICIPANTS = 5 if MODE == "N" else 8
ready = Event()
arrived = finished = 0
epoch = None


def scheduled(period):
    """Start after all sessions and portraits exist. Never replay a missed slot."""
    def decorate(action):
        @wraps(action)
        def run(user):
            global arrived, finished, epoch
            if not BURST:
                return action(user)
            arrived += 1
            if arrived == PARTICIPANTS:
                epoch = time.monotonic() + 0.2
                ready.set()
            if not ready.wait(timeout=20):
                user.environment.process_exit_code = 2
                gevent.spawn(user.environment.runner.quit)
                return gevent.sleep(90)
            for slot in range(0, 30, period):
                delay = epoch + slot - time.monotonic()
                event = {"kind": action.__name__, "room": user.room, "slot": slot}
                if delay < 0:
                    event["skipped"] = True
                else:
                    gevent.sleep(delay)
                    start = time.monotonic()
                    event["start_s"] = round(start - epoch, 4)
                    event["ok"] = action(user)
                    event["elapsed_ms"] = round((time.monotonic() - start) * 1000, 2)
                with open(os.environ["MEMBER3_TRACE"], "a") as trace:
                    print(json.dumps(event), file=trace)
            gevent.sleep(max(0, epoch + 30 - time.monotonic()))
            finished += 1
            if finished == PARTICIPANTS:
                gevent.spawn(user.environment.runner.quit)
            gevent.sleep(90)  # Park until the last in-flight request finishes.
        return run
    return decorate


class SessionUser(HttpUser):
    abstract = True

    def on_start(self):
        self.room = str(uuid.uuid4())
        self.headers = {"X-Session-Id": self.room, "X-OnlyYou-Viewer": "guest"}
        with self.client.post("/api/session", json={}, headers=self.headers,
                              name="setup_session", catch_response=True) as response:
            if response.status_code != 200:
                response.failure(f"session HTTP {response.status_code}")
                raise RuntimeError("cannot create test session")


class ChatUser(SessionUser):
    abstract = False
    fixed_count = int(os.environ.get("CHAT_USERS", "5"))
    wait_time = constant_pacing(float(os.environ.get("CHAT_PERIOD", "2.5")))

    @task
    @scheduled(5)
    def chat(self):
        payload = {"requestId": str(uuid.uuid4()), "message": "合成測試訊息：今天過得如何？"}
        with self.client.post("/api/chat", json=payload, headers=self.headers,
                              name="chat", catch_response=True, timeout=15) as response:
            if response.status_code != 200 or not response.json().get("reply"):
                response.failure(f"chat HTTP {response.status_code}")
                return False
        return True


class PhotoUser(SessionUser):
    abstract = MODE == "N"
    fixed_count = int(os.environ.get("PHOTO_USERS", "1"))
    wait_time = constant_pacing(PHOTO_PERIOD)

    def on_start(self):
        super().on_start()
        with self.client.post("/api/session/portrait", json={"description": "合成測試肖像"},
                              headers=self.headers, name="setup_portrait", catch_response=True) as response:
            if response.status_code != 200:
                response.failure(f"portrait HTTP {response.status_code}")
                raise RuntimeError("cannot create mock portrait")
        if not BURST:
            time.sleep(random.uniform(0, PHOTO_PERIOD))

    @task
    @scheduled(10)
    def photo(self):
        started = time.perf_counter()
        endpoint = "/api/couple" if MODE == "S" else "/api/couple/jobs"
        payload = {"style": "chibi", "userImage": PHOTO}
        failure = None
        try:
            with self.client.post(endpoint, json=payload, headers=self.headers,
                                  name="photo_submit", catch_response=True, timeout=20) as response:
                data = response.json()
                if response.status_code != 200:
                    failure = f"photo HTTP {response.status_code}"
                    response.failure(failure)
                elif MODE == "S" and not data.get("image"):
                    failure = "sync image missing"
                    response.failure(failure)
                elif MODE == "A" and (data.get("status") != "queued" or not data.get("id")):
                    failure = "job ID missing"
                    response.failure(failure)
            if MODE == "A" and not failure:
                deadline = time.monotonic() + 60
                while time.monotonic() < deadline:
                    with self.client.get(f"/api/couple/jobs/{data['id']}", headers=self.headers,
                                         name="photo_poll", catch_response=True, timeout=20) as status:
                        result = status.json()
                        if status.status_code != 200:
                            failure = f"poll HTTP {status.status_code}"
                            status.failure(failure)
                            break
                    if result.get("status") == "completed":
                        if not result.get("image"):
                            failure = "completed image missing"
                        break
                    if result.get("status") == "failed":
                        failure = "job failed"
                        break
                    time.sleep(0.5)
                else:
                    failure = "job completion timeout"
        except Exception as error:
            failure = str(error)
        events.request.fire(request_type="PHOTO", name="photo_complete",
                            response_time=(time.perf_counter() - started) * 1000,
                            response_length=0, exception=Exception(failure) if failure else None,
                            context={})
        return failure is None
