import { connect, esc, LETTERS, fmt, Countdown, api, SERVER } from "./net.js";
import { sceneHtml, initVisuals } from "./scenes.js";

const $ = (s) => document.querySelector(s);
const HOST_KEY = "livequiz-host";
const audio = $("#audio");
const timer = new Countdown();
initVisuals(audio, $("#host"));

/** Lokala filer som värden valt: filnamn → objekt-URL. */
const localFiles = new Map();
/** Ljud från servern hämtas i förväg som blob, så att uppspelning och spolning fungerar direkt. */
const blobCache = new Map();
/** Finns filen i public/media på servern? */
const serverHas = new Map();

let conn = null;
let state = null;
let stageKey = "";
let audioKey = null;
let playToken = 0;
let stopTimer = null;
let muted = false;
let blobBlocked = false;
let mediaList = [];
const chipIds = new Set();

// ================= Media =================

const isUrl = (s) => /^(https?:|data:|blob:)/i.test(s);
const basename = (s) => s.split(/[\\/]/).pop();

function resolve(name) {
  if (!name) return null;
  if (isUrl(name)) return name;
  if (localFiles.has(name)) return localFiles.get(name);
  if (localFiles.has(basename(name))) return localFiles.get(basename(name));
  return "media/" + name.split("/").map(encodeURIComponent).join("/");
}

function audioSrc(name) {
  const url = resolve(name);
  if (!url.startsWith("media/")) return Promise.resolve(url);
  if (!blobCache.has(url)) {
    blobCache.set(
      url,
      fetch(url)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status))))
        .then((b) => URL.createObjectURL(b))
        .catch(() => {
          blobCache.delete(url);
          return url;
        }),
    );
  }
  return blobCache.get(url);
}

function preload(item) {
  if (!item) return;
  if (item.image) new Image().src = resolve(item.image);
  if (item.audio) audioSrc(item.audio.src);
}

