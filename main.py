"""Local-network karaoke server.

Run with:
    uvicorn main:app --host 0.0.0.0 --port 8000
or:
    python main.py
or, with HTTPS so guests can sing into their phone's microphone:
    python main.py --https
"""

import asyncio
import io
import json
import logging
import os
import re
import socket
import sys
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path

import qrcode
from dotenv import load_dotenv
from fastapi import FastAPI, Path as PathParam, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field, field_validator

import youtube
from state import KaraokeState, QueueError

load_dotenv()

# HTTPS is on when uvicorn is given a certificate on the command line, or when
# started with `python main.py` plus --https or HTTPS=true in .env. The uvicorn
# command can't switch to HTTPS by itself: it sets up TLS before loading this
# file, so HTTPS=true alone does nothing there (print_banner warns about it).
HTTPS_REQUESTED = "--https" in sys.argv or os.getenv("HTTPS", "").strip().lower() in ("1", "true", "yes")
STARTED_WITH_PYTHON = Path(sys.argv[0]).name == "main.py"
HTTPS_MODE = any(arg.startswith("--ssl-certfile") for arg in sys.argv) or (STARTED_WITH_PYTHON and HTTPS_REQUESTED)
SCHEME = "https" if HTTPS_MODE else "http"

logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s - %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("karaoke")

BASE_DIR = Path(__file__).resolve().parent

VIDEO_ID_PATTERN = r"^[A-Za-z0-9_-]{11}$"
SONG_ID_PATTERN = r"^[a-f0-9]{32}$"
TOKEN_PATTERN = r"^[a-f0-9]{32}$"
MAX_NAME_LENGTH = 30
MAX_QUERY_LENGTH = 100
MAX_SDP_LENGTH = 30000
MIC_ANSWER_TIMEOUT = 15


# ---------------------------------------------------------------------------
# Networking helpers
# ---------------------------------------------------------------------------

def get_lan_ip():
    """Best guess at this computer's LAN IPv4 address, or None."""
    # Connecting a UDP socket sends no packets; it just makes the OS pick the
    # network interface it would use, whose address we then read.
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    # Fallback for machines without a default route (e.g. offline Wi-Fi).
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                return ip
    except OSError:
        pass
    return None


def get_port_for_banner():
    """The port uvicorn was started with (from --port), else $PORT, else 8000."""
    args = sys.argv[1:]
    for index, arg in enumerate(args):
        if arg == "--port" and index + 1 < len(args):
            return args[index + 1]
        if arg.startswith("--port="):
            return arg.split("=", 1)[1]
    return os.getenv("PORT", "8000")


def guest_url_for(request):
    """The URL guests should open, based on how the host reached this page."""
    hostname = request.url.hostname
    if hostname in (None, "localhost", "127.0.0.1", "::1", "0.0.0.0"):
        hostname = get_lan_ip()
    if not hostname:
        return None
    scheme = request.url.scheme
    port = request.url.port
    default_port = 443 if scheme == "https" else 80
    port_part = f":{port}" if port and port != default_port else ""
    return f"{scheme}://{hostname}{port_part}/"


def print_banner():
    port = get_port_for_banner()
    ip = get_lan_ip()
    lines = ["", "=" * 52, "  Karaoke server started.", "", "  Host screen:", f"    {SCHEME}://localhost:{port}/host", ""]
    if ip:
        lines += ["  Guest page (phones on the same Wi-Fi):", f"    {SCHEME}://{ip}:{port}/"]
    else:
        lines += [
            "  Could not detect this computer's LAN IP address.",
            f"  Find it manually and give guests {SCHEME}://<LAN_IP>:{port}/",
            "    Windows: run 'ipconfig'  (IPv4 Address)",
            "    macOS:   run 'ipconfig getifaddr en0'",
            "    Linux:   run 'hostname -I' or 'ip addr'",
        ]
    if HTTPS_MODE:
        lines += ["", "  HTTPS is on (self-signed certificate): browsers will show a",
                  "  security warning once. Tap 'Advanced' -> 'Proceed' to continue."]
    elif HTTPS_REQUESTED:
        lines += ["", "  NOTE: HTTPS=true is set, but this server is plain HTTP because",
                  "  the uvicorn command can't enable HTTPS from .env. For HTTPS run:",
                  "    python main.py"]
    else:
        lines += ["", "  Phone mics need HTTPS: start with 'python main.py --https'."]
    if os.getenv("YOUTUBE_API_KEY", "").strip() in youtube.PLACEHOLDER_KEYS:
        lines += ["", "  WARNING: YOUTUBE_API_KEY is not set - search will not work.", "  Copy .env.example to .env and add your key."]
    lines += ["=" * 52, ""]
    print("\n".join(lines), flush=True)


