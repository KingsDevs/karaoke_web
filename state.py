"""In-memory karaoke session state.

Everything lives in Python memory. Restarting the server starts a brand new
karaoke session with an empty queue - this is intentional.

Every mutation happens inside ``self.lock`` and returns a full state snapshot,
which the routes broadcast to all connected clients.
"""

import asyncio
import secrets
import time
import uuid

MAX_QUEUE_LENGTH = 200

# Never sent to other clients: only the guest who added a song gets its token,
# which proves "this is my song" when they want to sing into their phone mic.
PRIVATE_FIELDS = {"owner_token"}


def public_song(song):
    return {key: value for key, value in song.items() if key not in PRIVATE_FIELDS}


class QueueError(Exception):
    """A queue operation was rejected. ``message`` is safe to show to users."""

    def __init__(self, message, status_code=400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def thumbnail_url(video_id):
    return f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg"


class KaraokeState:
    def __init__(self):
        # Changes on every server start so clients can tell a restart happened.
        self.session_id = uuid.uuid4().hex
        # Bumped on every change so clients can ignore out-of-order messages.
        self.version = 0
        # The song on screen right now. Never also present in self.queue.
        self.current_song = None
        # Upcoming songs, in play order (index 0 plays next).
        self.queue = []
        # Host switch: may the current singer use their phone as a microphone?
        self.mic_enabled = False
        # Break before each song so the next singer can get ready (0 = none).
        self.gap_seconds = 10
        self.lock = asyncio.Lock()

    # ----- helpers (call these only while holding self.lock) -----

    def _snapshot(self):
        return {
            "type": "state",
            "session_id": self.session_id,
            "version": self.version,
            # Lets clients turn "starts_at" into a countdown even if their clock differs.
            "server_time": time.time(),
            "now_playing": public_song(self.current_song) if self.current_song else None,
            "queue": [public_song(song) for song in self.queue],
            "mic_enabled": self.mic_enabled,
            "gap_seconds": self.gap_seconds,
        }

    def _changed(self):
        self.version += 1

    def _promote_next_if_idle(self):
        """If nothing is playing, the first queued song becomes the current song.
        Its video starts at "starts_at", after the break between songs."""
        if self.current_song is None and self.queue:
            song = self.queue.pop(0)
            song["status"] = "playing"
            song["started_at"] = time.time()
            song["starts_at"] = song["started_at"] + self.gap_seconds
            self.current_song = song

    def _find_index(self, song_id):
        for index, song in enumerate(self.queue):
            if song["id"] == song_id:
                return index
        raise QueueError("That song is no longer in the queue.", 404)

    def _end_current(self, song_id, status):
        """Finish/skip the current song, but only if it is the song the caller
        expects. This makes double-clicks and duplicate "ended" events harmless:
        the second request no longer matches and does nothing."""
        if self.current_song is None or self.current_song["id"] != song_id:
            return False
        # Completed/skipped songs are simply dropped from memory.
        self.current_song["status"] = status
        self.current_song = None
        self._promote_next_if_idle()
        self._changed()
        return True

    # ----- public API -----

    async def get_state(self):
        async with self.lock:
            return self._snapshot()

    async def add_song(self, video_id, title, channel, duration, requested_by):
        """Append a song. Returns (song, position, snapshot).

        position is 0 if the song started playing immediately, otherwise its
        1-based position in the upcoming queue."""
        async with self.lock:
            if self.current_song and self.current_song["video_id"] == video_id:
                raise QueueError("This song is playing right now.", 409)
            if any(song["video_id"] == video_id for song in self.queue):
                raise QueueError("This song is already in the queue.", 409)
            if len(self.queue) >= MAX_QUEUE_LENGTH:
                raise QueueError("The queue is full. Please wait for a few songs to finish.", 409)

            song = {
                "id": uuid.uuid4().hex,
                "video_id": video_id,
                "title": title,
                "channel": channel,
                "thumbnail": thumbnail_url(video_id),
                "duration": duration,
                "requested_by": requested_by,
                "owner_token": secrets.token_hex(16),
                "status": "queued",
                "added_at": time.time(),
            }
            self.queue.append(song)
            self._promote_next_if_idle()
            self._changed()

            if self.current_song is song:
                position = 0
            else:
                position = self.queue.index(song) + 1
            return dict(song), position, self._snapshot()

    async def remove_song(self, song_id):
        async with self.lock:
            self.queue.pop(self._find_index(song_id))
            self._changed()
            return self._snapshot()

    async def move_song(self, song_id, offset):
        """Move a queued song up (offset=-1) or down (offset=+1)."""
        async with self.lock:
            index = self._find_index(song_id)
            new_index = index + offset
            if 0 <= new_index < len(self.queue):
                self.queue[index], self.queue[new_index] = self.queue[new_index], self.queue[index]
                self._changed()
            return self._snapshot()

    async def clear_queue(self, stop_current=False):
        async with self.lock:
            self.queue = []
            if stop_current:
                self.current_song = None
            self._changed()
            return self._snapshot()

    async def skip_current(self, song_id):
        async with self.lock:
            self._end_current(song_id, "skipped")
            return self._snapshot()

    async def finish_current(self, song_id):
        async with self.lock:
            self._end_current(song_id, "completed")
            return self._snapshot()

    async def withdraw_song(self, song_id, owner_token):
        """A guest takes back their own song: removed if still queued, skipped if playing.
        Returns (action, song, snapshot) where action is "removed" or "skipped"."""
        async with self.lock:
            if self.current_song and self.current_song["id"] == song_id:
                song = self.current_song
            else:
                song = next((s for s in self.queue if s["id"] == song_id), None)
            if song is None:
                raise QueueError("That song is no longer in the queue.", 404)
            if not secrets.compare_digest(song["owner_token"], owner_token):
                raise QueueError("You can only change songs you added yourself.", 403)

            if song is self.current_song:
                self._end_current(song_id, "skipped")
                action = "skipped"
            else:
                self.queue.remove(song)
                self._changed()
                action = "removed"
            return action, public_song(song), self._snapshot()

    async def start_now(self, song_id):
        """End the break early ("I'm ready" / host "Start now")."""
        async with self.lock:
            song = self.current_song
            if song and song["id"] == song_id and song["starts_at"] > time.time():
                song["starts_at"] = time.time()
                self._changed()
            return self._snapshot()

    async def set_gap_seconds(self, seconds):
        async with self.lock:
            if self.gap_seconds != seconds:
                self.gap_seconds = seconds
                self._changed()
            return self._snapshot()

    async def set_mic_enabled(self, enabled):
        async with self.lock:
            if self.mic_enabled != enabled:
                self.mic_enabled = enabled
                self._changed()
            return self._snapshot()

    async def check_mic_access(self, song_id, owner_token):
        """Allow the phone mic only for the singer of the song playing right now.
        Returns the singer's name."""
        async with self.lock:
            if not self.mic_enabled:
                raise QueueError("The host has turned phone mics off.", 403)
            song = self.current_song
            if song is None or song["id"] != song_id:
                raise QueueError("You can only use the mic while your song is playing.", 409)
            if not secrets.compare_digest(song["owner_token"], owner_token):
                raise QueueError("Only the person who added this song can use the mic.", 403)
            return song["requested_by"]
