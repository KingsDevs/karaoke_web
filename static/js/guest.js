/* Guest page: enter a name, search YouTube, add songs, watch the queue. */
"use strict";

(() => {
  const { api, el, formatDuration, showToast, startSync, waitForIceGathering } = Karaoke;

  const NAME_KEY = "karaoke_name";
  const TOKENS_KEY = "karaoke_song_tokens";
  const MAX_NAME_LENGTH = 30;

  const nameInput = document.getElementById("nameInput");
  const searchForm = document.getElementById("searchForm");
  const searchInput = document.getElementById("searchInput");
  const searchButton = document.getElementById("searchButton");
  const searchButtonText = document.getElementById("searchButtonText");
  const searchSpinner = document.getElementById("searchSpinner");
  const resultsSection = document.getElementById("resultsSection");
  const searchMessage = document.getElementById("searchMessage");
  const resultsEl = document.getElementById("results");
  const nowPlayingEl = document.getElementById("nowPlaying");
  const queueList = document.getElementById("queueList");
  const queueEmpty = document.getElementById("queueEmpty");
  const queueCount = document.getElementById("queueCount");

  let latestState = null;
  let searching = false;
  const pendingAdds = new Set(); // video IDs with an add request in flight

  // ----- Name (remembered in localStorage) -----

  function loadName() {
    try {
      return localStorage.getItem(NAME_KEY) || "";
    } catch (err) {
      return ""; // private mode or storage blocked
    }
  }

  function saveName(name) {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch (err) {
      // Not fatal: the name just won't be remembered.
    }
  }

  function getName() {
    return nameInput.value.trim().replace(/\s+/g, " ").slice(0, MAX_NAME_LENGTH);
  }

  nameInput.value = loadName().slice(0, MAX_NAME_LENGTH);
  nameInput.addEventListener("input", () => {
    nameInput.classList.remove("is-invalid");
    saveName(getName());
    renderQueue(); // highlights "your" songs
  });

  // ----- Search -----

  function setSearching(isSearching) {
    searching = isSearching;
    searchButton.disabled = isSearching;
    searchSpinner.classList.toggle("d-none", !isSearching);
    searchButtonText.textContent = isSearching ? "Searching…" : "Search";
  }

  function showSearchMessage(text, variant) {
    searchMessage.replaceChildren();
    if (text) searchMessage.append(el("div", `alert alert-${variant} mb-3`, text));
  }

  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (searching) return;
    const query = searchInput.value.trim();
    if (!query) {
      searchInput.focus();
      return;
    }

    searchInput.blur(); // close the phone keyboard so results are visible
    setSearching(true);
    resultsSection.classList.remove("d-none");
    showSearchMessage("", "");
    resultsEl.replaceChildren();

    try {
      const data = await api("GET", `/api/search?q=${encodeURIComponent(query)}`);
      if (!data.results.length) {
        showSearchMessage(`No videos found for "${query}". Try different words or check the spelling.`, "info");
      } else {
        renderResults(data.results);
      }
    } catch (err) {
      showSearchMessage(err.message, "danger");
    } finally {
      setSearching(false);
    }
  });

  function renderResults(results) {
    const cards = results.map((result) => {
      const col = el("div", "col-12 col-md-6");
      const card = el("div", "result-card");

      const top = el("div", "result-top");
      const thumbWrap = el("div", "result-thumb-wrap");
      const img = el("img", "result-thumb");
      img.src = result.thumbnail;
      img.alt = "";
      img.loading = "lazy";
      thumbWrap.append(img);
      if (result.duration) thumbWrap.append(el("span", "result-duration", formatDuration(result.duration)));

      const body = el("div", "result-body");
      body.append(el("div", "result-title", result.title));
      body.append(el("div", "result-channel", result.channel));
      top.append(thumbWrap, body);

      const button = el("button", "btn btn-accent btn-lg w-100 add-btn", "Add to Queue");
      button.type = "button";
      button.dataset.videoId = result.video_id;
      button.addEventListener("click", () => addSong(result, button));

      card.append(top, button);
      col.append(card);
      return col;
    });
    resultsEl.replaceChildren(...cards);
    updateResultButtons();
  }

  /** Mark results that are already playing/queued so people don't try to add them twice. */
  function updateResultButtons() {
    const taken = new Set();
    if (latestState) {
      if (latestState.now_playing) taken.add(latestState.now_playing.video_id);
      latestState.queue.forEach((song) => taken.add(song.video_id));
    }
    resultsEl.querySelectorAll(".add-btn").forEach((button) => {
      const videoId = button.dataset.videoId;
      if (pendingAdds.has(videoId)) return;
      const inQueue = taken.has(videoId);
      button.disabled = inQueue;
      button.textContent = inQueue ? "✓ In Queue" : "Add to Queue";
      button.classList.toggle("btn-added", inQueue);
    });
  }

  // ----- Add to queue -----

  async function addSong(result, button) {
    const name = getName();
    if (!name) {
      nameInput.classList.add("is-invalid");
      nameInput.scrollIntoView({ behavior: "smooth", block: "center" });
      nameInput.focus({ preventScroll: true });
      showToast("Enter your name first, then tap Add to Queue.", "warning");
      return;
    }
    if (pendingAdds.has(result.video_id)) return; // double tap

    pendingAdds.add(result.video_id);
    button.disabled = true;
    button.replaceChildren(el("span", "spinner-border spinner-border-sm me-2"), "Adding…");

    try {
      const data = await api("POST", "/api/queue", {
        video_id: result.video_id,
        title: result.title,
        channel: result.channel,
        requested_by: name,
      });
      saveName(name);
      // Remember the secret token that proves this song is ours (needed for the phone mic).
      songTokens[data.song.id] = data.song.owner_token;
      saveTokens();
      if (data.position === 0) {
        showToast("Added! Your song is starting now 🎤");
      } else {
        showToast(`Added to queue! You're #${data.position} in the queue.`);
      }
      pendingAdds.delete(result.video_id);
      sync.accept(data.state);
    } catch (err) {
      pendingAdds.delete(result.video_id);
      showToast(err.message, err.status === 409 ? "warning" : "danger");
    } finally {
      updateResultButtons();
    }
  }

  // ----- Now playing + queue -----

  function renderNowPlaying() {
    const song = latestState && latestState.now_playing;
    if (!song) {
      nowPlayingEl.replaceChildren(el("p", "waiting-text mb-0", "Waiting for song requests..."));
      return;
    }
    const img = el("img", "now-thumb");
    img.src = song.thumbnail;
    img.alt = "";
    const info = el("div", "min-w-0");
    info.append(el("div", "now-title", song.title));
    const singer = el("div", "now-singer");
    singer.append("Singer: ", el("strong", null, song.requested_by));
    info.append(singer);
    nowPlayingEl.replaceChildren(img, info);
  }

  function renderQueue() {
    const queue = latestState ? latestState.queue : [];
    const me = getName().toLowerCase();
    queueCount.textContent = queue.length;
    queueEmpty.classList.toggle("d-none", queue.length > 0);

    const items = queue.map((song, index) => {
      const li = el("li", "queue-item");
      if (me && song.requested_by.toLowerCase() === me) li.classList.add("is-mine");
      li.append(el("span", "queue-pos", String(index + 1)));
      const info = el("div", "queue-info");
      info.append(el("div", "queue-title", song.title));
      const requester = el("div", "queue-requester", song.requested_by);
      if (li.classList.contains("is-mine")) requester.append(el("span", "badge mine-badge ms-2", "You"));
      info.append(requester);
      li.append(info);
      return li;
    });
    queueList.replaceChildren(...items);
  }

  // ----- Phone microphone (only for the singer of the current song) -----
  //
  // The phone sends its mic straight to the host screen with WebRTC. The
  // server only passes the one-time connection setup between the two.

  const micPanel = document.getElementById("micPanel");
  const micSupported = window.isSecureContext && Boolean(navigator.mediaDevices && window.RTCPeerConnection);
  let songTokens = loadTokens();
  let mic = null; // { songId, stream, pc, audioCtx, meterFrame, wakeLock }
  let micConnecting = false;

  function loadTokens() {
    try {
      return JSON.parse(localStorage.getItem(TOKENS_KEY)) || {};
    } catch (err) {
      return {};
    }
  }

  function saveTokens() {
    try {
      localStorage.setItem(TOKENS_KEY, JSON.stringify(songTokens));
    } catch (err) {
      // Not fatal: the mic button just won't survive a page reload.
    }
  }

  /** Forget tokens for songs that are no longer playing or queued. */
  function pruneTokens(state) {
    const ids = new Set(state.queue.map((song) => song.id));
    if (state.now_playing) ids.add(state.now_playing.id);
    const stale = Object.keys(songTokens).filter((id) => !ids.has(id));
    stale.forEach((id) => delete songTokens[id]);
    if (stale.length) saveTokens();
  }

  function myCurrentSong() {
    const song = latestState && latestState.now_playing;
    return song && songTokens[song.id] ? song : null;
  }

  function renderMicPanel() {
    const song = myCurrentSong();
    const allowed = Boolean(song && latestState.mic_enabled);
    if (mic && (!allowed || song.id !== mic.songId)) stopMic(false); // song over or host turned mics off

    let mode = "hidden";
    if (allowed) mode = !micSupported ? "unsupported" : mic ? "live" : micConnecting ? "connecting" : "ready";
    micPanel.classList.toggle("d-none", mode === "hidden");
    if (micPanel.dataset.mode === mode) return; // only rebuild when something changed
    micPanel.dataset.mode = mode;

    if (mode === "unsupported") {
      micPanel.replaceChildren(el("p", "small text-warning mb-0",
        "Your browser won't allow the microphone on this page. Open the https:// link from the QR code on the big screen."));
    } else if (mode === "ready" || mode === "connecting") {
      const button = el("button", "btn btn-accent btn-lg w-100");
      button.type = "button";
      if (mode === "connecting") {
        button.disabled = true;
        button.append(el("span", "spinner-border spinner-border-sm me-2"), "Connecting mic…");
      } else {
        button.textContent = "🎤 Sing with your phone";
        button.addEventListener("click", startMic);
      }
      micPanel.replaceChildren(el("p", "mic-turn mb-2", "It's your turn! You can sing into your phone."), button);
    } else if (mode === "live") {
      const row = el("div", "d-flex align-items-center justify-content-between gap-2");
      const status = el("span", "mic-live-label", "Connecting…");
      status.id = "micStatusText";
      const stop = el("button", "btn btn-outline-light btn-lg", "Stop mic");
      stop.type = "button";
      stop.addEventListener("click", () => stopMic(true));
      row.append(status, stop);
      const meter = el("div", "mic-meter");
      const level = el("div", "mic-level");
      level.id = "micLevel";
      meter.append(level);
      micPanel.replaceChildren(row, meter,
        el("p", "small text-secondary mb-0 mt-2", "Hold the phone close to your mouth and away from the speakers."));
      updateMicStatus();
    } else {
      micPanel.replaceChildren();
    }
  }

  function updateMicStatus() {
    const label = document.getElementById("micStatusText");
    if (!label || !mic) return;
    const connection = mic.pc.connectionState;
    label.dataset.state = connection === "connected" ? "live" : "waiting";
    label.textContent = connection === "connected" ? "● LIVE" : connection === "disconnected" ? "Reconnecting…" : "Connecting…";
  }

  async function startMic() {
    const song = myCurrentSong();
    if (!song || mic || micConnecting) return;
    micConnecting = true;
    renderMicPanel();

    // Created during the tap so mobile browsers allow it (used for the level meter).
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = AudioCtx ? new AudioCtx() : null;
    let stream = null;
    let pc = null;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          // Phone "call" processing makes singing sound bad, so turn it off.
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          video: false,
        });
      } catch (err) {
        throw new Error(err.name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it in your browser settings and try again."
          : "Couldn't open your microphone.");
      }

      pc = new RTCPeerConnection({ iceServers: [] }); // same Wi-Fi: no outside servers needed
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIceGathering(pc);
      // Some browsers report the mic's own delay; the host shows it in its delay estimate.
      const reportedLatency = stream.getAudioTracks()[0].getSettings().latency;
      const data = await api("POST", "/api/mic/offer", {
        song_id: song.id,
        owner_token: songTokens[song.id],
        sdp: pc.localDescription.sdp,
        capture_latency_ms: typeof reportedLatency === "number" ? Math.round(reportedLatency * 1000) : null,
      });
      await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });

      const session = { songId: song.id, stream, pc, audioCtx, meterFrame: null, wakeLock: null };
      mic = session;
      pc.addEventListener("connectionstatechange", () => {
        if (mic !== session) return;
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          stopMic(false);
          showToast("Your mic disconnected. Tap the mic button to try again.", "warning");
        } else {
          updateMicStatus();
        }
      });
      startMeter(session);
      keepScreenAwake(session);
    } catch (err) {
      if (pc) pc.close();
      if (stream) stream.getTracks().forEach((track) => track.stop());
      if (audioCtx) audioCtx.close();
      showToast(err.message, "danger");
    } finally {
      micConnecting = false;
      renderMicPanel();
    }
  }

  function stopMic(notifyHost) {
    if (!mic) return;
    const session = mic;
    mic = null;
    cancelAnimationFrame(session.meterFrame);
    session.stream.getTracks().forEach((track) => track.stop());
    session.pc.close();
    if (session.audioCtx) session.audioCtx.close();
    if (session.wakeLock) session.wakeLock.release().catch(() => {});
    const token = songTokens[session.songId];
    if (notifyHost && token) {
      fetch("/api/mic/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ song_id: session.songId, owner_token: token }),
        keepalive: true,
      }).catch(() => {});
    }
    renderMicPanel();
  }

  /** Simple level bar so the singer can see the mic is picking them up. */
  function startMeter(session) {
    if (!session.audioCtx) return;
    const analyser = session.audioCtx.createAnalyser();
    analyser.fftSize = 512;
    session.audioCtx.createMediaStreamSource(session.stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value - 128));
      const bar = document.getElementById("micLevel");
      if (bar) bar.style.width = `${Math.min(100, (peak / 128) * 150)}%`;
      session.meterFrame = requestAnimationFrame(tick);
    };
    tick();
  }

  /** Stop the phone from sleeping (which would cut the mic) while singing. */
  async function keepScreenAwake(session) {
    if (!("wakeLock" in navigator)) return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (mic === session) session.wakeLock = lock;
      else lock.release().catch(() => {});
    } catch (err) {
      // Not supported or not allowed; the mic still works while the screen is on.
    }
  }

  window.addEventListener("pagehide", () => stopMic(true));

  const sync = startSync((state) => {
    latestState = state;
    pruneTokens(state);
    renderNowPlaying();
    renderQueue();
    updateResultButtons();
    renderMicPanel();
  });
})();