FAVORITES_FILE = BASE_DIR / "songs.json"
_favorites_cache = {"mtime": None, "data": {"categories": []}}


def _short_text(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def load_favorites():
    """The 'Party favorites' list from songs.json, re-read whenever the file changes.
    Bad entries are skipped rather than breaking the page."""
    try:
        mtime = FAVORITES_FILE.stat().st_mtime
    except OSError:
        return {"categories": []}
    if mtime == _favorites_cache["mtime"]:
        return _favorites_cache["data"]
    try:
        raw = json.loads(FAVORITES_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        log.error("Could not read songs.json: %s", exc)
        return _favorites_cache["data"]  # keep the last good version

    categories = []
    for category in raw.get("categories", []) if isinstance(raw, dict) else []:
        if not isinstance(category, dict):
            continue
        songs = []
        for song in category.get("songs", []):
            if not isinstance(song, dict):
                continue
            title, artist = _short_text(song.get("title"), 100), _short_text(song.get("artist"), 100)
            if not title:
                continue
            entry = {"title": title, "artist": artist}
            video_id = song.get("video_id")
            if isinstance(video_id, str) and re.fullmatch(VIDEO_ID_PATTERN, video_id):
                entry["video_id"] = video_id
            songs.append(entry)
        name = _short_text(category.get("name"), 40)
        if name and songs:
            categories.append({"name": name, "emoji": _short_text(category.get("emoji"), 8), "songs": songs})

    _favorites_cache.update(mtime=mtime, data={"categories": categories})
    log.info("Loaded %d favorite songs from songs.json", sum(len(c["songs"]) for c in categories))
    return _favorites_cache["data"]


@lru_cache(maxsize=16)
def qr_png(url):
    image = qrcode.make(url, box_size=10, border=2)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


# ---------------------------------------------------------------------------
# Rate limiting (tiny, in-memory, keyed by client IP)
# ---------------------------------------------------------------------------

class RateLimiter:
    def __init__(self, max_calls, period_seconds):
        self.max_calls = max_calls
        self.period = period_seconds
        self.calls = defaultdict(deque)

    def allow(self, key):
        now = time.monotonic()
        calls = self.calls[key]
        while calls and now - calls[0] > self.period:
            calls.popleft()
        if len(calls) >= self.max_calls:
            return False
        calls.append(now)
        return True


search_limiter = RateLimiter(max_calls=10, period_seconds=30)
add_limiter = RateLimiter(max_calls=6, period_seconds=30)
report_limiter = RateLimiter(max_calls=10, period_seconds=30)
# Reactions are meant to be tapped a lot; this only stops floods.
reaction_limiter = RateLimiter(max_calls=25, period_seconds=10)


def client_ip(request):
    return request.client.host if request.client else "unknown"


# ---------------------------------------------------------------------------
# WebSocket broadcasting
# ---------------------------------------------------------------------------

class ConnectionManager:
    def __init__(self):
        self.active = set()
        # Host screens, oldest first. Mic connections go to the newest one.
        self.hosts = []

    async def connect(self, websocket, is_host=False):
        await websocket.accept()
        self.active.add(websocket)
        if is_host:
            self.hosts.append(websocket)

    def disconnect(self, websocket):
        self.active.discard(websocket)
        if websocket in self.hosts:
            self.hosts.remove(websocket)

    async def broadcast_to_hosts(self, message):
        """Send to every open host screen (e.g. reactions, which only the TV shows)."""
        text = json.dumps(message)

        async def send(websocket):
            try:
                await asyncio.wait_for(websocket.send_text(text), timeout=5)
            except Exception:
                self.disconnect(websocket)

        await asyncio.gather(*(send(ws) for ws in list(self.hosts)))

    async def send_to_host(self, message):
        """Send a message to the most recently opened host screen. Returns False if none is connected."""
        if not self.hosts:
            return False
        websocket = self.hosts[-1]
        try:
            await asyncio.wait_for(websocket.send_text(json.dumps(message)), timeout=5)
            return True
        except Exception:
            self.disconnect(websocket)
            return False

    async def broadcast(self, message):
        text = json.dumps(message)

        async def send(websocket):
            try:
                await asyncio.wait_for(websocket.send_text(text), timeout=5)
            except Exception:
                # Dead or very slow client; it will reconnect and fetch /api/state.
                self.disconnect(websocket)

        await asyncio.gather(*(send(ws) for ws in list(self.active)))


# ---------------------------------------------------------------------------
# App setup
# ---------------------------------------------------------------------------

state = KaraokeState()
manager = ConnectionManager()


@asynccontextmanager
async def lifespan(app):
    print_banner()
    yield


app = FastAPI(title="Karaoke Night", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
templates = Jinja2Templates(directory=BASE_DIR / "templates")
# Changes on each restart so phones don't keep stale cached JS/CSS.
templates.env.globals["static_version"] = int(time.time())


@app.exception_handler(QueueError)
async def queue_error_handler(request, exc):
    return JSONResponse({"detail": exc.message}, status_code=exc.status_code)


@app.exception_handler(youtube.YouTubeError)
async def youtube_error_handler(request, exc):
    return JSONResponse({"detail": exc.message}, status_code=exc.status_code)


FRIENDLY_FIELD_ERRORS = {
    "requested_by": f"Please enter your name (up to {MAX_NAME_LENGTH} characters).",
    "video_id": "That doesn't look like a valid YouTube video.",
    "song_id": "Unknown song.",
    "q": f"Search must be between 1 and {MAX_QUERY_LENGTH} characters.",
    "title": "Song title is too long.",
    "channel": "Channel name is too long.",
    "owner_token": "You can only change songs you added yourself.",
    "sdp": "Invalid microphone connection request.",
}


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request, exc):
    """Turn Pydantic's error list into one friendly message."""
    detail = "Invalid request."
    for error in exc.errors():
        field = error.get("loc", [None])[-1]
        if field in FRIENDLY_FIELD_ERRORS:
            detail = FRIENDLY_FIELD_ERRORS[field]
            break
    return JSONResponse({"detail": detail}, status_code=422)


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------

def _clean_text(value):
    # Collapse whitespace (including newlines/tabs) and trim.
    return " ".join(value.split()) if isinstance(value, str) else value


class AddSongRequest(BaseModel):
    video_id: str = Field(pattern=VIDEO_ID_PATTERN)
    title: str = Field(default="", max_length=200)
    channel: str = Field(default="", max_length=100)
    requested_by: str = Field(min_length=1, max_length=MAX_NAME_LENGTH)

    @field_validator("title", "channel", "requested_by", mode="before")
    @classmethod
    def clean_text(cls, value):
        return _clean_text(value)


class SongRef(BaseModel):
    song_id: str = Field(pattern=SONG_ID_PATTERN)


class ClearQueueRequest(BaseModel):
    stop_current: bool = False


REACTION_EMOJIS = ("👏", "🔥", "😂", "❤️", "🎉")


class GapRequest(BaseModel):
    gap_seconds: int = Field(ge=0, le=60)


class ReactionRequest(BaseModel):
    emoji: str = Field(max_length=8)
    name: str = Field(default="", max_length=MAX_NAME_LENGTH)

    @field_validator("name", mode="before")
    @classmethod
    def clean_name(cls, value):
        return _clean_text(value)


class UnplayableReport(BaseModel):
    # YouTube player error code (100 = removed/private, 101/150 = embedding blocked).
    code: int | None = Field(default=None, ge=0, le=1000)


class OwnerRequest(BaseModel):
    owner_token: str = Field(pattern=TOKEN_PATTERN)


class MicEnabledRequest(BaseModel):
    enabled: bool


class MicOfferRequest(BaseModel):
    song_id: str = Field(pattern=SONG_ID_PATTERN)
    owner_token: str = Field(pattern=TOKEN_PATTERN)
    sdp: str = Field(min_length=1, max_length=MAX_SDP_LENGTH)
    # The phone's own microphone delay, if its browser reports one (shown on the host).
    capture_latency_ms: float | None = Field(default=None, ge=0, le=2000)


class MicAnswerRequest(BaseModel):
    session_id: str = Field(pattern=SONG_ID_PATTERN)
    sdp: str = Field(default="", max_length=MAX_SDP_LENGTH)
    error: str = Field(default="", max_length=200)


class MicStopRequest(BaseModel):
    song_id: str = Field(pattern=SONG_ID_PATTERN)
    owner_token: str = Field(pattern=TOKEN_PATTERN)


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------

@app.get("/")
async def guest_page(request: Request):
    return templates.TemplateResponse(request, "index.html")


@app.get("/host")
async def host_page(request: Request):
    return templates.TemplateResponse(request, "host.html", {"guest_url": guest_url_for(request)})


@app.get("/qr.png")
async def qr_code(request: Request):
    url = guest_url_for(request)
    if not url:
        return Response(status_code=404)
    return Response(qr_png(url), media_type="image/png", headers={"Cache-Control": "no-cache"})


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------

@app.get("/api/state")
async def get_state():
    return await state.get_state()


@app.get("/api/favorites")
async def favorites():
    return load_favorites()


@app.get("/api/search")
async def search(request: Request, q: str = Query(min_length=1, max_length=MAX_QUERY_LENGTH)):
    query = _clean_text(q)
    if not query:
        return JSONResponse({"detail": "Type a song name to search."}, status_code=400)
    if not search_limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "You're searching very fast! Please wait a few seconds."}, status_code=429)
    results = await youtube.search_videos(query)
    return {"query": youtube.build_query(query), "results": results}