function addLocalFiles(files) {
  for (const f of files) {
    if (!/^(audio|image|video)\//.test(f.type) && !/\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|png|jpe?g|gif|webp|svg|avif)$/i.test(f.name)) continue;
    const url = URL.createObjectURL(f);
    localFiles.set(f.name, url);
    if (f.webkitRelativePath) {
      // "mapp/undermapp/fil.mp3" → även "undermapp/fil.mp3" så att sökvägar i quizet matchar.
      const rel = f.webkitRelativePath.split("/").slice(1).join("/");
      if (rel) localFiles.set(rel, url);
    }
  }
  document.querySelectorAll(".media-summary").forEach(
    (el) => (el.textContent = `${new Set(localFiles.values()).size} lokala mediefiler valda.`),
  );
  renderMediaPanel();
}

document.addEventListener("change", (e) => {
  if (e.target.classList?.contains("media-input")) {
    addLocalFiles(e.target.files);
    e.target.value = "";
  }
});

async function checkServer(name) {
  if (!serverHas.has(name)) {
    serverHas.set(
      name,
      fetch(resolve(name), { method: "HEAD" })
        .then((r) => r.ok)
        .catch(() => false),
    );
  }
  return serverHas.get(name);
}

async function renderMediaPanel(open) {
  const panel = $("#media-panel");
  if (!state) return;
  const rows = await Promise.all(
    mediaList.map(async (name) => {
      if (localFiles.has(name) || localFiles.has(basename(name))) return { name, ok: true, where: "lokal fil" };
      if (isUrl(name)) return { name, ok: true, where: "extern länk" };
      const ok = await checkServer(name);
      return { name, ok, where: ok ? "på servern" : "saknas" };
    }),
  );
  const missing = rows.filter((r) => !r.ok).length;
  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:1rem;align-items:center">
      <b>Mediefiler ${missing ? `<span class="missing">(${missing} saknas)</span>` : `<span class="ok">✓ allt hittat</span>`}</b>
      <button class="btn secondary small" id="media-close">Stäng</button>
    </div>
    ${rows.length ? `<ul>${rows.map((r) => `<li><span class="${r.ok ? "ok" : "missing"}">${r.ok ? "✓" : "✗"}</span><span>${esc(r.name)} <span class="muted">– ${r.where}</span></span></li>`).join("")}</ul>` : `<p class="muted">Quizet använder inga mediefiler.</p>`}
    <div style="display:flex;gap:.5rem;flex-wrap:wrap">
      <label class="btn secondary small">Välj mapp…<input type="file" class="media-input" webkitdirectory multiple hidden></label>
      <label class="btn secondary small">Välj filer…<input type="file" class="media-input" multiple accept="audio/*,image/*,video/*" hidden></label>
    </div>`;
  $("#media-close").onclick = () => panel.classList.add("hidden");
  if (open === true || (open === undefined && missing && state.phase === "lobby" && !panel.dataset.shown)) {
    panel.classList.remove("hidden");
    panel.dataset.shown = "1";
  }
}

// ================= Ljud =================

// Webbläsare kräver ett klick innan ljud får spelas. Vi "låser upp" ljudet vid första klicket.
const SILENCE = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQQAAAAAAAAA";
function unlockAudio() {
  if (audio.dataset.unlocked) return;
  audio.dataset.unlocked = "1";
  audio.src = SILENCE;
  audio.play().catch(() => {});
}
document.addEventListener("pointerdown", unlockAudio, { once: true });
document.addEventListener("keydown", unlockAudio, { once: true });

const setEq = (on) => document.querySelectorAll(".eq").forEach((e) => e.classList.toggle("playing", on));
audio.addEventListener("playing", () => setEq(true));
audio.addEventListener("pause", () => setEq(false));
audio.addEventListener("ended", () => setEq(false));

function stopAudio() {
  playToken++;
  clearTimeout(stopTimer);
  audio.pause();
}

async function playAudio(spec) {
  stopAudio();
  const token = playToken;
  const direct = resolve(spec.src);
  let src = blobBlocked ? direct : await audioSrc(spec.src);
  if (token !== playToken) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    audio.src = src;
    audio.volume = spec.volume ?? 1;
    audio.muted = muted;
    if (spec.start) {
      await new Promise((res) => {
        if (audio.readyState >= 1) return res();
        audio.addEventListener("loadedmetadata", res, { once: true });
        audio.addEventListener("error", res, { once: true });
      });
      if (token !== playToken) return;
      if (!audio.error) audio.currentTime = spec.start;
    }
    try {
      await audio.play();
      break;
    } catch (e) {
      // Vissa webbhotell förbjuder ljud från blob:-adresser. Spela då filen direkt i stället.
      if (attempt === 0 && src.startsWith("blob:") && direct !== src && e?.name !== "NotAllowedError") {
        blobBlocked = true;
        src = direct;
        continue;
      }
      flash($("#replay-btn"));
      return;
    }
  }
  if (spec.duration) stopTimer = setTimeout(() => fadeOut(token), spec.duration * 1000);
}

function fadeOut(token) {
  const start = audio.volume;
  let step = 0;
  const iv = setInterval(() => {
    if (token !== playToken) return clearInterval(iv);
    step++;
    audio.volume = Math.max(0, start * (1 - step / 12));
    if (step >= 12) {
      clearInterval(iv);
      audio.pause();
    }
  }, 100);
}

// ---------- Bakgrundsmusik och slutmusik (settings.backgroundMusic / settings.endMusic) ----------

const bgAudio = new Audio();
bgAudio.loop = true;
bgAudio.preload = "auto";
const endAudio = new Audio();
endAudio.preload = "auto";
let bgSrcName = null;
let bgFadeTimer = null;
let endKey = null;

/** Tonar en ljudspelare mot en volym; pausar den när den når noll. */
function fadeTo(el, target, ms, done) {
  clearInterval(el._fade);
  const start = el.volume;
  const steps = Math.max(1, Math.round(ms / 50));
  let i = 0;
  el._fade = setInterval(() => {
    i++;
    el.volume = Math.max(0, Math.min(1, start + ((target - start) * i) / steps));
    if (i >= steps) {
      clearInterval(el._fade);
      if (target === 0) el.pause();
      done?.();
    }
  }, 50);
}

async function loadInto(el, name) {
  const direct = resolve(name);
  el.src = blobBlocked ? direct : await audioSrc(name);
  el.onerror = () => {
    // Webbhotell som förbjuder blob:-adresser: spela filen direkt.
    if (el.src.startsWith("blob:") && direct !== el.src) {
      blobBlocked = true;
      el.src = direct;
    }
  };
}

let bgToken = 0;
/** Var den gemensamma bakgrundslåten slutade, så att den kan fortsätta där nästa gång. */
let sharedPos = 0;

/**
 * Spelar bakgrundsmusik. En låt som hör till en viss fråga börjar från början (eller "start"),
 * den gemensamma låten (settings.backgroundMusic) fortsätter där den slutade.
 */
let bgWant = null;
async function setBackground(on, spec, shared) {
  // Värdsidan får en ny vy vid varje svar; gör bara något när önskad låt faktiskt ändras.
  const want = on && spec ? `${spec.src}|${spec.volume}` : null;
  if (want === bgWant) return;
  bgWant = want;
  const token = ++bgToken;
  if (!on || !spec) {
    if (!bgAudio.paused) fadeTo(bgAudio, 0, 900, () => bgSrcName === sharedName && (sharedPos = bgAudio.currentTime));
    return;
  }
  const name = spec.src;
  if (bgSrcName !== name) {
    // Byt låt: tona snabbt ut den gamla först.
    if (!bgAudio.paused) await new Promise((res) => fadeTo(bgAudio, 0, 400, res));
    if (token !== bgToken) return;
    if (bgSrcName === sharedName) sharedPos = bgAudio.currentTime;
    bgSrcName = name;
    await loadInto(bgAudio, name);
    if (token !== bgToken) return;
    await new Promise((res) => {
      if (bgAudio.readyState >= 1) return res();
      bgAudio.addEventListener("loadedmetadata", res, { once: true });
      bgAudio.addEventListener("error", res, { once: true });
    });
    if (token !== bgToken) return;
    try {
      bgAudio.currentTime = shared && sharedPos ? sharedPos : spec.start || 0;
    } catch {
      /* ignorera */
    }
  }
  bgAudio.muted = muted;
  if (bgAudio.paused) {
    bgAudio.volume = 0;
    bgAudio.play().catch(() => {});
  }
  fadeTo(bgAudio, spec.volume ?? 0.35, 1200);
}
let sharedName = null;

async function playEndMusic(spec) {
  await loadInto(endAudio, spec.src);
  endAudio.volume = spec.volume ?? 1;
  endAudio.muted = muted;
  if (spec.start) endAudio.currentTime = spec.start;
  endAudio.play().catch(() => flash($("#replay-btn")));
}

function handleMusic(s) {
  const st = s.settings || {};
  const item = s.item;
  // Bakgrundsmusik medan man läser och svarar, men bara på frågor utan eget ljud.
  // Frågans egen låt (item.music) eller den gemensamma (settings.backgroundMusic).
  const spec = item?.music || st.backgroundMusic;
  sharedName = st.backgroundMusic?.src ?? null;
  const bgOn = !!spec && ["intro", "question"].includes(s.phase) && item && item.type !== "slide" && !item.audio;
  setBackground(bgOn, spec, !item?.music);

  const key = s.phase === "end" ? `end:${s.pin}` : null;
  if (key && key !== endKey && st.endMusic) {
    endKey = key;
    playEndMusic(st.endMusic);
  } else if (!key && endKey) {
    endKey = null;
    endAudio.pause();
  }
}

function handleAudio(s) {
  handleMusic(s);
  const item = s.item;
  const a = item?.audio;
  const active = a && (item.type === "slide" ? s.phase === "slide" : s.phase === "question" || s.phase === "reveal");
  const key = active ? `${s.index}` : null;
  if (key === audioKey) return;
  audioKey = key;
  stopAudio();
  // Starta automatiskt när frågan öppnar (inte om sidan laddas om mitt i facit).
  if (active && s.phase !== "reveal") playAudio(a);
}

function flash(el) {
  el.animate([{ transform: "scale(1)" }, { transform: "scale(1.15)" }, { transform: "scale(1)" }], { duration: 500, iterations: 3 });
}

// ================= Startsida =================

async function initSetup() {
  const select = $("#quiz-select");
  select.innerHTML = `<option value="">Hämtar quizlistan…</option>`;
  try {
    const res = await fetch(api("/api/config"));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cfg = await res.json();
    $("#pw-field").classList.toggle("hidden", !cfg.passwordRequired);
    // Visa ditt eget quiz först och exempelquizet sist.
    const quizzes = [...cfg.quizzes].sort((a, b) => (a.id === "example") - (b.id === "example") || a.title.localeCompare(b.title, "sv"));
    $("#quiz-select").innerHTML = quizzes
      .map(
        (q) =>
          `<option value="${esc(q.id)}">${esc(q.title)} – ${q.errors ? "⚠ innehåller fel" : `${q.questions} frågor`} (${esc(q.id)}.json)</option>`,
      )
      .join("");
    if (!quizzes.length) select.innerHTML = `<option value="">Inga quiz hittades i quiz-mappen</option>`;
  } catch (e) {
    // Visa felet i stället för en tom lista, så att det går att förstå vad som hänt.
    select.innerHTML = `<option value="">⚠ Kunde inte hämta quizlistan (${esc(e.message || "nätverksfel")}). Ladda om sidan.</option>`;
    if (SERVER) {
      // Sidorna ligger på en annan server än spelet (t.ex. ett webbhotell).
      showCreateError(
        `Kunde inte ansluta till quizservern ${SERVER}. Kontrollera att adressen i config.js stämmer och att den nya versionen är publicerad på Cloudflare. ` +
          "Om webbläsarens konsol (F12) nämner Content Security Policy blockerar webbhotellet anslutningen: kontrollera att filen .htaccess är uppladdad.",
      );
    }
  }
  const saved = JSON.parse(localStorage.getItem(HOST_KEY) || "null");
  if (saved?.pin) {
    $("#resume-pin").textContent = saved.pin;
    $("#resume-card").classList.remove("hidden");
  }
  $("#resume-btn").onclick = () => startHost(saved.pin, saved.key);
  $("#forget-btn").onclick = () => {
    localStorage.removeItem(HOST_KEY);
    $("#resume-card").classList.add("hidden");
  };
  const syncSrc = () => {
    const src = document.querySelector("input[name=src]:checked").value;
    $("#quiz-file").classList.toggle("hidden", src !== "file");
    $("#quiz-select").classList.toggle("hidden", src !== "repo");
  };
  document.querySelectorAll("input[name=src]").forEach((r) => r.addEventListener("change", syncSrc));
  syncSrc();
  $("#create-form").addEventListener("submit", createGame);
}

function showCreateError(msg, details) {
  const el = $("#create-error");
  el.innerHTML = esc(msg) + (details?.length ? `<ul>${details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : "");
  el.classList.remove("hidden");
}

async function createGame(e) {
  e.preventDefault();
  $("#create-error").classList.add("hidden");
  let quiz;
  const quizId = $("#quiz-select").value;
  if (document.querySelector("input[name=src]:checked").value === "file") {
    const file = $("#quiz-file").files[0];
    if (!file) return showCreateError("Välj en quizfil att ladda upp.");
    try {
      quiz = JSON.parse(await file.text());
    } catch (err) {
      return showCreateError(`Quizfilen är inte giltig JSON: ${err.message}`);
    }
  }
  $("#create-btn").disabled = true;
  try {
    const res = await fetch(api("/api/create"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: $("#pw").value, quiz, quizId }),
    });
    const data = await res.json();
    if (!res.ok) return showCreateError(data.error || "Något gick fel.", data.details);
    localStorage.setItem(HOST_KEY, JSON.stringify({ pin: data.pin, key: data.hostKey }));
    startHost(data.pin, data.hostKey);
  } catch {
    showCreateError("Kunde inte nå servern.");
  } finally {
    $("#create-btn").disabled = false;
  }
}

