"""YouTube Data API v3 search, used only by the backend.

The API key is read from the YOUTUBE_API_KEY environment variable and sent in
the X-Goog-Api-Key header, so it never appears in URLs or logs and is never
sent to browsers.
"""

import html
import logging
import os
import re
import time

import httpx

log = logging.getLogger("karaoke.youtube")

SEARCH_URL = "https://www.googleapis.com/youtube/v3/search"
VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos"
MAX_RESULTS = 10
# Ask for more than we show, since some get filtered out as unplayable.
# A search costs the same quota whether it returns 10 or 25 results.
FETCH_RESULTS = 25
CACHE_SECONDS = 10 * 60
REQUEST_TIMEOUT = 10

# If the query already contains one of these, we don't append "karaoke".
KARAOKE_WORDS = ("karaoke", "videoke", "instrumental", "minus one", "minusone", "backing track")

PLACEHOLDER_KEYS = {"", "your_api_key_here", "your_youtube_api_key_here"}

# query (lowercase) -> (timestamp, results)
search_cache = {}
# video_id -> {"title", "channel", "duration"} learned from search results, so
# the queue can use server-side metadata instead of trusting the browser.
known_videos = {}
# video_id -> reason. Videos a guest's phone or the host screen found can't be
# played in an embedded player (e.g. a record label only allows youtube.com).
# Hidden from searches and refused in the queue for the rest of the session.
unplayable_videos = {}


def mark_unplayable(video_id, reason):
    if len(unplayable_videos) > 5000:
        unplayable_videos.clear()
    unplayable_videos[video_id] = reason


def get_region():
    """Two-letter country code from YOUTUBE_REGION (e.g. PH, US), or None."""
    region = os.getenv("YOUTUBE_REGION", "").strip().upper()
    return region if re.fullmatch(r"[A-Z]{2}", region) else None


class YouTubeError(Exception):
    """Search failed. ``message`` is friendly and safe to show to users."""

    def __init__(self, message, status_code=503):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def build_query(query):
    lowered = query.lower()
    if any(word in lowered for word in KARAOKE_WORDS):
        return query
    return f"{query} karaoke"


def parse_duration(iso_duration):
    """Convert an ISO 8601 duration such as PT4M13S into seconds."""
    match = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", iso_duration or "")
    if not match:
        return None
    days, hours, minutes, seconds = (int(part or 0) for part in match.groups())
    total = days * 86400 + hours * 3600 + minutes * 60 + seconds
    return total or None


def _raise_api_error(response):
    reason = ""
    message = ""
    try:
        error = response.json().get("error", {})
        message = error.get("message", "")
        reason = (error.get("errors") or [{}])[0].get("reason", "")
    except ValueError:
        pass
    log.error("YouTube API error: HTTP %s, reason=%r, message=%r", response.status_code, reason, message)

    if reason in ("quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"):
        raise YouTubeError("YouTube search has reached its daily limit. Please try again later.")
    if reason == "keyInvalid" or "API key not valid" in message:
        raise YouTubeError("YouTube search is not set up correctly (invalid API key). Please tell the host.")
    if response.status_code == 403:
        raise YouTubeError("YouTube search is not enabled for this API key. Please tell the host.")
    raise YouTubeError("YouTube search is temporarily unavailable.")


def playable_here(details, region):
    """False if YouTube's own data says the embedded player won't play this video.

    This catches what the API reports (embedding off, private, age-restricted,
    blocked in our country). It can't see every block - e.g. record labels that
    only allow youtube.com - so guests' phones also test each song before adding.
    """
    status = details.get("status", {})
    content = details.get("contentDetails", {})
    if not status.get("embeddable", True):
        return False
    if status.get("privacyStatus", "public") not in ("public", "unlisted"):
        return False
    if status.get("uploadStatus", "processed") != "processed":
        return False
    if content.get("contentRating", {}).get("ytRating") == "ytAgeRestricted":
        return False  # age-restricted videos never play embedded
    restriction = content.get("regionRestriction", {})
    if region and (region in restriction.get("blocked", [])
                   or ("allowed" in restriction and region not in restriction["allowed"])):
        return False
    return True