UNPLAYABLE_MESSAGE = "This video can only be played on YouTube. Please pick another version."


@app.post("/api/videos/{video_id}/unplayable")
async def report_unplayable(request: Request, body: UnplayableReport, video_id: str = PathParam(pattern=VIDEO_ID_PATTERN)):
    """A guest's phone (before adding) or the host screen (during playback) found
    that YouTube won't play this video in an embedded player."""
    if not report_limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Too many reports. Please wait a few seconds."}, status_code=429)
    youtube.mark_unplayable(video_id, body.code)
    title = youtube.known_videos.get(video_id, {}).get("title", video_id)
    log.info("Marked %r as unplayable (YouTube player error %s)", title, body.code)
    return {"ok": True}


@app.post("/api/queue")
async def add_to_queue(request: Request, body: AddSongRequest):
    if body.video_id in youtube.unplayable_videos:
        return JSONResponse({"detail": UNPLAYABLE_MESSAGE, "reason": "unplayable"}, status_code=409)
    if not add_limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Slow down a little! Please wait a few seconds before adding more songs."}, status_code=429)

    # Prefer metadata we got from YouTube ourselves over what the browser sent.
    known = youtube.known_videos.get(body.video_id, {})
    title = known.get("title") or body.title or "Untitled video"
    channel = known.get("channel") or body.channel

    song, position, snapshot = await state.add_song(
        video_id=body.video_id,
        title=title,
        channel=channel,
        duration=known.get("duration"),
        requested_by=body.requested_by,
    )
    log.info("%s added %r (%s)", song["requested_by"], song["title"], song["video_id"])
    await manager.broadcast(snapshot)
    return {"song": song, "position": position, "state": snapshot}


