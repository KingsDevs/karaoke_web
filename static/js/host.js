/* Host page: YouTube player, queue management, and playback controls.
 *
 * The host never edits the queue itself. It tells the server what happened
 * (song ended, skip, remove, move...) and then shows whatever state the server
 * sends back. When the server's "now_playing" changes, the player loads it.
 */
"use strict";

(() => {
  const { api, el, showToast, startSync, waitForIceGathering } = Karaoke;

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
    ensureAudio(); // this click also unlocks audio for the singer's phone mic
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

  // ----- Singer's phone mic (WebRTC) -----
  //
  // The singer's phone sends its mic audio straight to this page. The server
  // forwards the phone's connection "offer" to us over the WebSocket, we reply
  // with an "answer", and the audio is played through this computer's speakers.

  const micToggle = document.getElementById("micToggle");
  const micStatus = document.getElementById("micStatus");
  const micControls = document.getElementById("micControls");
  const micVolume = document.getElementById("micVolume");
  const micVolumeLabel = document.getElementById("micVolumeLabel");
  const micMuteButton = document.getElementById("micMuteButton");
  const micHint = document.getElementById("micHint");
  // Phones only allow the mic on https:// pages, so the feature needs HTTPS.
  const micAvailable = location.protocol === "https:" && Boolean(window.RTCPeerConnection);

  let audioCtx = null;
  let micGain = null;
  let micMuted = false;
  let micSession = null; // { songId, singer, pc, audio, source }

  micHint.textContent = micAvailable
    ? "Keep the singer's phone away from the speakers to avoid feedback."
    : "Phone mics need HTTPS. Restart the server with: python main.py --https";
  micToggle.disabled = !micAvailable;

  /** Create the audio output. Must run during a click so the browser allows sound. */
  function ensureAudio() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && AudioCtx) {
      audioCtx = new AudioCtx({ latencyHint: "interactive" });
      micGain = audioCtx.createGain();
      micGain.connect(audioCtx.destination);
      applyMicVolume();
    }
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  }

  function applyMicVolume() {
    micVolumeLabel.textContent = `${micVolume.value}%`;
    micMuteButton.textContent = micMuted ? "Unmute" : "Mute";
    micMuteButton.classList.toggle("active", micMuted);
    if (micGain) micGain.gain.value = micMuted ? 0 : Number(micVolume.value) / 100;
  }

  micVolume.addEventListener("input", applyMicVolume);
  micMuteButton.addEventListener("click", () => {
    micMuted = !micMuted;
    applyMicVolume();
  });

  micToggle.addEventListener("change", async () => {
    const enabled = micToggle.checked;
    if (enabled) ensureAudio();
    micToggle.disabled = true;
    try {
      const data = await api("POST", "/api/mic/enabled", { enabled });
      sync.accept(data.state);
    } catch (err) {
      micToggle.checked = !enabled;
      showToast(err.message, "danger");
    } finally {
      micToggle.disabled = !micAvailable;
    }
  });

  function renderMicStatus() {
    let text = "Off";
    let stateName = "off";
    if (micSession) {
      const live = micSession.pc.connectionState === "connected";
      text = live ? `🎤 ${micSession.singer} is live` : `Connecting ${micSession.singer}…`;
      stateName = live ? "live" : "waiting";
    } else if (latestState && latestState.mic_enabled) {
      text = "Waiting for singer";
      stateName = "waiting";
    }
    micStatus.textContent = text;
    micStatus.dataset.state = stateName;
    micControls.classList.toggle("d-none", !micSession);
  }

  function closeMic() {
    const session = micSession;
    if (!session) return;
    micSession = null;
    session.pc.close();
    if (session.source) session.source.disconnect();
    if (session.audio) session.audio.srcObject = null;
    renderMicStatus();
  }

  async function handleMicOffer(message) {
    const reply = (body) => api("POST", "/api/mic/answer", { session_id: message.session_id, ...body }).catch(() => {});
    const song = latestState && latestState.now_playing;
    if (!audioCtx) {
      reply({ error: "The host screen hasn't pressed START KARAOKE yet." });
      return;
    }
    if (!song || song.id !== message.song_id) {
      reply({ error: "Your song isn't playing right now." });
      return;
    }

    closeMic(); // one mic at a time; a new request (e.g. after a reconnect) replaces the old one
    const pc = new RTCPeerConnection({ iceServers: [] });
    const session = { songId: message.song_id, singer: message.singer, pc, audio: null, source: null };
    micSession = session;

    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      // Chrome only feeds WebRTC audio into Web Audio while a media element is
      // also attached to the stream, so attach a muted one.
      session.audio = new Audio();
      session.audio.muted = true;
      session.audio.srcObject = stream;
      session.audio.play().catch(() => {});
      session.source = audioCtx.createMediaStreamSource(stream);
      session.source.connect(micGain);
      // Ask the browser to buffer as little as possible (lower delay).
      if ("jitterBufferTarget" in event.receiver) event.receiver.jitterBufferTarget = 0;
      else if ("playoutDelayHint" in event.receiver) event.receiver.playoutDelayHint = 0;
    };
    pc.onconnectionstatechange = () => {
      if (micSession !== session) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        closeMic();
        showToast(`${session.singer}'s mic disconnected.`, "warning");
      } else {
        renderMicStatus();
      }
    };

    try {
      await pc.setRemoteDescription({ type: "offer", sdp: message.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await waitForIceGathering(pc);
      await api("POST", "/api/mic/answer", { session_id: message.session_id, sdp: pc.localDescription.sdp });
      renderMicStatus();
    } catch (err) {
      console.warn("Mic connection failed", err);
      if (micSession === session) closeMic();
      reply({ error: "The host screen couldn't connect your mic." });
    }
  }

  function onServerMessage(message) {
    if (message.type === "mic_offer") {
      handleMicOffer(message);
    } else if (message.type === "mic_stop" && micSession && micSession.songId === message.song_id) {
      showToast(`${micSession.singer} turned their mic off.`, "info");
      closeMic();
    }
  }

  function syncMic() {
    const song = latestState.now_playing;
    micToggle.checked = latestState.mic_enabled;
    // The mic belongs to one song: close it when that song ends or mics are switched off.
    if (micSession && (!latestState.mic_enabled || !song || song.id !== micSession.songId)) closeMic();
    renderMicStatus();
  }

  const sync = startSync((state) => {
    latestState = state;
    renderNowPlaying();
    renderQueue();
    syncPlayer();
    syncMic();
  }, { role: "host", onMessage: onServerMessage });
})();