// ================= Storskärm =================

function startHost(pin, key) {
  $("#setup").classList.add("hidden");
  $("#host").classList.remove("hidden");
  conn = connect({
    pin,
    role: "host",
    onOpen: () => conn.send({ t: "host", key }),
    onMessage,
    onStatus: (s) => $("#status").classList.toggle("hidden", s !== "offline"),
  });
}

function backToSetup(message) {
  conn?.stop();
  conn = null;
  state = null;
  stopAudio();
  localStorage.removeItem(HOST_KEY);
  $("#host").classList.add("hidden");
  $("#setup").classList.remove("hidden");
  $("#resume-card").classList.add("hidden");
  showCreateError(message);
}

function onMessage(m) {
  if (m.t === "state") {
    state = m;
    render();
  } else if (m.t === "error" && (m.code === "auth" || m.code === "nogame")) {
    backToSetup(m.code === "nogame" ? "Spelet finns inte längre. Skapa ett nytt." : "Värdnyckeln stämmer inte för det spelet.");
  }
}

const formatPin = (p) => `${p.slice(0, 3)} ${p.slice(3)}`;

const NEXT_LABEL = {
  question: "Nästa fråga ▶",
  slide: "Nästa ▶",
  open: "Starta frågan ▶",
  reveal: "Visa svar ▶",
  scoreboard: "Topplista ▶",
  end: "Slutresultat 🏆",
};