@app.post("/api/queue/clear")
async def clear_queue(body: ClearQueueRequest):
    snapshot = await state.clear_queue(stop_current=body.stop_current)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.delete("/api/queue/{song_id}")
async def remove_from_queue(song_id: str = PathParam(pattern=SONG_ID_PATTERN)):
    snapshot = await state.remove_song(song_id)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/queue/{song_id}/move-up")
async def move_up(song_id: str = PathParam(pattern=SONG_ID_PATTERN)):
    snapshot = await state.move_song(song_id, -1)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/queue/{song_id}/move-down")
async def move_down(song_id: str = PathParam(pattern=SONG_ID_PATTERN)):
    snapshot = await state.move_song(song_id, 1)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/queue/{song_id}/withdraw")
async def withdraw_my_song(body: OwnerRequest, song_id: str = PathParam(pattern=SONG_ID_PATTERN)):
    """Guests: remove your own queued song, or skip your own song while it plays.
    The owner_token (given only to whoever added the song) proves it's yours."""
    action, song, snapshot = await state.withdraw_song(song_id, body.owner_token)
    log.info("%s %s their song %r", song["requested_by"], action, song["title"])
    await manager.broadcast(snapshot)
    return {"action": action, "state": snapshot}


@app.post("/api/player/skip")
async def skip(body: SongRef):
    snapshot = await state.skip_current(body.song_id)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/player/start-now")
