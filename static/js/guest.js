/* Guest page: enter a name, search YouTube, add songs, watch the queue. */
"use strict";

(() => {
  const { api, el, formatDuration, showToast, startSync } = Karaoke;

  const NAME_KEY = "karaoke_name";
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

  const sync = startSync((state) => {
    latestState = state;
    renderNowPlaying();
    renderQueue();
    updateResultButtons();
  });
})();