function render() {
  const s = state;
  timer.set(s.remainingMs, s.durationMs);
  if (s.media) mediaList = s.media;

  // Sidhuvud
  $("#h-left").textContent =
    s.questionNumber && ["intro", "question", "reveal"].includes(s.phase)
      ? `${s.title} · Fråga ${s.questionNumber} av ${s.questionCount}`
      : s.title;
  $("#h-players").textContent = `👥 ${s.connectedCount}${s.connectedCount !== s.playerCount ? ` / ${s.playerCount}` : ""}`;
  $("#h-pin").innerHTML = `PIN <b>${formatPin(s.pin)}</b>`;
  $("#h-pin").classList.toggle("hidden", s.phase === "lobby");

  // Kontroller
  const next = $("#next-btn");
  next.classList.toggle("hidden", !s.next);
  next.textContent = s.phase === "lobby" ? "▶ Starta quiz" : NEXT_LABEL[s.next] || "Nästa ▶";
  $("#skip-btn").classList.toggle("hidden", !["intro", "question"].includes(s.phase));
  $("#replay-btn").classList.toggle("hidden", !(s.item?.audio || (s.phase === "end" && s.settings?.endMusic)));
  $("#end-btn").classList.toggle("hidden", s.phase === "end" || s.phase === "lobby");

  // Scen
  const key = `${s.phase}:${s.index}`;
  if (key !== stageKey) {
    stageKey = key;
    chipIds.clear();
    $("#stage").innerHTML = stageHtml(s);
    if (s.phase === "lobby") {
      renderMediaPanel();
      loadQr(s.pin);
    }
    else $("#media-panel").classList.add("hidden");
    requestAnimationFrame(() => {
      document.querySelectorAll(".bar[data-w]").forEach((b) => (b.style.width = b.dataset.w));
    });
  }
  updateDynamic(s);
  handleAudio(s);
  preload(s.item);
  preload(s.nextItem);
  tick();
}