async def start_now(body: SongRef):
    """End the break before a song early: the singer's "I'm ready" or the host's "Start now"."""
    snapshot = await state.start_now(body.song_id)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/settings/gap")
async def set_gap(body: GapRequest):
    snapshot = await state.set_gap_seconds(body.gap_seconds)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/reactions")
async def react(request: Request, body: ReactionRequest):
    if body.emoji not in REACTION_EMOJIS:
        return JSONResponse({"detail": "Unknown reaction."}, status_code=422)
    if not reaction_limiter.allow(client_ip(request)):
        return JSONResponse({"detail": "Easy there! Too many reactions."}, status_code=429)
    await manager.broadcast_to_hosts({"type": "reaction", "emoji": body.emoji, "name": body.name})
    return {"ok": True}


@app.post("/api/player/ended")
async def ended(body: SongRef):
    snapshot = await state.finish_current(body.song_id)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


# ---------------------------------------------------------------------------
# Phone microphone (WebRTC)
#
# The singer's phone and the host screen connect directly to each other with
# WebRTC; audio never passes through this server. The server only relays the
# one-time connection setup: the phone POSTs an "offer", the server forwards it
# to the host screen over its WebSocket, the host POSTs back an "answer", and
# the server returns that answer as the response to the phone's request.
# ---------------------------------------------------------------------------

# session_id -> Future that receives the host's answer
mic_sessions = {}


@app.post("/api/mic/enabled")
async def set_mic_enabled(body: MicEnabledRequest):
    snapshot = await state.set_mic_enabled(body.enabled)
    await manager.broadcast(snapshot)
    return {"state": snapshot}


@app.post("/api/mic/offer")
async def mic_offer(body: MicOfferRequest):
    singer = await state.check_mic_access(body.song_id, body.owner_token)

    session_id = uuid.uuid4().hex
    answer = asyncio.get_running_loop().create_future()
    mic_sessions[session_id] = answer
    try:
        delivered = await manager.send_to_host({
            "type": "mic_offer",
            "session_id": session_id,
            "song_id": body.song_id,
            "singer": singer,
            "sdp": body.sdp,
            "capture_latency_ms": body.capture_latency_ms,
        })
        if not delivered:
            return JSONResponse({"detail": "The host screen isn't connected right now."}, status_code=503)
        result = await asyncio.wait_for(answer, timeout=MIC_ANSWER_TIMEOUT)
    except asyncio.TimeoutError:
        return JSONResponse({"detail": "The host screen didn't respond. Try again."}, status_code=504)
    finally:
        mic_sessions.pop(session_id, None)

    if result.error or not result.sdp:
        return JSONResponse({"detail": result.error or "The host screen couldn't connect your mic."}, status_code=409)
    log.info("%s connected their phone mic", singer)
    return {"sdp": result.sdp}


@app.post("/api/mic/answer")
async def mic_answer(body: MicAnswerRequest):
    answer = mic_sessions.get(body.session_id)
    if answer and not answer.done():
        answer.set_result(body)
    return {"ok": True}


@app.post("/api/mic/stop")
async def mic_stop(body: MicStopRequest):
    try:
        await state.check_mic_access(body.song_id, body.owner_token)
    except QueueError:
        return {"ok": True}  # song already over: the host has closed the mic itself
    await manager.send_to_host({"type": "mic_stop", "song_id": body.song_id})
    return {"ok": True}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket, is_host=websocket.query_params.get("role") == "host")
    try:
        await websocket.send_text(json.dumps(await state.get_state()))
        while True:
            # Clients send "ping" periodically so both sides notice dead links.
            if await websocket.receive_text() == "ping":
                await websocket.send_text('{"type": "pong"}')
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.debug("WebSocket closed: %s", exc)
    finally:
        manager.disconnect(websocket)


if __name__ == "__main__":
    import uvicorn

    ssl_options = {}
    if HTTPS_MODE:
        from https_cert import ensure_certificate

        cert_file, key_file = ensure_certificate(get_lan_ip())
        ssl_options = {"ssl_certfile": str(cert_file), "ssl_keyfile": str(key_file)}
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), **ssl_options)
