// Gemensam WebSocket-anslutning med automatisk återanslutning.
// Mobiler tappar ofta anslutningen (skärmlås, byte mellan wifi och mobildata),
// så vi pingar regelbundet och ansluter direkt igen när sidan blir synlig.

const FINAL_CODES = new Set([4001, 4003, 4004]);

/** Quizserverns adress (se config.js). Tom = samma server som sidan. */
export const SERVER = String(window.LIVEQUIZ_SERVER || "").trim().replace(/\/+$/, "");
/** Adress till serverns API, t.ex. api("/api/config"). */
export const api = (path) => SERVER + path;

export function connect({ pin, role, onOpen, onMessage, onStatus }) {
  let ws = null;
  let retry = 0;
  let retryTimer = null;
  let pingTimer = null;
  let lastSeen = Date.now();
  let stopped = false;

  function open() {
    clearTimeout(retryTimer);
    const base = SERVER
      ? SERVER.replace(/^http/, "ws")
      : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
    const sock = new WebSocket(`${base}/ws/${pin}?role=${role}`);
    ws = sock;

    sock.onopen = () => {
      retry = 0;
      lastSeen = Date.now();
      onStatus?.("online");
      onOpen?.();
    };
    sock.onmessage = (e) => {
      lastSeen = Date.now();
      if (e.data === "pong") return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      onMessage(msg);
    };
    sock.onclose = (e) => {
      if (sock !== ws) return; // en gammal anslutning som vi redan ersatt
      if (stopped || FINAL_CODES.has(e.code)) {
        onStatus?.("closed", e.code);
        return;
      }
      onStatus?.("offline");
      const delay = Math.min(5000, 250 * 2 ** retry++) + Math.random() * 400;
      retryTimer = setTimeout(open, delay);
    };
  }

  function reopen() {
    if (stopped) return;
    const old = ws;
    ws = null;
    if (old) {
      old.onclose = old.onmessage = old.onopen = null;
      try {
        old.close();
      } catch {
        /* ignorera */
      }
    }
    onStatus?.("offline");
    open();
  }

  pingTimer = setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // Ingen trafik på länge: anslutningen är troligen död (vanligt efter skärmlås).
    if (Date.now() - lastSeen > 45000) return reopen();
    ws.send("ping");
  }, 15000);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || stopped) return;
    if (!ws || ws.readyState > WebSocket.OPEN || Date.now() - lastSeen > 20000) reopen();
    else ws.send("ping");
  });
  window.addEventListener("online", () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) reopen();
  });

  open();

  return {
    send(obj) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
        return true;
      }
      return false;
    },
    stop() {
      stopped = true;
      clearInterval(pingTimer);
      clearTimeout(retryTimer);
      ws?.close();
    },
  };
}

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const LETTERS = ["A", "B", "C", "D", "E", "F"];

export const fmt = (n) => Number(n || 0).toLocaleString("sv-SE");

/** Räknar ner mot en deadline som servern angett som "så här många ms kvar". */
export class Countdown {
  constructor() {
    this.end = 0;
    this.total = 0;
  }
  set(remainingMs, durationMs) {
    this.end = performance.now() + (remainingMs ?? 0);
    this.total = durationMs ?? 0;
  }
  get remaining() {
    return Math.max(0, this.end - performance.now());
  }
  get fraction() {
    return this.total ? this.remaining / this.total : 0;
  }
  get seconds() {
    return Math.ceil(this.remaining / 1000);
  }
}