async def _add_details(client, api_key, results):
    """Add durations and drop videos YouTube says won't play embedded (costs 1 quota unit).
    If this extra request fails, results are returned unfiltered."""
    if not results:
        return results
    try:
        response = await client.get(
            VIDEOS_URL,
            params={"part": "contentDetails,status", "id": ",".join(r["video_id"] for r in results)},
            headers={"X-Goog-Api-Key": api_key},
        )
        if response.status_code != 200:
            log.warning("Could not fetch video details: HTTP %s", response.status_code)
            return results
        details = {item["id"]: item for item in response.json().get("items", [])}
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        log.warning("Could not fetch video details: %s", type(exc).__name__)
        return results

    region = get_region()
    playable = []
    for result in results:
        info = details.get(result["video_id"])
        if info is None or not playable_here(info, region):
            continue  # missing from the details = deleted or private
        result["duration"] = parse_duration(info.get("contentDetails", {}).get("duration"))
        playable.append(result)
    if len(playable) < len(results):
        log.info("Filtered out %d unplayable search results", len(results) - len(playable))
    return playable


def _visible(results):
    """Hide videos found unplayable this session and keep the first MAX_RESULTS."""
    return [r for r in results if r["video_id"] not in unplayable_videos][:MAX_RESULTS]


async def search_videos(query):
    """Search YouTube for embeddable videos. Returns a list of result dicts."""
    api_key = os.getenv("YOUTUBE_API_KEY", "").strip()
    if api_key in PLACEHOLDER_KEYS:
        log.error("YOUTUBE_API_KEY is not set. Add it to the .env file and restart the server.")
        raise YouTubeError("YouTube search is not configured yet. Please tell the host.")

    final_query = build_query(query)
    cache_key = final_query.lower()
    now = time.time()
    cached = search_cache.get(cache_key)
    if cached and now - cached[0] < CACHE_SECONDS:
        return _visible(cached[1])

    params = {
        "part": "snippet",
        "q": final_query,
        "type": "video",  # videos only: no channels or playlists
        "videoEmbeddable": "true",  # must be playable in the embedded player
        "maxResults": FETCH_RESULTS,
    }
    region = get_region()
    if region:
        params["regionCode"] = region  # results playable (and relevant) in this country
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT) as client:
            response = await client.get(SEARCH_URL, params=params, headers={"X-Goog-Api-Key": api_key})
            if response.status_code != 200:
                _raise_api_error(response)

            results = []
            for item in response.json().get("items", []):
                video_id = item.get("id", {}).get("videoId")
                snippet = item.get("snippet", {})
                if not video_id or snippet.get("liveBroadcastContent", "none") != "none":
                    continue  # skip live streams and upcoming premieres
                thumbnails = snippet.get("thumbnails", {})
                thumb = thumbnails.get("medium") or thumbnails.get("high") or thumbnails.get("default") or {}
                results.append({
                    "video_id": video_id,
                    # The API returns HTML-escaped titles like "Don&#39;t Stop".
                    "title": html.unescape(snippet.get("title", ""))[:200],
                    "channel": html.unescape(snippet.get("channelTitle", ""))[:100],
                    "thumbnail": thumb.get("url") or f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg",
                    "duration": None,
                })

            results = await _add_details(client, api_key, results)
    except httpx.HTTPError as exc:
        log.error("Could not connect to YouTube: %s: %s", type(exc).__name__, exc)
        raise YouTubeError("Could not reach YouTube. Check the host's internet connection.")
    except ValueError:
        log.error("YouTube returned a response that was not valid JSON.")
        raise YouTubeError("YouTube search is temporarily unavailable.")

    # Drop expired cache entries occasionally so memory stays small.
    if len(search_cache) > 200:
        for key in [k for k, (ts, _) in search_cache.items() if now - ts >= CACHE_SECONDS]:
            del search_cache[key]
    search_cache[cache_key] = (now, results)

    if len(known_videos) > 5000:
        known_videos.clear()
    for result in results:
        known_videos[result["video_id"]] = {
            "title": result["title"],
            "channel": result["channel"],
            "duration": result["duration"],
        }
    return _visible(results)
