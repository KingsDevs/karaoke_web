/* Host page: YouTube player, queue management, and playback controls.
 *
 * The host never edits the queue itself. It tells the server what happened
 * (song ended, skip, remove, move...) and then shows whatever state the server
 * sends back. When the server's "now_playing" changes, the player loads it.
 */
"use strict";

(() => {
  const { api, el, secondsUntil, showToast, startSync, waitForIceGathering } = Karaoke;

  const startOverlay = document.getElementById("startOverlay");
  const startButton = document.getElementById("startButton");
  const idleOverlay = document.getElementById("idleOverlay");
  const resumeOverlay = document.getElementById("resumeOverlay");
  const resumeButton = document.getElementById("resumeButton");
  const countdownOverlay = document.getElementById("countdownOverlay");
  const countdownSinger = document.getElementById("countdownSinger");
  const countdownTitle = document.getElementById("countdownTitle");
  const countdownNumber = document.getElementById("countdownNumber");
  const startNowButton = document.getElementById("startNowButton");
  const nextUpBanner = document.getElementById("nextUpBanner");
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
  // /host?autostart=1: start without the click. For kiosk browsers launched with
  // --autoplay-policy=no-user-gesture-required (KingsOS); other browsers still need the click.
  const autostart = new URLSearchParams(location.search).get("autostart") === "1";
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
          applyMusicVolume();
          syncPlayer();
          if (autostart && !started) startKaraoke();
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
    // Removed/private (100) or embedding blocked (101/150): hide it from everyone's searches.
    const song = latestState && latestState.now_playing;
    if ([100, 101, 150].includes(event.data) && song && song.id === songId) {
      api("POST", `/api/videos/${song.video_id}/unplayable`, { code: event.data }).catch(() => {});
    }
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
  /** True while the current song is in its "get ready" break (its video hasn't started yet). */
  function inBreak(song) {
    return Boolean(song && song.id !== loadedSongId && secondsUntil(song.starts_at || 0) > 0);
  }

  function syncPlayer() {
    const song = latestState && latestState.now_playing;
    idleOverlay.classList.toggle("d-none", !started || Boolean(song));
    countdownOverlay.classList.toggle("d-none", !started || !inBreak(song));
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
      if (inBreak(song)) {
        // Stop anything still playing (e.g. a skipped song) and count down. The
        // ticker below calls syncPlayer() again when the break is over.
        if (loadedSongId) {
          player.stopVideo();
          loadedSongId = null;
        }
        resumeOverlay.classList.add("d-none");
        renderCountdown(song);
        return;
      }
      loadedSongId = song.id;
      endedReportedFor = null;
      errorHandledFor = null;
      player.loadVideoById(song.video_id);
      applyMusicVolume();
      checkAutoplay(song.id);
    }
  }

  // ----- Break between songs + "Next up" banner -----

  function renderCountdown(song) {
    countdownSinger.textContent = `🎤 ${song.requested_by}`;
    countdownTitle.textContent = song.title;
    countdownNumber.textContent = String(Math.max(1, Math.ceil(secondsUntil(song.starts_at))));
  }

  /** During the last 30 seconds of a song, remind the next singer to get ready. */
  function updateNextUpBanner() {
    const song = latestState && latestState.now_playing;
    const next = latestState && latestState.queue[0];
    let show = false;
    if (next && song && playerReady && loadedSongId === song.id) {
      try {
        const duration = player.getDuration();
        show = duration > 0 && duration - player.getCurrentTime() <= 30;
      } catch (err) {
        show = false;
      }
    }
    nextUpBanner.classList.toggle("d-none", !show);
    const text = show ? `Next up: ${next.requested_by} — get ready! (${next.title})` : "";
    if (nextUpBanner.textContent !== text) nextUpBanner.textContent = text;
  }

  setInterval(() => {
    const song = latestState && latestState.now_playing;
    if (started && song && song.id !== loadedSongId) {
      if (inBreak(song)) renderCountdown(song);
      else syncPlayer(); // break is over: start the video
    }
    updateNextUpBanner();
  }, 250);

  async function startNow() {
    const song = latestState && latestState.now_playing;
    if (!song) return;
    try {
      const data = await api("POST", "/api/player/start-now", { song_id: song.id });
      sync.accept(data.state);
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  startNowButton.addEventListener("click", startNow);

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
    if (wiredSettings.enabled && wiredAvailable) startWired(); // it was on last time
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
    if (inBreak(latestState.now_playing)) {
      startNow(); // Play during the break = start the song now
      return;
    }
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
  let mixer = null; // Web Audio nodes for the mic: see buildMicChain()
  let micMuted = false;
  let micSession = null; // { songId, singer, pc, audio, source }

  // Only needed when phone mics can't work; the feedback tips live in the effects panel.
  micHint.textContent = micAvailable ? "" : "Phone mics need HTTPS. Restart the server with: python main.py --https";
  micHint.classList.toggle("d-none", micAvailable);
  micToggle.disabled = !micAvailable;
  // Wired mics only need a secure page: localhost counts, even without --https.
  const wiredAvailable = window.isSecureContext && Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  document.getElementById("micEffectsButton").disabled = !micAvailable && !wiredAvailable;

  /** Create the audio output. Must run during a click so the browser allows sound. */
  function ensureAudio() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && AudioCtx) {
      audioCtx = new AudioCtx({ latencyHint: "interactive" });
      mixer = buildMicChain(audioCtx);
      applyEffects();
      applyMicVolume();
      applyWiredVolume();
    }
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  }

  /**
   * phone mic -> phoneInput -> phoneGain (vol/mute) ─┐
   * wired mic ---------------> wiredGain (vol/mute) ─┴─> input -> bass -> treble -> compressor ─┬─> (dry voice) ────────┬─> output -> speakers
   *                                                                                            ├─> echo send -> delay ┤   (delay feeds back into itself)
   *                                                                                            └─> reverb send -> reverb
   * The delay test listens to phoneInput only, so a wired mic can't confuse it.
   */
  function buildMicChain(ctx) {
    const nodes = {
      phoneInput: ctx.createGain(),
      phoneGain: ctx.createGain(),
      wiredGain: ctx.createGain(),
      input: ctx.createGain(),
      bass: ctx.createBiquadFilter(),
      treble: ctx.createBiquadFilter(),
      compressor: ctx.createDynamicsCompressor(),
      echoSend: ctx.createGain(),
      echoDelay: ctx.createDelay(1),
      echoFeedback: ctx.createGain(),
      reverbSend: ctx.createGain(),
      reverb: ctx.createConvolver(),
      output: ctx.createGain(),
    };
    nodes.bass.type = "lowshelf";
    nodes.bass.frequency.value = 200;
    nodes.treble.type = "highshelf";
    nodes.treble.frequency.value = 3000;
    nodes.reverb.buffer = makeReverbImpulse(ctx, 2.5);

    nodes.phoneInput.connect(nodes.phoneGain).connect(nodes.input);
    nodes.wiredGain.connect(nodes.input);
    nodes.input.connect(nodes.bass).connect(nodes.treble).connect(nodes.compressor);
    nodes.compressor.connect(nodes.output);
    nodes.compressor.connect(nodes.echoSend).connect(nodes.echoDelay).connect(nodes.output);
    nodes.echoDelay.connect(nodes.echoFeedback).connect(nodes.echoDelay);
    nodes.compressor.connect(nodes.reverbSend).connect(nodes.reverb).connect(nodes.output);
    nodes.output.connect(ctx.destination);
    return nodes;
  }

  /** A simple "hall" reverb: fading random noise, played through a convolver. */
  function makeReverbImpulse(ctx, seconds) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
    }
    return impulse;
  }

  function applyMicVolume() {
    micVolumeLabel.textContent = `${micVolume.value}%`;
    micMuteButton.textContent = micMuted ? "Unmute" : "Mute";
    micMuteButton.classList.toggle("active", micMuted);
    if (mixer) mixer.phoneGain.gain.value = micMuted ? 0 : Number(micVolume.value) / 100;
  }

  // ----- Mic effects (echo, reverb, EQ, compressor) -----

  const EFFECTS_KEY = "karaoke_mic_effects";
  const EFFECT_PRESETS = {
    natural: { echo: 0, echoTime: 250, reverb: 0, bass: 0, treble: 0, compressor: true },
    karaoke: { echo: 30, echoTime: 220, reverb: 20, bass: 0, treble: 2, compressor: true },
    hall: { echo: 10, echoTime: 300, reverb: 50, bass: 1, treble: 1, compressor: true },
    stadium: { echo: 40, echoTime: 420, reverb: 60, bass: 3, treble: 0, compressor: true },
  };
  const EFFECT_UNITS = { echo: "%", echoTime: " ms", reverb: "%", bass: " dB", treble: " dB" };
  const effectInputs = document.querySelectorAll("#micEffects [data-effect]");
  const presetButtons = document.querySelectorAll("#effectPresets [data-preset]");
  let effects = loadEffects();

  function loadEffects() {
    try {
      const saved = JSON.parse(localStorage.getItem(EFFECTS_KEY));
      if (saved) return { ...EFFECT_PRESETS.natural, ...saved };
    } catch (err) {
      // Fall through to the default.
    }
    return { ...EFFECT_PRESETS.natural };
  }

  function saveEffects() {
    try {
      localStorage.setItem(EFFECTS_KEY, JSON.stringify(effects));
    } catch (err) {
      // Not fatal: settings just won't be remembered after a reload.
    }
  }

  function currentPresetName() {
    return Object.keys(EFFECT_PRESETS).find((name) =>
      Object.keys(EFFECT_PRESETS[name]).every((key) => EFFECT_PRESETS[name][key] === effects[key])) || null;
  }

  function applyEffects() {
    if (!mixer) return;
    const now = audioCtx.currentTime;
    const glide = (param, value) => param.setTargetAtTime(value, now, 0.03); // smooth, no clicks
    const echo = effects.echo / 100;
    glide(mixer.bass.gain, effects.bass);
    glide(mixer.treble.gain, effects.treble);
    glide(mixer.echoSend.gain, echo * 0.7);
    glide(mixer.echoFeedback.gain, 0.2 + echo * 0.35); // stronger echo = more repeats (always < 1, so it fades out)
    glide(mixer.echoDelay.delayTime, effects.echoTime / 1000);
    glide(mixer.reverbSend.gain, (effects.reverb / 100) * 0.9);
    // A ratio of 1 means "no compression", so the switch never has to rewire the chain.
    mixer.compressor.threshold.value = effects.compressor ? -24 : 0;
    mixer.compressor.ratio.value = effects.compressor ? 4 : 1;
  }

  function renderEffects() {
    effectInputs.forEach((input) => {
      const key = input.dataset.effect;
      if (input.type === "checkbox") input.checked = effects[key];
      else input.value = effects[key];
    });
    document.querySelectorAll("#micEffects output[data-for]").forEach((output) => {
      const key = output.dataset.for;
      const value = effects[key];
      output.textContent = `${(key === "bass" || key === "treble") && value > 0 ? "+" : ""}${value}${EFFECT_UNITS[key]}`;
    });
    const preset = currentPresetName();
    presetButtons.forEach((button) => button.classList.toggle("active", button.dataset.preset === preset));
    document.getElementById("micEffectsSummary").textContent =
      preset ? preset.charAt(0).toUpperCase() + preset.slice(1) : "Custom";
  }

  function updateEffects(changes) {
    effects = { ...effects, ...changes };
    saveEffects();
    applyEffects();
    renderEffects();
  }

  effectInputs.forEach((input) => {
    input.addEventListener("input", () => {
      const key = input.dataset.effect;
      updateEffects({ [key]: input.type === "checkbox" ? input.checked : Number(input.value) });
    });
  });
  presetButtons.forEach((button) => {
    button.addEventListener("click", () => updateEffects(EFFECT_PRESETS[button.dataset.preset]));
  });
  renderEffects();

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
    micDelay.classList.toggle("d-none", !micSession);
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
    const session = {
      songId: message.song_id,
      singer: message.singer,
      pc,
      audio: null,
      source: null,
      captureLatencyMs: message.capture_latency_ms, // reported by the phone, may be null
      lastJitter: null, // previous jitter-buffer stats, to measure recent buffering
    };
    micSession = session;
    resetDelayDisplay();

    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      // Chrome only feeds WebRTC audio into Web Audio while a media element is
      // also attached to the stream, so attach a muted one.
      session.audio = new Audio();
      session.audio.muted = true;
      session.audio.srcObject = stream;
      session.audio.play().catch(() => {});
      session.source = audioCtx.createMediaStreamSource(stream);
      session.source.connect(mixer.phoneInput);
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

  // ----- Mic delay: live estimate + "Measure" beep test -----

  const micDelay = document.getElementById("micDelay");
  const micDelayEstimate = document.getElementById("micDelayEstimate");
  const micDelayResult = document.getElementById("micDelayResult");
  const micMeasureButton = document.getElementById("micMeasureButton");
  const OPUS_FRAME_MS = 20; // the phone sends audio in 20 ms packets
  const BEEP_HZ = 2000;
  const BEEP_COUNT = 3;
  let detector = null; // AudioWorkletNode that timestamps incoming mic audio
  let measuring = false;

  function resetDelayDisplay() {
    micDelayEstimate.textContent = "…";
    micDelayEstimate.title = "";
    micDelayResult.textContent = "";
    micDelayResult.title = "";
    micDelayResult.dataset.quality = "";
  }

  function delayQuality(ms) {
    return ms < 80 ? "good" : ms < 150 ? "ok" : "bad";
  }

  /**
   * Live estimate from the browser's WebRTC statistics:
   * phone mic (if reported) + packet size + network (half the round trip)
   * + jitter buffer + this computer's audio output.
   * It can't see Bluetooth or TV delay; the Measure test can.
   */
  async function updateDelayEstimate() {
    const session = micSession;
    if (!session || session.pc.connectionState !== "connected" || !audioCtx) return;
    const stats = await session.pc.getStats();
    let pair = null;
    let inbound = null;
    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) pair = stats.get(report.selectedCandidatePairId);
      if (report.type === "inbound-rtp" && report.kind === "audio") inbound = report;
    });
    if (!pair) stats.forEach((report) => {
      if (report.type === "candidate-pair" && report.nominated && report.state === "succeeded") pair = report;
    });
    if (micSession !== session) return;

    const parts = [];
    if (session.captureLatencyMs != null) parts.push(["phone mic", session.captureLatencyMs]);
    parts.push(["packets", OPUS_FRAME_MS]);
    if (pair && pair.currentRoundTripTime != null) parts.push(["network", (pair.currentRoundTripTime * 1000) / 2]);
    if (inbound && inbound.jitterBufferEmittedCount) {
      // Use only the change since the last check, so the number reflects the last second.
      const last = session.lastJitter;
      const emitted = inbound.jitterBufferEmittedCount - (last ? last.count : 0);
      if (emitted > 0) parts.push(["buffer", (1000 * (inbound.jitterBufferDelay - (last ? last.delay : 0))) / emitted]);
      session.lastJitter = { delay: inbound.jitterBufferDelay, count: inbound.jitterBufferEmittedCount };
    }
    parts.push(["output", 1000 * ((audioCtx.baseLatency || 0) + (audioCtx.outputLatency || 0))]);

    const total = parts.reduce((sum, [, ms]) => sum + ms, 0);
    micDelayEstimate.textContent = `≈ ${Math.round(total)} ms`;
    micDelayEstimate.dataset.quality = delayQuality(total);
    // The breakdown is a hover tooltip to keep the sidebar short.
    micDelayEstimate.title = `Estimated: ${parts.map(([name, ms]) => `${name} ${Math.round(ms)} ms`).join(" + ")}`;
  }

  setInterval(updateDelayEstimate, 1000);

  async function ensureDetector() {
    if (detector) return detector;
    await audioCtx.audioWorklet.addModule("/static/js/delay-detector.js");
    // Listen only around the beep's pitch so voices and room noise matter less.
    const band = audioCtx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = BEEP_HZ;
    band.Q.value = 8;
    detector = new AudioWorkletNode(audioCtx, "delay-detector");
    const silent = audioCtx.createGain(); // keeps the detector running without making sound
    silent.gain.value = 0;
    mixer.phoneInput.connect(band).connect(detector).connect(silent).connect(audioCtx.destination);
    return detector;
  }

  /**
   * Play one beep through the speakers and time when it comes back through the
   * singer's phone mic. Both times come from this page's audio clock, so no
   * clock sync with the phone is needed, and the result includes everything the
   * singer experiences: speakers (incl. Bluetooth/TV), air, phone, Wi-Fi, buffering.
   */
  function beepAndListen() {
    return new Promise((resolve) => {
      const blocks = [];
      detector.port.onmessage = (event) => blocks.push(event.data);
      detector.port.postMessage({ listening: true });

      const beepAt = audioCtx.currentTime + 0.3; // 0.3 s of quiet first, to learn the background level
      const oscillator = audioCtx.createOscillator();
      oscillator.frequency.value = BEEP_HZ;
      const envelope = audioCtx.createGain();
      envelope.gain.setValueAtTime(0, beepAt);
      envelope.gain.linearRampToValueAtTime(0.6, beepAt + 0.003);
      envelope.gain.setValueAtTime(0.6, beepAt + 0.08);
      envelope.gain.linearRampToValueAtTime(0, beepAt + 0.09);
      oscillator.connect(envelope).connect(audioCtx.destination);
      oscillator.start(beepAt);
      oscillator.stop(beepAt + 0.1);

      setTimeout(() => {
        detector.port.postMessage({ listening: false });
        const background = blocks.filter((b) => b.time < beepAt && b.time > beepAt - 0.25).map((b) => b.rms);
        const noise = background.length ? background.reduce((a, b) => a + b, 0) / background.length : 0;
        const threshold = Math.max(noise * 6, 0.003);
        const hit = blocks.find((b) => b.time >= beepAt + 0.005 && b.rms > threshold);
        resolve(hit ? Math.round((hit.time - beepAt) * 1000) : null);
      }, 1500); // listen for up to ~1.2 s after the beep
    });
  }

  async function measureDelay() {
    if (measuring || !micSession || !mixer) return;
    measuring = true;
    micMeasureButton.disabled = true;
    micMeasureButton.textContent = "Measuring…";
    micDelayResult.dataset.quality = "";
    micDelayResult.textContent = "Listening for beeps… keep the room quiet.";

    // Pause the song and mute all mics in the speakers so only the beeps are heard.
    const videoWasPlaying = Boolean(player && playerReady && player.getPlayerState() === YT.PlayerState.PLAYING);
    if (videoWasPlaying) player.pauseVideo();
    mixer.output.gain.value = 0;

    const results = [];
    try {
      await ensureDetector();
      for (let i = 0; i < BEEP_COUNT && micSession; i++) {
        const ms = await beepAndListen();
        if (ms !== null) results.push(ms);
      }
    } catch (err) {
      console.warn("Delay measurement failed", err);
    } finally {
      mixer.output.gain.value = 1;
      if (videoWasPlaying && player) player.playVideo();
      measuring = false;
      micMeasureButton.disabled = false;
      micMeasureButton.textContent = "⏱ Measure";
    }

    if (!results.length) {
      micDelayResult.textContent = "Couldn't hear the beeps. Hold the phone near the speakers, turn the volume up, and try again.";
      micDelayResult.dataset.quality = "bad";
      return;
    }
    const sorted = [...results].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    micDelayResult.textContent = `Measured: ${median} ms`;
    micDelayResult.title = `Beeps: ${results.join(" · ")} ms`;
    micDelayResult.dataset.quality = delayQuality(median);
  }

  micMeasureButton.addEventListener("click", measureDelay);

  // ----- Wired mic (plugged into this computer) -----
  //
  // Captured right here with getUserMedia and mixed into the same effects as
  // the phone mic, so both can be used at once (e.g. duets). No Wi-Fi involved,
  // so the delay is much lower than a phone mic.

  const WIRED_KEY = "karaoke_wired_mic";
  const wiredToggle = document.getElementById("wiredToggle");
  const wiredStatus = document.getElementById("wiredStatus");
  const wiredControls = document.getElementById("wiredControls");
  const wiredVolume = document.getElementById("wiredVolume");
  const wiredVolumeLabel = document.getElementById("wiredVolumeLabel");
  const wiredMuteButton = document.getElementById("wiredMuteButton");
  const wiredLevel = document.getElementById("wiredLevel");
  const wiredHint = document.getElementById("wiredHint");
  const wiredDevice = document.getElementById("wiredDevice");
  const wiredSwitches = document.querySelectorAll("#micEffects [data-wired]");
  let wiredSettings = loadWiredSettings();
  let wired = null; // { stream, source, analyser, frame }
  let wiredStarting = false;
  let wiredMuted = false;

  function loadWiredSettings() {
    const settings = { enabled: false, deviceId: "", volume: 100,
      echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    try {
      const saved = JSON.parse(localStorage.getItem(WIRED_KEY)) || {};
      for (const key of Object.keys(settings)) {
        if (typeof saved[key] === typeof settings[key]) settings[key] = saved[key];
      }
    } catch (err) {
      // Use the defaults.
    }
    return settings;
  }

  function saveWiredSettings(changes) {
    wiredSettings = { ...wiredSettings, ...changes };
    try {
      localStorage.setItem(WIRED_KEY, JSON.stringify(wiredSettings));
    } catch (err) {
      // Not fatal: settings just won't be remembered.
    }
  }

  function applyWiredVolume() {
    wiredVolumeLabel.textContent = `${wiredVolume.value}%`;
    wiredMuteButton.textContent = wiredMuted ? "Unmute" : "Mute";
    wiredMuteButton.classList.toggle("active", wiredMuted);
    if (mixer) mixer.wiredGain.gain.value = wiredMuted ? 0 : Number(wiredVolume.value) / 100;
  }

  function renderWired() {
    wiredToggle.checked = Boolean(wired) || wiredStarting;
    wiredControls.classList.toggle("d-none", !wired);
    let text = "Off";
    let stateName = "off";
    if (wiredStarting) {
      text = "Starting…";
      stateName = "waiting";
    } else if (wired) {
      // Rough delay: the mic's own buffering + this computer's audio output.
      const inputLatency = wired.stream.getAudioTracks()[0].getSettings().latency || 0;
      const ms = Math.round(1000 * (inputLatency + (audioCtx.baseLatency || 0) + (audioCtx.outputLatency || 0)));
      text = ms ? `On · ≈ ${ms} ms` : "On";
      stateName = "live";
    }
    wiredStatus.textContent = text;
    wiredStatus.dataset.state = stateName;
    wiredSwitches.forEach((input) => { input.checked = wiredSettings[input.dataset.wired]; });
  }

  async function startWired() {
    if (wiredStarting) return;
    ensureAudio();
    if (!mixer) return;
    stopWired();
    wiredStarting = true;
    renderWired();
    const audio = {
      echoCancellation: wiredSettings.echoCancellation,
      noiseSuppression: wiredSettings.noiseSuppression,
      autoGainControl: wiredSettings.autoGainControl,
      latency: 0, // ask for the smallest buffer the device allows
    };
    if (wiredSettings.deviceId) audio.deviceId = { exact: wiredSettings.deviceId };

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (err) {
      wiredStarting = false;
      if (err.name === "OverconstrainedError" && wiredSettings.deviceId) {
        // The saved mic isn't plugged in: fall back to the system default.
        saveWiredSettings({ deviceId: "" });
        showToast("The selected microphone wasn't found, so the default one is used.", "warning");
        return startWired();
      }
      saveWiredSettings({ enabled: false });
      renderWired();
      showToast(err.name === "NotAllowedError"
        ? "Microphone access was blocked. Allow it in the browser's site settings (🔒 in the address bar)."
        : "Couldn't open the microphone. Is it plugged in?", "danger");
      return;
    }

    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(mixer.wiredGain);
    source.connect(analyser);
    const session = { stream, source, analyser, frame: null };
    wired = session;
    wiredStarting = false;
    stream.getAudioTracks()[0].addEventListener("ended", () => {
      if (wired !== session) return;
      stopWired();
      saveWiredSettings({ enabled: false });
      renderWired();
      showToast("The wired mic was disconnected.", "warning");
    });

    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value - 128));
      wiredLevel.style.width = `${Math.min(100, (peak / 128) * 150)}%`;
      session.frame = requestAnimationFrame(tick);
    };
    tick();
    renderWired();
    refreshWiredDevices(); // device names become available once access is granted
  }

  function stopWired() {
    const session = wired;
    if (!session) return;
    wired = null;
    cancelAnimationFrame(session.frame);
    session.source.disconnect();
    session.stream.getTracks().forEach((track) => track.stop());
    wiredLevel.style.width = "0";
    renderWired();
  }

  async function refreshWiredDevices() {
    if (!wiredAvailable) return;
    let inputs = [];
    try {
      inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId !== "default");
    } catch (err) {
      return;
    }
    const options = [new Option("System default", "")];
    inputs.forEach((device, index) => options.push(new Option(device.label || `Microphone ${index + 1}`, device.deviceId)));
    wiredDevice.replaceChildren(...options);
    wiredDevice.value = inputs.some((d) => d.deviceId === wiredSettings.deviceId) ? wiredSettings.deviceId : "";
  }

  wiredVolume.value = wiredSettings.volume;
  applyWiredVolume();
  renderWired();

  if (!wiredAvailable) {
    wiredToggle.disabled = true;
    wiredDevice.disabled = true;
    wiredSwitches.forEach((input) => { input.disabled = true; });
    wiredHint.textContent = "To use a wired mic, open the host screen on this computer at localhost (e.g. http://localhost:8000/host).";
    wiredHint.classList.remove("d-none");
  } else {
    refreshWiredDevices();
    navigator.mediaDevices.addEventListener("devicechange", refreshWiredDevices);
  }

  wiredToggle.addEventListener("change", () => {
    saveWiredSettings({ enabled: wiredToggle.checked });
    if (wiredToggle.checked) startWired(); // runs during the click, so audio is allowed
    else stopWired();
  });

  wiredVolume.addEventListener("input", () => {
    saveWiredSettings({ volume: Number(wiredVolume.value) });
    applyWiredVolume();
  });

  wiredMuteButton.addEventListener("click", () => {
    wiredMuted = !wiredMuted;
    applyWiredVolume();
  });

  wiredDevice.addEventListener("change", () => {
    saveWiredSettings({ deviceId: wiredDevice.value });
    if (wired) startWired();
  });

  wiredSwitches.forEach((input) => {
    input.addEventListener("change", () => {
      saveWiredSettings({ [input.dataset.wired]: input.checked });
      if (wired) startWired(); // reopen the mic with the new processing
    });
  });

  // ----- Music volume + break setting -----

  const MUSIC_VOLUME_KEY = "karaoke_music_volume";
  const musicVolume = document.getElementById("musicVolume");
  const musicVolumeLabel = document.getElementById("musicVolumeLabel");
  const gapSelect = document.getElementById("gapSelect");

  try {
    const saved = localStorage.getItem(MUSIC_VOLUME_KEY);
    if (saved !== null && Number.isFinite(Number(saved))) musicVolume.value = saved;
  } catch (err) {
    // Keep the default (100%).
  }

  /** YouTube's own volume (0-100), separate from the singer's mic volume. */
  function applyMusicVolume() {
    musicVolumeLabel.textContent = `${musicVolume.value}%`;
    if (player && playerReady) player.setVolume(Number(musicVolume.value));
  }

  musicVolume.addEventListener("input", () => {
    applyMusicVolume();
    try {
      localStorage.setItem(MUSIC_VOLUME_KEY, musicVolume.value);
    } catch (err) {
      // Not fatal.
    }
  });
  applyMusicVolume();

  gapSelect.addEventListener("change", async () => {
    try {
      const data = await api("POST", "/api/settings/gap", { gap_seconds: Number(gapSelect.value) });
      sync.accept(data.state);
    } catch (err) {
      showToast(err.message, "danger");
    }
  });

  function renderGapSetting() {
    const value = String(latestState.gap_seconds ?? 0);
    if (![...gapSelect.options].some((option) => option.value === value)) {
      gapSelect.append(new Option(`${value} s`, value));
    }
    gapSelect.value = value;
  }

  // ----- Reactions from guests' phones -----

  const REACTION_SOUNDS_KEY = "karaoke_reaction_sounds";
  const reactionLayer = document.getElementById("reactionLayer");
  const reactionTally = document.getElementById("reactionTally");
  const reactionSoundToggle = document.getElementById("reactionSoundToggle");
  let tally = { songId: null, counts: {} };
  let lastApplause = 0;
  let lastPop = 0;
  let noiseBuffer = null;

  try {
    reactionSoundToggle.checked = localStorage.getItem(REACTION_SOUNDS_KEY) !== "off";
  } catch (err) {
    // Keep the default (on).
  }
  reactionSoundToggle.addEventListener("change", () => {
    try {
      localStorage.setItem(REACTION_SOUNDS_KEY, reactionSoundToggle.checked ? "on" : "off");
    } catch (err) {
      // Not fatal.
    }
  });

  function onReaction(message) {
    floatReaction(message.emoji, message.name);
    countReaction(message.emoji);
    if (reactionSoundToggle.checked) playReactionSound(message.emoji);
  }

  function floatReaction(emoji, name) {
    if (reactionLayer.childElementCount > 40) return; // keep the TV smooth if everyone taps at once
    const bubble = el("div", "reaction-bubble");
    bubble.append(el("span", "reaction-emoji", emoji));
    if (name) bubble.append(el("span", "reaction-name", name));
    bubble.style.left = `${4 + Math.random() * 88}%`;
    bubble.style.setProperty("--drift", `${Math.round(Math.random() * 120 - 60)}px`);
    bubble.addEventListener("animationend", () => bubble.remove());
    reactionLayer.append(bubble);
  }

  /** Running count of each emoji for the current song, shown next to the singer's name. */
  function countReaction(emoji) {
    const song = latestState && latestState.now_playing;
    if (!song) return;
    if (tally.songId !== song.id) tally = { songId: song.id, counts: {} };
    tally.counts[emoji] = (tally.counts[emoji] || 0) + 1;
    renderTally();
  }

  function renderTally() {
    const song = latestState && latestState.now_playing;
    if (!song || tally.songId !== song.id) {
      reactionTally.textContent = "";
      return;
    }
    reactionTally.textContent = Object.entries(tally.counts).map(([emoji, n]) => `${emoji} ${n}`).join("  ");
  }

  /** Applause for 👏, a soft pop for the others. Made with Web Audio, no sound files. */
  function playReactionSound(emoji) {
    if (!audioCtx) return; // audio starts with the START KARAOKE click
    const now = audioCtx.currentTime;
    const out = audioCtx.createGain();
    out.gain.value = 0.25;
    out.connect(audioCtx.destination);
    if (emoji === "👏") {
      if (performance.now() - lastApplause < 600) return;
      lastApplause = performance.now();
      if (!noiseBuffer) {
        noiseBuffer = audioCtx.createBuffer(1, audioCtx.sampleRate, audioCtx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      }
      for (let i = 0; i < 14; i++) { // a burst of short, slightly random claps
        const at = now + Math.random() * 0.9;
        const clap = audioCtx.createBufferSource();
        clap.buffer = noiseBuffer;
        const band = audioCtx.createBiquadFilter();
        band.type = "bandpass";
        band.frequency.value = 1000 + Math.random() * 1500;
        const env = audioCtx.createGain();
        env.gain.setValueAtTime(0.4 + Math.random() * 0.6, at);
        env.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
        clap.connect(band).connect(env).connect(out);
        clap.start(at, Math.random() * 0.5, 0.08);
      }
    } else {
      if (performance.now() - lastPop < 120) return;
      lastPop = performance.now();
      const tone = audioCtx.createOscillator();
      tone.frequency.setValueAtTime(500 + Math.random() * 400, now);
      tone.frequency.exponentialRampToValueAtTime(1200, now + 0.08);
      const env = audioCtx.createGain();
      env.gain.setValueAtTime(0.5, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      tone.connect(env).connect(out);
      tone.start(now);
      tone.stop(now + 0.13);
    }
  }

  function onServerMessage(message) {
    if (message.type === "reaction") {
      onReaction(message);
    } else if (message.type === "mic_offer") {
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
    renderGapSetting();
    renderTally();
    syncPlayer();
    syncMic();
  }, { role: "host", onMessage: onServerMessage });
})();