function pointsBadge(item) {
  if (!item || item.points === 1 || item.points === undefined) return "";
  if (item.points === 0) return "Inga poäng på den här frågan";
  if (item.points === 2) return "Dubbla poäng!";
  return `${item.points} × poäng!`;
}

const eqBlock = () =>
  `<div class="music"><div class="eq ${audio.paused ? "" : "playing"}"><i></i><i></i><i></i><i></i><i></i></div><span>🎵 Lyssna!</span></div>`;
/** Julscen medan låten spelas (se scenes.js), eller en enkel equalizer om scenen är avstängd. */
/**
 * QR-koden hämtas som text och läggs in direkt i sidan. Då räcker det att sidan får göra
 * anrop till servern; en bild från en annan server kan stoppas av webbhotellets säkerhetsregler.
 */
const qrCache = new Map();
async function loadQr(pin) {
  const url = `${api(`/api/qr/${pin}.svg`)}?base=${encodeURIComponent(joinBase())}`;
  try {
    if (!qrCache.has(url)) qrCache.set(url, await fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(r.status))));
    const box = $("#qr");
    if (box && /^<svg[\s>]/.test(qrCache.get(url).trim())) box.innerHTML = qrCache.get(url);
  } catch {
    const box = $("#qr");
    if (box) box.innerHTML = `<p style="color:#1b1640;text-align:center">Kunde inte hämta QR-koden.<br>Gå till adressen och skriv in PIN-koden.</p>`;
  }
}

