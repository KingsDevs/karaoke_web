/* Guest page: enter a name, search YouTube, add songs, watch the queue. */
"use strict";

(() => {
  const { api, el, formatDuration, secondsUntil, showToast, startSync, waitForIceGathering } = Karaoke;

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

  // ----- Party favorites (songs.json) -----

  const favoritesSection = document.getElementById("favoritesSection");
  const favoritesToggle = document.getElementById("favoritesToggle");
  const favoritesBody = document.getElementById("favoritesBody");
  const favoriteChips = document.getElementById("favoriteChips");
  const favoriteSongs = document.getElementById("favoriteSongs");
  let favoriteCategories = [];
  let selectedCategory = 0;

  async function loadFavorites() {
    try {
      favoriteCategories = (await api("GET", "/api/favorites")).categories;
    } catch (err) {
      favoriteCategories = [];
    }
    // Hide the whole section if songs.json is missing or empty.
    favoritesSection.classList.toggle("d-none", favoriteCategories.length === 0);
    selectedCategory = 0;
    renderFavorites();
  }

  favoritesToggle.addEventListener("click", () => {
    const open = favoritesBody.classList.toggle("d-none") === false;
    favoritesToggle.setAttribute("aria-expanded", String(open));
    favoritesSection.classList.toggle("open", open);
    if (open) loadFavorites(); // pick up edits to songs.json
  });

  function renderFavorites() {
    favoriteChips.replaceChildren(...favoriteCategories.map((category, index) => {
      const chip = el("button", `favorite-chip${index === selectedCategory ? " active" : ""}`,
        `${category.emoji ? category.emoji + " " : ""}${category.name}`);
      chip.type = "button";
      chip.setAttribute("role", "tab");
      chip.setAttribute("aria-selected", String(index === selectedCategory));
      chip.addEventListener("click", () => {
        selectedCategory = index;
        renderFavorites();
      });
      return chip;
    }));
    const category = favoriteCategories[selectedCategory];
    favoriteSongs.replaceChildren(...(category ? category.songs : []).map((song) => {
      const button = el("button", "favorite-song");
      button.type = "button";
      button.append(el("span", "favorite-title", song.title), el("span", "favorite-artist", song.artist));
      button.addEventListener("click", () => pickFavorite(song));
      return button;
    }));
  }

  /** Show the saved video if the song has one; otherwise search for its karaoke versions. */
  function pickFavorite(song) {
    if (song.video_id) {
      resultsSection.classList.remove("d-none");
      showSearchMessage("", "");
      renderResults([{
        video_id: song.video_id,
        title: song.artist ? `${song.title} – ${song.artist}` : song.title,
        channel: "Party favorites",
        thumbnail: `https://i.ytimg.com/vi/${song.video_id}/mqdefault.jpg`,
        duration: null,
      }]);
    } else {
      searchInput.value = song.artist ? `${song.artist} ${song.title}` : song.title;
      searchForm.requestSubmit();
    }
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  loadFavorites();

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
      const blocked = unplayableVideos.has(videoId);
      button.disabled = inQueue || blocked;
      button.textContent = blocked ? "Only plays on YouTube" : inQueue ? "✓ In Queue" : "Add to Queue";
      button.classList.toggle("btn-added", inQueue && !blocked);
      button.classList.toggle("btn-unplayable", blocked);
    });
  }

  // ----- Playability check (before adding a song) -----
  //
  // Some videos are blocked from playing outside youtube.com (record labels
  // often do this) and YouTube's search API doesn't say which. Loading
  // ("cueing") the video in a hidden YouTube player tells us in about 0.1 s,
  // without playing or downloading it: blocked videos report error 150.

  const CHECK_TIMEOUT_MS = 6000;
  const CUED_GRACE_MS = 400; // wait a moment after "cued" in case an error follows
  const BLOCKED_ERRORS = [100, 101, 150]; // removed/private, or embedding not allowed
  const unplayableVideos = new Set();
  const playableVideos = new Set();
  let checkPlayerPromise = null;
  let checkListener = null; // receives the hidden player's events during a check
  let checkChain = Promise.resolve(); // checks run one at a time

  /** Load YouTube's player script (only when the first song is added) and create the hidden player. */
  function loadCheckPlayer() {
    if (!checkPlayerPromise) {
      checkPlayerPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("YouTube player didn't load")), 10000);
        const create = () => {
          const player = new YT.Player("ytCheckPlayer", {
            width: 320,
            height: 180,
            playerVars: { playsinline: 1, origin: location.origin },
            events: {
              onReady: () => {
                clearTimeout(timer);
                resolve(player);
              },
              onStateChange: (event) => checkListener && checkListener("state", event.data),
              onError: (event) => checkListener && checkListener("error", event.data),
            },
          });
        };
        if (window.YT && window.YT.Player) {
          create();
          return;
        }
        window.onYouTubeIframeAPIReady = create;
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.onerror = () => {
          clearTimeout(timer);
          reject(new Error("YouTube player didn't load"));
        };
        document.head.append(script);
      }).catch((err) => {
        checkPlayerPromise = null; // try again next time
        throw err;
      });
    }
    return checkPlayerPromise;
  }

  /** Resolves "ok", "blocked", or "unknown" (couldn't check - the song is added anyway). */
  function checkPlayable(videoId) {
    if (playableVideos.has(videoId)) return Promise.resolve("ok");
    const run = async () => {
      let player;
      try {
        player = await loadCheckPlayer();
      } catch (err) {
        return "unknown";
      }
      return new Promise((resolve) => {
        let graceTimer = null;
        const finish = (verdict) => {
          checkListener = null;
          clearTimeout(graceTimer);
          clearTimeout(timeoutTimer);
          resolve(verdict);
        };
        const timeoutTimer = setTimeout(() => finish("unknown"), CHECK_TIMEOUT_MS);
        checkListener = (kind, value) => {
          if (kind === "error") finish(BLOCKED_ERRORS.includes(value) ? "blocked" : "unknown");
          else if (value === YT.PlayerState.CUED && !graceTimer) graceTimer = setTimeout(() => finish("ok"), CUED_GRACE_MS);
        };
        player.cueVideoById(videoId);
      });
    };
    const result = checkChain.then(run);
    checkChain = result.catch(() => {});
    return result.then((verdict) => {
      if (verdict === "ok") playableVideos.add(videoId);
      return verdict;
    });
  }

  function markUnplayable(videoId, code) {
    unplayableVideos.add(videoId);
    // Tell the server so this video is hidden from everyone's searches.
    api("POST", `/api/videos/${videoId}/unplayable`, { code }).catch(() => {});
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
    button.replaceChildren(el("span", "spinner-border spinner-border-sm me-2"), "Checking…");

    try {
      if (await checkPlayable(result.video_id) === "blocked") {
        markUnplayable(result.video_id, 150);
        pendingAdds.delete(result.video_id);
        showToast("This video can only be played on YouTube. Please pick another version.", "warning");
        return;
      }
      button.replaceChildren(el("span", "spinner-border spinner-border-sm me-2"), "Adding…");
      const data = await api("POST", "/api/queue", {
        video_id: result.video_id,
        title: result.title,
        channel: result.channel,
        requested_by: name,
      });
      saveName(name);
      // Remember the secret token that proves this song is ours (Remove/Skip and the phone mic).
      songTokens[data.song.id] = data.song.owner_token;
      saveTokens();
      if (data.position === 0) {
        showToast("Added! You're up first. Get ready 🎤");
      } else {
        showToast(`Added to queue! You're #${data.position} in the queue.`);
      }
      pendingAdds.delete(result.video_id);
      sync.accept(data.state);
      // Redraw even if a newer state already arrived, so the new token shows as "You".
      if (latestState) renderAll();
    } catch (err) {
      pendingAdds.delete(result.video_id);
      if (err.data && err.data.reason === "unplayable") unplayableVideos.add(result.video_id);
      showToast(err.message, err.status === 409 ? "warning" : "danger");
    } finally {
      updateResultButtons();
    }
  }

  // ----- My songs: remove a queued song or skip my song while it plays -----
  //
  // When a guest adds a song, the server returns a secret owner token for it.
  // Only this phone has it, so only this phone can remove/skip that song (and
  // use the phone mic during it).

  let songTokens = loadTokens();
  // The Remove/Skip button waiting for its confirming second tap, if any.
  let armed = null; // { songId, until }
  let armedTimer = null;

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
      // Not fatal: the Remove/Skip/mic buttons just won't survive a page reload.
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

  function isMine(song) {
    return Boolean(songTokens[song.id]);
  }

  function isArmed(songId) {
    return Boolean(armed && armed.songId === songId && Date.now() < armed.until);
  }

  /**
   * A Remove/Skip button that needs two taps, so a stray tap can't lose a song.
   * The armed state lives outside the button because the queue is redrawn
   * whenever anyone changes it.
   */
  function withdrawButton(song, label, className) {
    const confirming = isArmed(song.id);
    const button = el("button", `btn ${className} ${confirming ? "btn-danger" : "btn-outline-light"}`,
      confirming ? "Tap again" : label);
    button.type = "button";
    button.addEventListener("click", () => {
      if (isArmed(song.id)) {
        withdrawSong(song, button);
        return;
      }
      armed = { songId: song.id, until: Date.now() + 3000 };
      clearTimeout(armedTimer);
      armedTimer = setTimeout(() => {
        armed = null;
        renderNowPlaying();
        renderQueue();
      }, 3000);
      renderNowPlaying();
      renderQueue();
    });
    return button;
  }

  async function withdrawSong(song, button) {
    armed = null;
    clearTimeout(armedTimer);
    button.disabled = true;
    button.textContent = "…";
    try {
      const data = await api("POST", `/api/queue/${song.id}/withdraw`, { owner_token: songTokens[song.id] });
      showToast(data.action === "skipped" ? "Skipped your song." : "Removed from the queue.", "info");
      sync.accept(data.state);
    } catch (err) {
      showToast(err.message, "danger");
      sync.refresh();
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
    const countdown = el("div", "now-countdown"); // "Starting in 8s" during the break; updated by the ticker
    countdown.id = "nowCountdown";
    info.append(countdown);
    if (isMine(song)) info.append(withdrawButton(song, "⏭ Skip my song", "btn-sm mt-2 my-song-btn"));
    nowPlayingEl.replaceChildren(img, info);
    updateCountdowns();
  }

  // ----- "You're next" / "It's your turn" + countdown -----

  const turnPanel = document.getElementById("turnPanel");
  let lastTurnMode = "none";

  function inBreak(song) {
    return Boolean(song && secondsUntil(song.starts_at || 0) > 0);
  }

  function vibrate(pattern) {
    if (navigator.vibrate) navigator.vibrate(pattern); // Android only; iPhones ignore it
  }

  /** Show the next singer that they're up, and the current singer a countdown with "I'm ready". */
  function renderTurnPanel() {
    const song = latestState && latestState.now_playing;
    const next = latestState && latestState.queue[0];
    let mode = "none";
    if (song && isMine(song) && inBreak(song)) mode = "turn";
    else if (next && isMine(next)) mode = "next";

    turnPanel.classList.toggle("d-none", mode === "none");
    if (mode !== lastTurnMode) {
      if (mode === "next") vibrate(200);
      if (mode === "turn") vibrate([300, 150, 300]);
      lastTurnMode = mode;
      turnPanel.dataset.mode = mode;
      if (mode === "next") {
        turnPanel.replaceChildren(el("div", "turn-title", "🔜 You're next!"),
          el("div", "turn-text", "Get ready, your song starts after this one."));
      } else if (mode === "turn") {
        const ready = el("button", "btn btn-accent btn-lg w-100 mt-2", "✅ I'm ready, start now");
        ready.type = "button";
        ready.addEventListener("click", async () => {
          ready.disabled = true;
          try {
            const data = await api("POST", "/api/player/start-now", { song_id: latestState.now_playing.id });
            sync.accept(data.state);
          } catch (err) {
            ready.disabled = false;
            showToast(err.message, "danger");
          }
        });
        const count = el("div", "turn-text");
        count.id = "turnCountdown";
        turnPanel.replaceChildren(el("div", "turn-title", "🎤 It's your turn!"), count, ready);
      } else {
        turnPanel.replaceChildren();
      }
    }
    updateCountdowns();
  }

  function updateCountdowns() {
    const song = latestState && latestState.now_playing;
    const seconds = song && inBreak(song) ? Math.ceil(secondsUntil(song.starts_at)) : 0;
    const nowCountdown = document.getElementById("nowCountdown");
    // The singer already sees the countdown in their "It's your turn" panel.
    if (nowCountdown) nowCountdown.textContent = seconds && !isMine(song) ? `Starting in ${seconds}s` : "";
    const turnCountdown = document.getElementById("turnCountdown");
    if (turnCountdown) turnCountdown.textContent = `Your song starts in ${seconds}s. Grab the mic!`;
  }

  setInterval(() => {
    if (!latestState) return;
    updateCountdowns();
    if (lastTurnMode === "turn" && !inBreak(latestState.now_playing)) renderTurnPanel(); // break over
  }, 250);

  // ----- Reactions -----

  const reactionBar = document.getElementById("reactionBar");
  let lastReactionAt = 0;

  function renderReactionBar() {
    const show = Boolean(latestState && latestState.now_playing);
    reactionBar.classList.toggle("d-none", !show);
    document.body.classList.toggle("has-reaction-bar", show);
  }

  reactionBar.addEventListener("click", (event) => {
    const button = event.target.closest(".reaction-btn");
    if (!button) return;
    if (performance.now() - lastReactionAt < 150) return; // light throttle for frantic tapping
    lastReactionAt = performance.now();
    button.classList.remove("pop");
    void button.offsetWidth; // restart the pop animation
    button.classList.add("pop");
    vibrate(10);
    api("POST", "/api/reactions", { emoji: button.dataset.emoji, name: getName() }).catch(() => {});
  });

  function renderQueue() {
    const queue = latestState ? latestState.queue : [];
    queueCount.textContent = queue.length;
    queueEmpty.classList.toggle("d-none", queue.length > 0);

    const items = queue.map((song, index) => {
      const li = el("li", "queue-item");
      const mine = isMine(song);
      if (mine) li.classList.add("is-mine");
      li.append(el("span", "queue-pos", String(index + 1)));
      const info = el("div", "queue-info");
      info.append(el("div", "queue-title", song.title));
      const requester = el("div", "queue-requester", song.requested_by);
      if (mine) requester.append(el("span", "badge mine-badge ms-2", "You"));
      info.append(requester);
      li.append(info);
      if (mine) li.append(withdrawButton(song, "Remove", "my-song-btn"));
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
  let mic = null; // { songId, stream, pc, audioCtx, meterFrame, wakeLock }
  let micConnecting = false;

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
      micPanel.replaceChildren(el("p", "mic-turn mb-2", "You can sing into your phone."), button,
        micSettingsBlock());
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
        el("p", "small text-secondary mb-0 mt-2", "Hold the phone close to your mouth and away from the speakers."),
        micSettingsBlock());
      updateMicStatus();
    } else {
      micPanel.replaceChildren();
    }
  }

  // ----- Mic settings (per phone, saved in localStorage) -----
  //
  // All off by default: phone "call" processing makes singing sound worse.
  // But on phones whose mic picks up the speakers (echo/howling), turning these
  // on often helps - many phones then switch to a close-talking "voice call"
  // mic mode that hears less of the room.

  const MIC_SETTINGS_KEY = "karaoke_mic_settings";
  const MIC_OPTIONS = [
    { key: "echoCancellation", label: "Echo cancellation" },
    { key: "noiseSuppression", label: "Noise suppression" },
    { key: "autoGainControl", label: "Auto volume" },
  ];
  const supportedConstraints = navigator.mediaDevices && navigator.mediaDevices.getSupportedConstraints
    ? navigator.mediaDevices.getSupportedConstraints() : {};
  let micSettings = loadMicSettings();
  let micSettingsOpen = false;

  function loadMicSettings() {
    const settings = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    try {
      const saved = JSON.parse(localStorage.getItem(MIC_SETTINGS_KEY)) || {};
      for (const key of Object.keys(settings)) {
        if (typeof saved[key] === "boolean") settings[key] = saved[key];
      }
    } catch (err) {
      // Use the defaults.
    }
    return settings;
  }

  function saveMicSettings() {
    try {
      localStorage.setItem(MIC_SETTINGS_KEY, JSON.stringify(micSettings));
    } catch (err) {
      // Not fatal: the settings just won't be remembered.
    }
  }

  function micConstraints() {
    return { audio: { ...micSettings }, video: false };
  }

  /** The "⚙ Mic settings" toggle and its switches, shown in the mic panel. */
  function micSettingsBlock() {
    const wrap = el("div", "mic-settings mt-3");
    const body = el("div", `mic-settings-body${micSettingsOpen ? "" : " d-none"}`);
    const toggle = el("button", "btn btn-link btn-sm p-0 mic-settings-toggle");
    toggle.type = "button";
    const label = () => `⚙ Mic settings ${micSettingsOpen ? "▴" : "▾"}`;
    toggle.textContent = label();
    toggle.setAttribute("aria-expanded", String(micSettingsOpen));
    toggle.addEventListener("click", () => {
      micSettingsOpen = !micSettingsOpen;
      body.classList.toggle("d-none", !micSettingsOpen);
      toggle.textContent = label();
      toggle.setAttribute("aria-expanded", String(micSettingsOpen));
    });

    const inputs = [];
    MIC_OPTIONS.forEach(({ key, label: text }) => {
      const row = el("div", "form-check form-switch");
      const input = el("input", "form-check-input");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.id = `mic-${key}`;
      input.checked = micSettings[key];
      input.disabled = !supportedConstraints[key];
      const lab = el("label", "form-check-label", text);
      lab.htmlFor = input.id;
      if (!supportedConstraints[key]) lab.append(el("span", "text-secondary small", " (not available on this phone)"));
      input.addEventListener("change", async () => {
        micSettings = { ...micSettings, [key]: input.checked };
        saveMicSettings();
        if (!mic) return; // applied the next time the mic starts
        inputs.forEach((i) => { i.disabled = true; });
        await restartCapture();
        inputs.forEach((i, n) => { i.disabled = !supportedConstraints[MIC_OPTIONS[n].key]; });
      });
      inputs.push(input);
      row.append(input, lab);
      body.append(row);
    });
    body.append(el("p", "small text-secondary mb-0 mt-1",
      "Hearing echo or howling from the speakers? Turn on Echo cancellation and Noise suppression. " +
      "They can make singing sound a little less natural, so leave them off if your phone sounds fine. " +
      "Saved on this phone."));
    wrap.append(toggle, body);
    return wrap;
  }

  /** Apply changed mic settings while singing: swap in a new mic track without reconnecting. */
  async function restartCapture() {
    const session = mic;
    if (!session) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(micConstraints());
    } catch (err) {
      // Some phones can't open the mic twice: release the old one and try again.
      session.stream.getTracks().forEach((track) => track.stop());
      try {
        stream = await navigator.mediaDevices.getUserMedia(micConstraints());
      } catch (retryErr) {
        stopMic(true);
        showToast("Couldn't apply the mic settings. Tap the mic button to start again.", "danger");
        return;
      }
    }
    if (mic !== session) {
      stream.getTracks().forEach((track) => track.stop()); // mic was stopped meanwhile
      return;
    }
    const sender = session.pc.getSenders().find((s) => s.track === null || s.track.kind === "audio");
    await sender.replaceTrack(stream.getAudioTracks()[0]);
    session.stream.getTracks().forEach((track) => track.stop());
    session.stream = stream;
    cancelAnimationFrame(session.meterFrame);
    startMeter(session);
    showToast("Mic settings updated.", "info");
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
        stream = await navigator.mediaDevices.getUserMedia(micConstraints());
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

  function renderAll() {
    renderNowPlaying();
    renderTurnPanel();
    renderReactionBar();
    renderQueue();
    updateResultButtons();
    renderMicPanel();
  }

  const sync = startSync((state) => {
    latestState = state;
    pruneTokens(state);
    renderAll();
  });
})();
