/* Host page: YouTube player, queue management, and playback controls.
 *
 * The host never edits the queue itself. It tells the server what happened
 * (song ended, skip, remove, move...) and then shows whatever state the server
 * sends back. When the server's "now_playing" changes, the player loads it.
 */
"use strict";

(() => {
  const { api, el, showToast, startSync } = Karaoke;

  const startOverlay = document.getElementById("startOverlay");
  const startButton = document.getElementById("startButton");
  const idleOverlay = document.getElementById("idleOverlay");
  const resumeOverlay = document.getElementById("resumeOverlay");
  const resumeButton = document.getElementById("resumeButton");
  const nowTitle = document.getElementById("nowTitle");
  const nowSinger = document.getElementById("nowSinger");
  const playPauseButton = document.getElementById("playPauseButton");
  const restartButton = document.getElementById("restartButton");
  const skipButton = document.getElementById("skipButton");
  const fullscreenButton = document.getElementById("fullscreenButton");
  const queueList = document.getElementById("hostQueue");
  const queueEmpty = document.getElementById("queueEmpty");
  const queueCount = document.getElementById("queueCount");
  const clearQueueButton = document.getElementById("clearQueueButton");
  const confirmClearButton = document.getElementById("confirmClearButton");
  const stopCurrentCheck = document.getElementById("stopCurrentCheck");
  const clearModal = new bootstrap.Modal(document.getElementById("clearModal"));

  let latestState = null;
  let player = null;
  let playerReady = false;
  let started = false; // true after the host clicks START KARAOKE
  let loadedSongId = null; // queue item ID currently loaded in the player
  let endedReportedFor = null; // avoid reporting the same song twice
  let errorHandledFor = null;
  let autoplayCheckTimer = null;

  // ----- YouTube IFrame Player API -----

  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player("player", {
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 0,
        controls: 1,
        rel: 0,
        playsinline: 1,
        iv_load_policy: 3,
        origin: location.origin,
      },
      events: {
        onReady: () => {
          playerReady = true;
          startButton.disabled = false;
          startButton.textContent = "▶ START KARAOKE";
          syncPlayer();
        },
        onStateChange: onPlayerStateChange,
        onError: onPlayerError,
      },
    });
  };

  const apiScript = document.createElement("script");
  apiScript.src = "https://www.youtube.com/iframe_api";
  apiScript.onerror = () => {
    startButton.disabled = true;
    startButton.textContent = "YouTube unavailable";
    showToast("Couldn't load the YouTube player. Check this computer's internet connection, then reload the page.", "danger");
  };
  document.head.append(apiScript);

  function onPlayerStateChange(event) {
    if (event.data === YT.PlayerState.PLAYING) {
      resumeOverlay.classList.add("d-none");
    } else if (event.data === YT.PlayerState.ENDED) {
      reportEnded(loadedSongId);
    }
  }

  function onPlayerError(event) {
    const songId = loadedSongId;
    if (!songId || errorHandledFor === songId) return;
    errorHandledFor = songId;
    console.warn("YouTube player error", event.data);
    showToast("This video can't be played here (the uploader may block embedding). Skipping in 3 seconds…", "warning");
    setTimeout(() => {
      if (loadedSongId === songId) skipSong(songId);
    }, 3000);
  }

  /** Tell the server the video finished. The server checks it is still the current song. */
  async function reportEnded(songId) {
    if (!songId || endedReportedFor === songId) return;
    endedReportedFor = songId;
    try {
      const data = await api("POST", "/api/player/ended", { song_id: songId });
      sync.accept(data.state);
    } catch (err) {
      showToast("Couldn't reach the server to start the next song. Retrying…", "danger");
      setTimeout(() => {
        if (loadedSongId === songId) {
          endedReportedFor = null;
          reportEnded(songId);
        }
      }, 3000);
    }
  }

  /** Make the player match the server's now_playing song. */
  function syncPlayer() {
    const song = latestState && latestState.now_playing;
    idleOverlay.classList.toggle("d-none", !started || Boolean(song));
    if (!started || !playerReady) return;

    if (!song) {
      if (loadedSongId) {
        player.stopVideo();
        loadedSongId = null;
      }
      resumeOverlay.classList.add("d-none");
      return;
    }

    if (song.id !== loadedSongId) {
      loadedSongId = song.id;
      endedReportedFor = null;
      errorHandledFor = null;
      player.loadVideoById(song.video_id);
      checkAutoplay(song.id);
    }
  }

  /** If the browser blocked playback, show a big Resume button instead of a frozen screen. */
  function checkAutoplay(songId) {
    clearTimeout(autoplayCheckTimer);
    autoplayCheckTimer = setTimeout(() => {
      if (loadedSongId !== songId || !player) return;
      const playerState = player.getPlayerState();
      if (playerState === YT.PlayerState.UNSTARTED || playerState === YT.PlayerState.CUED) {
        resumeOverlay.classList.remove("d-none");
      }
    }, 4000);
  }

  function startKaraoke() {
    started = true;
    startOverlay.classList.add("d-none");
    syncPlayer();
  }

  startButton.disabled = true;
  startButton.textContent = "Loading player…";
  startButton.addEventListener("click", startKaraoke);

  resumeButton.addEventListener("click", () => {
    resumeOverlay.classList.add("d-none");
    if (player && playerReady) player.playVideo();
  });

  // ----- Host controls -----

  function requireSong() {
    if (!latestState || !latestState.now_playing) {
      showToast("Nothing is playing right now.", "info");
      return false;
    }
    return true;
  }

  playPauseButton.addEventListener("click", () => {
    if (!started) {
      if (playerReady) startKaraoke();
      return;
    }
    if (!requireSong() || !playerReady) return;
    const playerState = player.getPlayerState();
    if (playerState === YT.PlayerState.PLAYING || playerState === YT.PlayerState.BUFFERING) {
      player.pauseVideo();
    } else {
      resumeOverlay.classList.add("d-none");
      player.playVideo();
    }
  });

  restartButton.addEventListener("click", () => {
    if (!started || !requireSong() || !playerReady) return;
    player.seekTo(0, true);
    player.playVideo();
  });

  async function skipSong(songId) {
    skipButton.disabled = true;
    try {
      const data = await api("POST", "/api/player/skip", { song_id: songId });
      sync.accept(data.state);
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      skipButton.disabled = false;
    }
  }

  skipButton.addEventListener("click", () => {
    if (requireSong()) skipSong(latestState.now_playing.id);
  });

  // Fullscreen (with Safari's prefixed API as a fallback).
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement;
  }

  function fullscreenFailed() {
    showToast("The browser blocked fullscreen. Try pressing F11 instead.", "warning");
  }

  fullscreenButton.addEventListener("click", () => {
    const root = document.documentElement;
    try {
      let result;
      if (fullscreenElement()) {
        result = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      } else {
        const request = root.requestFullscreen || root.webkitRequestFullscreen;
        if (!request) {
          fullscreenFailed();
          return;
        }
        result = request.call(root);
      }
      if (result && typeof result.catch === "function") result.catch(fullscreenFailed);
    } catch (err) {
      fullscreenFailed();
    }
  });

  function onFullscreenChange() {
    document.getElementById("fullscreenLabel").textContent = fullscreenElement() ? "Exit Fullscreen" : "Fullscreen";
  }
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  // Queue actions: move up / move down / remove.
  queueList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const { action, songId } = button.dataset;
    const row = button.closest("li");
    row.querySelectorAll("button").forEach((b) => { b.disabled = true; });

    const requests = {
      up: () => api("POST", `/api/queue/${songId}/move-up`),
      down: () => api("POST", `/api/queue/${songId}/move-down`),
      remove: () => api("DELETE", `/api/queue/${songId}`),
    };
    try {
      const data = await requests[action]();
      sync.accept(data.state);
    } catch (err) {
      showToast(err.message, "danger");
      sync.refresh();
    }
  });

  clearQueueButton.addEventListener("click", () => {
    stopCurrentCheck.checked = false;
    clearModal.show();
  });

  confirmClearButton.addEventListener("click", async () => {
    confirmClearButton.disabled = true;
    try {
      const data = await api("POST", "/api/queue/clear", { stop_current: stopCurrentCheck.checked });
      sync.accept(data.state);
      clearModal.hide();
      showToast("Queue cleared.", "info");
    } catch (err) {
      showToast(err.message, "danger");
    } finally {
      confirmClearButton.disabled = false;
    }
  });

  // ----- Rendering -----

  function renderNowPlaying() {
    const song = latestState.now_playing;
    nowTitle.textContent = song ? song.title : "Waiting for song requests...";
    nowSinger.replaceChildren();
    if (song) nowSinger.append("Singer: ", el("strong", null, song.requested_by));
  }

  function actionButton(action, label, title, songId, disabled, extraClass) {
    const button = el("button", `btn btn-queue ${extraClass || ""}`, label);
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.dataset.action = action;
    button.dataset.songId = songId;
    button.disabled = disabled;
    return button;
  }

  function renderQueue() {
    const queue = latestState.queue;
    queueCount.textContent = queue.length;
    queueEmpty.classList.toggle("d-none", queue.length > 0);
    clearQueueButton.disabled = queue.length === 0 && !latestState.now_playing;

    const items = queue.map((song, index) => {
      const li = el("li", "queue-item");
      li.append(el("span", "queue-pos", String(index + 1)));
      const info = el("div", "queue-info");
      info.append(el("div", "queue-title", song.title));
      info.append(el("div", "queue-requester", song.requested_by));
      const actions = el("div", "queue-actions");
      actions.append(
        actionButton("up", "↑", "Move up", song.id, index === 0),
        actionButton("down", "↓", "Move down", song.id, index === queue.length - 1),
        actionButton("remove", "✕", "Remove", song.id, false, "btn-remove"),
      );
      li.append(info, actions);
      return li;
    });
    queueList.replaceChildren(...items);
  }

  const sync = startSync((state) => {
    latestState = state;
    renderNowPlaying();
    renderQueue();
    syncPlayer();
  });
})();
