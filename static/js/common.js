/* Shared helpers for the guest and host pages.
 *
 * The server is the source of truth. Pages never edit the queue locally;
 * they ask the server to change it and redraw from the state it sends back.
 */
"use strict";

const Karaoke = (() => {
  /** fetch() wrapper that returns JSON or throws an Error with a friendly message. */
  async function api(method, url, body) {
    const options = { method, headers: {} };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, options);
    } catch (err) {
      throw new Error("Can't reach the karaoke server. Check your Wi-Fi connection.");
    }
    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      // Non-JSON response; handled below.
    }
    if (!response.ok) {
      const detail = data && typeof data.detail === "string"
        ? data.detail
        : `Something went wrong (error ${response.status}).`;
      const error = new Error(detail);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  /** Create an element with an optional class and text (text is never parsed as HTML). */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function formatDuration(seconds) {
    if (!seconds) return "";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = String(seconds % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }

  /** Bootstrap toast. variant: success | danger | warning | info */
  function showToast(message, variant = "success") {
    const container = document.getElementById("toastContainer");
    const toast = el("div", `toast align-items-center border-0 text-bg-${variant}`);
    toast.setAttribute("role", variant === "danger" ? "alert" : "status");
    const row = el("div", "d-flex");
    row.append(el("div", "toast-body fs-6", message));
    const close = el("button", "btn-close btn-close-white me-2 m-auto");
    close.type = "button";
    close.setAttribute("data-bs-dismiss", "toast");
    close.setAttribute("aria-label", "Close");
    row.append(close);
    toast.append(row);
    container.append(toast);
    toast.addEventListener("hidden.bs.toast", () => toast.remove());
    new bootstrap.Toast(toast, { delay: variant === "danger" ? 6000 : 3500 }).show();
  }

  // Difference between the server's clock and this device's, from the last state message.
  let clockOffset = 0;

  /** Seconds until a server timestamp (e.g. a song's "starts_at"); negative once it has passed. */
  function secondsUntil(serverTimestamp) {
    return serverTimestamp - (Date.now() / 1000 + clockOffset);
  }

  /** Update a connection indicator badge (data-state drives the CSS colour). */
  function setConnectionBadge(connected) {
    const badge = document.getElementById("connBadge");
    if (!badge) return;
    badge.dataset.state = connected ? "live" : "offline";
    badge.textContent = connected ? "● Live" : "● Reconnecting…";
  }

  /**
   * Keep the page in sync with the server.
   *
   * - Opens a WebSocket to /ws and calls onState(state) for each state message.
   * - Reconnects automatically with backoff; polls /api/state while disconnected.
   * - Re-fetches /api/state after every (re)connect and when the tab becomes
   *   visible again, so a phone that slept never shows a stale queue.
   * - Ignores out-of-order messages using the server's version number.
   *
   * Returns { accept(state), refresh() } so pages can apply the state that
   * comes back from their own API calls immediately.
   *
   * options.role = "host" marks the host screen's connection (it receives
   * phone-mic requests); options.onMessage receives non-state messages.
   */
  function startSync(onState, options = {}) {
    const PING_EVERY_MS = 15000;
    const STALE_AFTER_MS = 40000;
    const POLL_EVERY_MS = 3000;

    let socket = null;
    let lastMessageAt = 0;
    let retryDelay = 1000;
    let reconnectTimer = null;
    let pollTimer = null;
    let current = { session: null, version: -1 };

    function accept(state) {
      if (!state || state.type !== "state") return;
      // Same server session: drop anything older than what we already have.
      // Different session: the server restarted, so take the new state as-is.
      if (state.session_id === current.session && state.version < current.version) return;
      current = { session: state.session_id, version: state.version };
      if (typeof state.server_time === "number") clockOffset = state.server_time - Date.now() / 1000;
      onState(state);
    }

    async function refresh() {
      try {
        accept(await api("GET", "/api/state"));
      } catch (err) {
        // Offline; the reconnect loop or poller will try again.
      }
    }

    function startPolling() {
      if (!pollTimer) pollTimer = setInterval(refresh, POLL_EVERY_MS);
    }

    function stopPolling() {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    function scheduleReconnect() {
      if (reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 10000);
    }

    function closeSocket() {
      if (!socket) return;
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try { socket.close(); } catch (err) { /* already closed */ }
      socket = null;
    }

    function reconnectNow() {
      closeSocket();
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      retryDelay = 1000;
      connect();
    }

    function dropSocket() {
      closeSocket();
      setConnectionBadge(false);
      startPolling();
      scheduleReconnect();
    }

    function connect() {
      if (socket) return;
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      try {
        const query = options.role ? `?role=${encodeURIComponent(options.role)}` : "";
        socket = new WebSocket(`${protocol}//${location.host}/ws${query}`);
      } catch (err) {
        dropSocket();
        return;
      }
      socket.onopen = () => {
        retryDelay = 1000;
        lastMessageAt = Date.now();
        setConnectionBadge(true);
        stopPolling();
        refresh();
      };
      socket.onmessage = (event) => {
        lastMessageAt = Date.now();
        let message;
        try {
          message = JSON.parse(event.data);
        } catch (err) {
          return;
        }
        if (message.type === "state") {
          accept(message);
        } else if (message.type !== "pong" && options.onMessage) {
          options.onMessage(message);
        }
      };
      socket.onclose = dropSocket;
      socket.onerror = dropSocket;
    }

    // Heartbeat: detect connections that died silently (common on phones).
    setInterval(() => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMessageAt > STALE_AFTER_MS) {
        dropSocket();
        return;
      }
      try { socket.send("ping"); } catch (err) { dropSocket(); }
    }, PING_EVERY_MS);

    // Phone woke up / tab re-opened: resync right away.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      if (!socket || socket.readyState > WebSocket.OPEN) reconnectNow();
    });
    window.addEventListener("online", () => {
      if (!socket) reconnectNow();
    });

    refresh();
    connect();
    return { accept, refresh };
  }

  /**
   * Wait until WebRTC has found all its network addresses, so the offer/answer
   * can be sent in one message. On a LAN this takes well under a second.
   */
  function waitForIceGathering(pc, timeoutMs = 3000) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        pc.removeEventListener("icegatheringstatechange", check);
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (pc.iceGatheringState === "complete") done();
      };
      const timer = setTimeout(done, timeoutMs);
      pc.addEventListener("icegatheringstatechange", check);
    });
  }

  return { api, el, formatDuration, secondsUntil, showToast, startSync, waitForIceGathering };
})();
