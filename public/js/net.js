// Gemensam anslutning till spelet med automatisk återanslutning.
// Mobiler tappar ofta anslutningen (skärmlås, byte mellan wifi och mobildata),
// så vi kontrollerar regelbundet att den lever och ansluter direkt igen när sidan blir synlig.
//
// Normalt används WebSocket. Om den är blockerad (t.ex. av ett webbhotells säkerhetsregel
// som bara tillåter https:) byter vi till Server-Sent Events + POST, som går över vanlig https.

const FINAL_CODES = new Set([4001, 4003, 4004]);

/** Quizserverns adress (se config.js). Tom = samma server som sidan. */
export const SERVER = String(window.LIVEQUIZ_SERVER || "").trim().replace(/\/+$/, "");
/** Adress till serverns API, t.ex. api("/api/config"). */
export const api = (path) => SERVER + path;

const TRANSPORT_KEY = "livequiz-transport";
let wsBlocked = false;
try {
  wsBlocked = sessionStorage.getItem(TRANSPORT_KEY) === "sse";
} catch {
  /* ignorera */
}
/** Kom ihåg att WebSocket inte fungerar här, så att nästa sidladdning går direkt på reserven. */
function markWsBlocked() {
  wsBlocked = true;
  try {
    sessionStorage.setItem(TRANSPORT_KEY, "sse");
  } catch {
    /* ignorera */
  }
}
// Webbläsaren berättar när en säkerhetsregel stoppar en anslutning.
document.addEventListener("securitypolicyviolation", (e) => {
  if (/^wss?:/i.test(e.blockedURI || "") || e.blockedURI === "wss" || e.blockedURI === "ws") markWsBlocked();
});

const randomCid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

export function connect({ pin, role, onOpen, onMessage, onStatus }) {
  const pref = String(window.LIVEQUIZ_TRANSPORT || "auto");
  const useSse = () => pref === "sse" || (pref !== "ws" && wsBlocked);
  const cid = randomCid();

  let conn = null; // { kind: "ws" | "sse", sock, isOpen() }
  let retry = 0;
  let retryTimer = null;
  let lastSeen = Date.now();
  let stopped = false;

  function handle(data) {
    lastSeen = Date.now();
    if (data === "pong") return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    onMessage(msg);
  }

  function opened() {
    retry = 0;
    lastSeen = Date.now();
    onStatus?.("online");
    onOpen?.();
  }

  function lost(c, code) {
    if (c !== conn) return; // en gammal anslutning som vi redan ersatt
    if (stopped || FINAL_CODES.has(code)) {
      onStatus?.("closed", code);
      return;
    }
    onStatus?.("offline");
    const delay = Math.min(5000, 250 * 2 ** retry++) + Math.random() * 400;
    retryTimer = setTimeout(open, delay);
  }

  function openWs() {
    const base = SERVER ? SERVER.replace(/^http/, "ws") : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
    let sock;
    try {
      sock = new WebSocket(`${base}/ws/${pin}?role=${role}`);
    } catch {
      // Firefox kastar direkt när en säkerhetsregel blockerar WebSocket.
      markWsBlocked();
      return openSse();
    }
    let everOpen = false;
    const c = { kind: "ws", sock, isOpen: () => sock.readyState === WebSocket.OPEN };
    conn = c;
    sock.onopen = () => {
      everOpen = true;
      opened();
    };
    sock.onmessage = (e) => handle(e.data);
    // Ingen anslutning alls till en annan server: troligen blockerad, så prova https direkt.
    // (Chrome skickar bara "error" och ingen "close" när en säkerhetsregel stoppar anslutningen.)
    const fallBack = () => {
      if (c !== conn || everOpen || pref !== "auto" || !(wsBlocked || SERVER)) return false;
      markWsBlocked();
      sock.onclose = sock.onerror = null;
      conn = null;
      open();
      return true;
    };
    sock.onerror = fallBack;
    sock.onclose = (e) => {
      if (c !== conn) return;
      if (!FINAL_CODES.has(e.code) && fallBack()) return;
      lost(c, e.code);
    };
  }

  function openSse() {
    const es = new EventSource(api(`/sse/${pin}?role=${role}&cid=${cid}`));
    const c = { kind: "sse", sock: es, isOpen: () => es.readyState === EventSource.OPEN };
    conn = c;
    es.onopen = opened;
    es.onmessage = (e) => handle(e.data);
    es.addEventListener("ping", () => (lastSeen = Date.now()));
    es.addEventListener("close", (e) => {
      es.close();
      lost(c, Number(e.data));
    });
    es.onerror = () => {
      // Vi sköter återanslutningen själva, med samma väntetider som för WebSocket.
      es.close();
      lost(c, 0);
    };
  }

  function open() {
    clearTimeout(retryTimer);
    if (stopped) return;
    if (useSse()) openSse();
    else openWs();
  }

  function closeCurrent() {
    const old = conn;
    conn = null;
    if (!old) return;
    if (old.kind === "ws") old.sock.onclose = old.sock.onmessage = old.sock.onopen = null;
    try {
      old.sock.close();
    } catch {
      /* ignorera */
    }
  }

  function reopen() {
    if (stopped) return;
    closeCurrent();
    onStatus?.("offline");
    open();
  }

  const pingTimer = setInterval(() => {
    if (!conn || !conn.isOpen()) return;
    // Ingen trafik på länge: anslutningen är troligen död (vanligt efter skärmlås).
    if (Date.now() - lastSeen > 45000) return reopen();
    if (conn.kind === "ws") conn.sock.send("ping"); // SSE-servern pingar själv var 15:e sekund
  }, 15000);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || stopped) return;
    if (!conn || !conn.isOpen() || Date.now() - lastSeen > 20000) reopen();
    else if (conn.kind === "ws") conn.sock.send("ping");
  });
  window.addEventListener("online", () => {
    if (!conn || !conn.isOpen()) reopen();
  });

  open();

  return {
    send(obj) {
      if (!conn || !conn.isOpen()) return false;
      if (conn.kind === "ws") {
        conn.sock.send(JSON.stringify(obj));
        return true;
      }
      // text/plain gör anropet "enkelt", så webbläsaren slipper fråga servern om lov först (CORS).
      fetch(api(`/send/${pin}?cid=${cid}`), {
        method: "POST",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify(obj),
        keepalive: true,
      })
        .then((r) => {
          if (r.status === 410) reopen();
        })
        .catch(() => {});
      return true;
    },
    stop() {
      stopped = true;
      clearInterval(pingTimer);
      clearTimeout(retryTimer);
      closeCurrent();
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