/** Deltagarsidans adress: samma mapp som värdsidan, oavsett server eller webbhotell. */
const joinBase = () => new URL(".", location.href).href;
const joinAddress = () => joinBase().replace(/^https?:\/\//, "").replace(/\/$/, "");

const musicBlock = (item, index) => sceneHtml(item.audio.scene, index) || eqBlock();

function stageHtml(s) {
  const item = s.item;
  switch (s.phase) {
    case "lobby":
      return `
        <div class="lobby">
          <div class="join-info">
            <div>Gå till <span class="url">${esc(joinAddress())}</span></div>
            <div>och skriv in spelkoden</div>
            <div class="pin">${formatPin(s.pin)}</div>
            <div class="muted">…eller skanna QR-koden med mobilkameran</div>
          </div>
          <div class="qr" id="qr" role="img" aria-label="QR-kod till spelet"></div>
        </div>
        <div class="players-area" style="max-height:34vh">
          <div class="players-head" id="lobby-count"></div>
          <div class="chips" id="chips"></div>
        </div>`;

    case "slide":
      // En slide med bara en bild (ingen rubrik) visas i helskärm.
      if (item.image && !item.title)
        return `<div class="full-image"><img src="${esc(resolve(item.image))}" alt="">${item.audio ? eqBlock() : ""}</div>`;
      return `<div class="center-stage">
        <h1>${esc(item.title)}</h1>
        ${item.text ? `<p>${esc(item.text)}</p>` : ""}
        ${item.image ? `<img src="${esc(resolve(item.image))}" alt="">` : ""}
        ${item.audio ? musicBlock(item, s.index) : ""}
      </div>`;

    case "intro":
      return `<div class="center-stage">
        <div class="kicker">Fråga ${s.questionNumber} av ${s.questionCount}</div>
        <h1 style="font-size:clamp(28px,4.5vw,80px)">${esc(item.question)}</h1>
        ${pointsBadge(item) ? `<p style="color:var(--accent)">${pointsBadge(item)}</p>` : ""}
        <div class="readbar"><div id="readbar"></div></div>
      </div>`;

    case "question":
    case "reveal": {
      const revealed = s.phase === "reveal";
      const r = s.reveal || {};
      const hasMedia = !!(item.image || item.audio);
      const media = [item.image ? `<img src="${esc(resolve(item.image))}" alt="">` : "", item.audio ? musicBlock(item, s.index) : ""].join("");
      const badge = pointsBadge(item) ? `<div class="badge">${pointsBadge(item)}</div>` : "";
      const typeHint = item.type === "text" && !revealed ? `<div class="type-hint">✍️ Skriv ditt svar på mobilen</div>` : "";

      let bottom = "";
      if (item.type === "choice") {
        const max = Math.max(1, ...(r.counts || [1]));
        bottom = `<div class="options ${revealed ? "revealed" : ""}">${item.options
          .map((o, i) => {
            const right = item.correct.includes(i);
            const cls = revealed ? (right ? "right" : "wrong") : "";
            const count = revealed ? r.counts[i] : null;
            return `<div class="opt ${cls}" data-i="${i}">
              ${revealed ? `<div class="bar" data-w="${(count / max) * 100}%"></div>` : ""}
              <span class="letter">${LETTERS[i]}</span><span class="label">${esc(o)}</span>
              ${revealed ? `<span class="count">${count}</span>${right ? `<span class="check">✓</span>` : ""}` : ""}
            </div>`;
          })
          .join("")}</div>`;
      } else if (revealed) {
        bottom = `<div class="reveal-text">Rätt svar: <span class="answer">${esc(item.accept[0])}</span></div>`;
      }

      const main = hasMedia
        ? `<div class="q-text">${esc(item.question)}${badge}</div><div class="q-media">${media}</div>${typeHint}`
        : `<div class="q-center"><div class="q-text big">${esc(item.question)}${badge}</div>${typeHint}</div>`;
      const side = revealed
        ? `<div class="answered-count"><b>${r.correct}</b>rätt av ${r.answered}</div>`
        : `<div class="timer" id="timer"><span id="timer-s"></span></div>
           <div class="answered-count"><b id="answered-n">0</b><span id="answered-of">svar</span></div>`;
      return `<div class="q-layout"><div class="q-main">${main}</div><div class="q-side">${side}</div></div>${bottom}`;
    }

    case "scoreboard":
      return `<div class="board"><h1>Topplista</h1><ol>${(s.leaderboard || [])
        .map(
          (p, i) => `<li style="animation-delay:${i * 0.08}s"><span class="rank">${p.rank}.</span><span>${esc(p.name)}</span>
          <span class="delta ${p.lastPoints ? "" : "zero"}">+${fmt(p.lastPoints)}</span><span>${fmt(p.score)}</span></li>`,
        )
        .join("")}</ol></div>`;

    case "end": {
      const lb = s.leaderboard || [];
      const step = (p, cls) =>
        p
          ? `<div class="step ${cls}"><div class="name">${esc(p.name)}</div><div class="pts">${fmt(p.score)} p</div><div class="block">${p.rank}</div></div>`
          : "";
      return `<div class="board">
        <h1>Slutresultat 🏆</h1>
        <div class="podium">${step(lb[1], "p2")}${step(lb[0], "p1")}${step(lb[2], "p3")}</div>
        <div class="rest">${lb
          .slice(3, 15)
          .map((p) => `<div><span style="color:var(--accent)">${p.rank}.</span> ${esc(p.name)} <span class="muted">${fmt(p.score)} p</span></div>`)
          .join("")}</div>
        <div style="display:flex;gap:.6rem;margin-top:2vh">
          <button class="btn secondary small" id="csv-btn">⬇ Ladda ner resultat (CSV)</button>
          <button class="btn secondary small" id="new-btn">Nytt spel</button>
        </div>
      </div>`;
    }
  }
  return "";
}

function updateDynamic(s) {
  if (s.phase === "lobby") {
    $("#lobby-count").textContent = s.playerCount
      ? `${s.playerCount} ${s.playerCount === 1 ? "deltagare" : "deltagare"} har gått med`
      : "Väntar på deltagare…";
    const chips = $("#chips");
    const ids = new Set(s.players.map((p) => p.id));
    for (const el of [...chips.children]) {
      if (!ids.has(el.dataset.id)) {
        el.remove();
        chipIds.delete(el.dataset.id);
      }
    }
    for (const p of s.players) {
      let el = chips.querySelector(`[data-id="${CSS.escape(p.id)}"]`);
      if (!el) {
        el = document.createElement("button");
        el.dataset.id = p.id;
        el.textContent = p.name;
        el.title = "Klicka för att ta bort";
        el.onclick = () => {
          if (confirm(`Ta bort ”${p.name}” från spelet?`)) conn.send({ t: "kick", id: p.id });
        };
        chips.appendChild(el);
        chipIds.add(p.id);
      }
      el.classList.toggle("off", !p.connected);
    }
  }
  const n = $("#answered-n");
  if (n) {
    n.textContent = s.answeredCount;
    $("#answered-of").textContent = `svar av ${s.connectedCount}`;
  }
  const csv = $("#csv-btn");
  if (csv) csv.onclick = () => downloadCsv(s);
  const nb = $("#new-btn");
  if (nb)
    nb.onclick = () => {
      if (!confirm("Lämna det här spelet och skapa ett nytt?")) return;
      localStorage.removeItem(HOST_KEY);
      location.reload();
    };
}

function downloadCsv(s) {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [["Placering", "Namn", "Poäng", "Antal rätt"], ...s.leaderboard.map((p) => [p.rank, p.name, p.score, p.correct])];
  const csv = "﻿" + rows.map((r) => r.map(q).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `${s.title.replace(/[^\p{L}\p{N}]+/gu, "-")}-resultat.csv`;
  a.click();
}

function tick() {
  const t = $("#timer");
  if (t) {
    t.style.setProperty("--p", `${timer.fraction * 100}%`);
    $("#timer-s").textContent = timer.seconds;
    t.style.color = timer.seconds <= 5 && timer.remaining > 0 ? "var(--bad)" : "";
  }
  const rb = $("#readbar");
  if (rb) rb.style.width = `${(1 - timer.fraction) * 100}%`;
}
setInterval(tick, 100);

// ================= Kontroller =================

const sendNext = () => state?.next && conn?.send({ t: "next", phase: state.phase, index: state.index });
const sendSkip = () => conn?.send({ t: "skip" });
const replay = () => {
  if (state?.phase === "end" && state.settings?.endMusic) return playEndMusic(state.settings.endMusic);
  if (state?.item?.audio) playAudio(state.item.audio);
};
const toggleFs = () =>
  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {});
const toggleMute = () => {
  muted = !muted;
  audio.muted = muted;
  bgAudio.muted = endAudio.muted = muted;
  $("#mute-btn").textContent = muted ? "🔇 Ljud av" : "🔊 Ljud på";
};

$("#next-btn").onclick = sendNext;
$("#skip-btn").onclick = sendSkip;
$("#replay-btn").onclick = replay;
$("#mute-btn").onclick = toggleMute;
$("#fs-btn").onclick = toggleFs;
$("#media-btn").onclick = () => {
  const p = $("#media-panel");
  if (p.classList.contains("hidden")) renderMediaPanel(true);
  else p.classList.add("hidden");
};
$("#end-btn").onclick = () => {
  if (confirm("Avsluta quizet nu och visa slutresultatet?")) conn?.send({ t: "end" });
};
document.addEventListener("fullscreenchange", () =>
  $("#host").classList.toggle("presenting", !!document.fullscreenElement),
);

document.addEventListener("keydown", (e) => {
  if (!conn || e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
  // Presentationsfjärrkontroller skickar oftast PageDown / högerpil.
  if ([" ", "Enter", "ArrowRight", "PageDown"].includes(e.key)) {
    e.preventDefault();
    if (e.repeat) return;
    if (document.activeElement?.tagName === "BUTTON") document.activeElement.blur();
    sendNext();
  } else if (e.key === "s" || e.key === "S") sendSkip();
  else if (e.key === "r" || e.key === "R") replay();
  else if (e.key === "m" || e.key === "M") toggleMute();
  else if (e.key === "f" || e.key === "F") toggleFs();
});

initSetup();
