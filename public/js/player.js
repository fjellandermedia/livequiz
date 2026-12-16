import { connect, esc, LETTERS, fmt, Countdown } from "./net.js";

const $ = (s) => document.querySelector(s);
const view = $("#view");
const joinHTML = view.innerHTML;
const timer = new Countdown();

let conn = null;
let pin = null;
let state = null;
let viewKey = "";
let pendingAnswer = null;
let wakeLock = null;

const store = {
  get: (p) => JSON.parse(localStorage.getItem(`livequiz-player-${p}`) || "null"),
  set: (p, v) => {
    localStorage.setItem(`livequiz-player-${p}`, JSON.stringify(v));
    localStorage.setItem("livequiz-player-last", p);
  },
  clear: (p) => localStorage.removeItem(`livequiz-player-${p}`),
};

// ---------- Anslut ----------

function showJoin(error, keepName) {
  conn?.stop();
  conn = null;
  state = null;
  viewKey = "";
  $("#topbar").classList.add("hidden");
  $("#status").classList.add("hidden");
  view.innerHTML = joinHTML;
  const params = new URLSearchParams(location.search);
  $("#pin").value = pin || params.get("pin") || "";
  $("#name").value = keepName ?? localStorage.getItem("livequiz-lastname") ?? "";
  if (error) {
    $("#join-error").textContent = error;
    $("#join-error").classList.remove("hidden");
  }
  ($("#pin").value ? $("#name") : $("#pin")).focus();

  $("#join-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = $("#pin").value.replace(/\D/g, "");
    const name = $("#name").value.trim();
    if (p.length !== 6) return showJoin("Spelkoden har sex siffror.", name);
    if (!name) return showJoin("Skriv ett namn.", name);
    localStorage.setItem("livequiz-lastname", name);
    start(p, name);
  });
}

function start(p, name) {
  pin = p;
  view.innerHTML = `<div class="card"><div class="big-emoji">⏳</div><h2>Ansluter…</h2></div>`;
  conn = connect({
    pin,
    role: "player",
    onOpen: () => {
      const saved = store.get(pin);
      conn.send({ t: "join", name: name ?? saved?.name, token: saved?.token });
    },
    onMessage,
    onStatus: (s) => $("#status").classList.toggle("hidden", s !== "offline"),
  });
}

function onMessage(m) {
  switch (m.t) {
    case "joined":
      store.set(pin, { token: m.token, name: m.name });
      $("#me").textContent = m.name;
      $("#topbar").classList.remove("hidden");
      keepAwake();
      break;
    case "state":
      state = m;
      render();
      break;
    case "kicked":
      store.clear(pin);
      showJoin("Du har tagits bort från spelet av värden.", "");
      break;
    case "error":
      if (m.code === "nogame") store.clear(pin);
      if (["nogame", "name", "full", "ended"].includes(m.code)) showJoin(m.message);
      break;
  }
}

// ---------- Svara ----------

function answer(payload) {
  if (!state || state.phase !== "question" || state.answered) return;
  pendingAnswer = { index: state.index, ...payload };
  conn.send({ t: "answer", ...pendingAnswer });
  // Visa direkt att svaret är skickat; servern bekräftar strax.
  state = { ...state, answered: true, myAnswer: payload };
  render();
  navigator.vibrate?.(30);
}

// ---------- Rendering ----------

function render() {
  const s = state;
  $("#myscore").textContent = `${fmt(s.score)} p`;
  timer.set(s.remainingMs, s.durationMs);

  // Skicka om ett svar som inte kom fram (t.ex. tappad anslutning).
  if (s.phase === "question" && !s.answered && pendingAnswer?.index === s.index) {
    conn.send({ t: "answer", ...pendingAnswer });
  }
  if (s.phase !== "question") pendingAnswer = null;

  const key = `${s.phase}:${s.index}:${s.answered}`;
  if (key === viewKey) return tick();
  viewKey = key;
  view.innerHTML = html(s);
  bind(s);
  tick();
  if (s.phase === "reveal") navigator.vibrate?.(s.result?.correct ? [60, 60, 60] : 250);
}

const qLabel = (s) => `Fråga ${s.questionNumber} av ${s.questionCount}`;
const rankLine = (s) =>
  `<p class="rankline">Du har <b>${fmt(s.score)} p</b> och ligger på plats <b>${s.rank}</b> av ${s.playerCount}</p>`;

function html(s) {
  const q = s.question;
  switch (s.phase) {
    case "lobby":
      return `<div class="card"><div class="big-emoji">🎉</div><h2>Du är med!</h2>
        <p>Titta på storskärmen. Quizet börjar snart.</p></div>`;

    case "slide":
      return `<div class="card"><div class="big-emoji">👀</div><h2>${esc(q?.title || "Titta på storskärmen")}</h2>
        <p class="hint">Titta på storskärmen</p></div>`;

    case "intro":
      return `<div class="hint">${qLabel(s)}</div><div class="card"><div class="big-emoji">🧠</div>
        <h2>Gör dig redo…</h2>${q?.text ? `<p class="qtext">${esc(q.text)}</p>` : ""}</div>
        <div class="timerbar"><div id="tb"></div></div>`;

    case "question": {
      if (s.answered) {
        const a = s.myAnswer || {};
        const chip =
          q?.type === "choice" && a.choice !== undefined
            ? `<div class="my-answer opt" data-i="${a.choice}"><span class="letter">${LETTERS[a.choice]}</span>${esc(q.options[a.choice])}</div>`
            : `<div class="my-answer" style="background:var(--panel)">${esc(a.text ?? "")}</div>`;
        return `<div class="hint">${qLabel(s)}</div><div class="card"><div class="big-emoji">✅</div>
          <h2>Svar skickat!</h2><p>${chip}</p><p class="hint">Väntar på de andra…</p></div>
          <div class="timerbar"><div id="tb"></div></div>`;
      }
      const media = q?.hasMedia ? `<p class="hint">👀 Titta och lyssna på storskärmen</p>` : "";
      const text = q?.text ? `<p class="qtext">${esc(q.text)}</p>` : "";
      let input;
      if (q?.type === "choice") {
        const long = q.options.some((o) => o.length > 22);
        input = `<div class="answers ${long ? "one-col" : ""}">${q.options
          .map((o, i) => `<button class="opt" data-i="${i}"><span class="letter">${LETTERS[i]}</span>${esc(o)}</button>`)
          .join("")}</div>`;
      } else {
        input = `<form class="text-answer" id="text-form" autocomplete="off">
          <input id="text-input" maxlength="100" placeholder="Skriv ditt svar" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send">
          <button class="btn big" type="submit">Skicka svar</button></form>`;
      }
      return `<div class="hint">${qLabel(s)} · <span id="ts"></span> s</div>
        <div class="timerbar"><div id="tb"></div></div>${text}${media}${input}`;
    }

    case "reveal": {
      const r = s.result || {};
      const card =
        r.correct === true
          ? `<div class="result good"><div class="big-emoji">🎉</div><h2>Rätt!</h2><div class="points">+${fmt(r.points)}</div></div>`
          : r.correct === false
            ? `<div class="result bad"><div class="big-emoji">😬</div><h2>Fel</h2><p>Rätt svar: <b>${esc(r.answer)}</b></p></div>`
            : `<div class="result none"><div class="big-emoji">⌛</div><h2>Inget svar</h2><p>Rätt svar: <b>${esc(r.answer)}</b></p></div>`;
      return `<div class="hint">${qLabel(s)}</div>${card}${rankLine(s)}`;
    }

    case "scoreboard":
      return `<div class="card"><div class="big-emoji">📊</div><h2>Ställning</h2>${rankLine(s)}
        <p class="hint">Titta på storskärmen</p></div>`;

    case "end": {
      const medal = { 1: "🥇", 2: "🥈", 3: "🥉" }[s.rank] || "🏁";
      return `<div class="card"><div class="big-emoji">${medal}</div><h2>Quizet är slut!</h2>
        <p class="rankline">Du kom på plats <b>${s.rank}</b> av ${s.playerCount}<br>med <b>${fmt(s.score)} p</b></p>
        <p class="hint">Tack för att du var med!</p></div>
        <button class="btn secondary" id="leave">Gå med i ett annat spel</button>`;
    }
  }
  return "";
}

function bind(s) {
  view.querySelectorAll(".answers button").forEach((b) =>
    b.addEventListener("click", () => answer({ choice: Number(b.dataset.i) })),
  );
  $("#leave")?.addEventListener("click", () => {
    store.clear(pin);
    localStorage.removeItem("livequiz-player-last");
    pin = null;
    history.replaceState(null, "", "/");
    showJoin();
  });
  const form = $("#text-form");
  if (form) {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = $("#text-input").value.trim();
      if (text) answer({ text });
    });
  }
}

function tick() {
  const tb = $("#tb");
  if (tb) tb.style.width = `${timer.fraction * 100}%`;
  const ts = $("#ts");
  if (ts) ts.textContent = timer.seconds;
}
setInterval(tick, 200);

// Håll skärmen tänd under quizet (stöds i de flesta moderna mobilwebbläsare).
async function keepAwake() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    }
  } catch {
    /* stöds inte eller nekades */
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && conn) keepAwake();
});

// ---------- Start ----------

const params = new URLSearchParams(location.search);
const startPin = params.get("pin")?.replace(/\D/g, "") || localStorage.getItem("livequiz-player-last");
if (startPin && store.get(startPin)) {
  start(startPin); // återanslut automatiskt med sparad identitet
} else {
  pin = params.get("pin")?.replace(/\D/g, "") || null;
  showJoin();
}
