// Lasttest: simulerar många deltagare som svarar på frågor.
//
//   Kör ett helt testspel automatiskt (skapar spel, spelar som värd, kontrollerar resultatet):
//     npm run loadtest -- --url http://localhost:8787 --players 100
//
//   Låt botar gå med i ett spel som du själv styr från värdsidan:
//     npm run loadtest -- --url https://livequiz.<konto>.workers.dev --pin 123456 --players 100
//   (generalrepetition: rapporterar varje fråga och avslutar när spelet når slutskärmen)
//
// Flaggor: --password <värdlösenord>  --questions <antal>  --time <sekunder per fråga>
//          --transport sse   (testa reserven med Server-Sent Events + POST i stället för WebSocket)

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]?.startsWith("--") ? true : (all[i + 1] ?? true)]);
    return acc;
  }, []),
);
const BASE = String(args.url || "http://localhost:8787").replace(/\/$/, "");
const PLAYERS = Number(args.players || 100);
const QUESTIONS = Number(args.questions || 5);
const TIME = Number(args.time || 6);
const WS_BASE = BASE.replace(/^http/, "ws");
const TRANSPORT = args.transport === "sse" ? "sse" : "ws";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const latencies = [];

function syntheticQuiz() {
  const questions = [{ type: "slide", title: "Lasttest" }];
  for (let i = 0; i < QUESTIONS; i++) {
    questions.push(
      i % 3 === 2
        ? { type: "text", question: `Fritextfråga ${i + 1}: skriv ABBA`, accept: ["ABBA"], time: TIME }
        : { type: "choice", question: `Fråga ${i + 1}`, options: ["A", "B", "C", "D"], answer: "B", time: TIME },
    );
  }
  return { title: "Lasttest", settings: { readTime: 1, scoreboardEvery: 2 }, questions };
}

/** Samma gränssnitt som en WebSocket (send, close, "message"-händelser), men över SSE + POST. */
async function openSse(pin, role) {
  const cid = crypto.randomUUID().replace(/-/g, "");
  const ctrl = new AbortController();
  const res = await fetch(`${BASE}/sse/${pin}?role=${role}&cid=${cid}`, { signal: ctrl.signal });
  if (!res.ok) throw new Error(`SSE-fel ${res.status} (${role})`);
  const target = new EventTarget();
  (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith("event:")) continue; // ping / close
          const data = block.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          if (data) target.dispatchEvent(new MessageEvent("message", { data }));
        }
      }
    } catch {
      /* avbruten */
    }
  })();
  return {
    addEventListener: (...a) => target.addEventListener(...a),
    send: (text) =>
      fetch(`${BASE}/send/${pin}?cid=${cid}`, { method: "POST", headers: { "content-type": "text/plain;charset=UTF-8" }, body: text })
        .then((r) => r.status !== 204 && console.error(`POST ${r.status}`))
        .catch((e) => console.error("POST-fel", e.message)),
    close: () => ctrl.abort(),
  };
}

function openSocket(pin, role) {
  if (TRANSPORT === "sse") return openSse(pin, role);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws/${pin}?role=${role}`);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", (e) => reject(new Error(`WebSocket-fel (${role})`)), { once: true });
  });
}

class Bot {
  constructor(pin, n) {
    this.pin = pin;
    this.name = `Bot ${String(n).padStart(3, "0")}`;
    this.skill = Math.random(); // hur ofta boten svarar rätt
    this.answered = new Set();
    this.state = null;
  }
  async start() {
    this.ws = await openSocket(this.pin, "player");
    this.ws.addEventListener("message", (e) => this.onMessage(JSON.parse(e.data)));
    this.ws.send(JSON.stringify({ t: "join", name: this.name }));
  }
  onMessage(m) {
    if (m.t === "error") console.error(`${this.name}: ${m.message}`);
    if (m.t !== "state") return;
    this.state = m;
    if (m.phase === "question" && !m.answered && !this.answered.has(m.index)) {
      this.answered.add(m.index);
      const delay = 300 + Math.random() * Math.min(m.remainingMs * 0.8, 5000);
      setTimeout(() => {
        const right = Math.random() < this.skill;
        const payload =
          m.question.type === "choice"
            ? { choice: right ? 1 % (m.question.options?.length || 4) : Math.floor(Math.random() * (m.question.options?.length || 4)) }
            : { text: right ? (Math.random() < 0.5 ? "abba" : "Abbba") : "Roxette" };
        this.sentAt = performance.now();
        this.ws.send(JSON.stringify({ t: "answer", index: m.index, ...payload }));
      }, delay);
    }
    if (m.phase === "question" && m.answered) (this.acked ??= new Set()).add(m.index);
    if (m.phase === "question" && m.answered && this.sentAt) {
      latencies.push(performance.now() - this.sentAt);
      this.sentAt = null;
    }
  }
}

async function main() {
  let pin = args.pin && String(args.pin);
  let host;
  let hostState = null;

  if (!pin) {
    const res = await fetch(`${BASE}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: args.password, quiz: syntheticQuiz() }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`Kunde inte skapa spel: ${JSON.stringify(data)}`);
    pin = data.pin;
    console.log(`Skapade testspel ${pin}`);
    host = await openSocket(pin, "host");
    host.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "state") hostState = m;
    });
    host.send(JSON.stringify({ t: "host", key: data.hostKey }));
  }

  const t0 = performance.now();
  const bots = Array.from({ length: PLAYERS }, (_, i) => new Bot(pin, i + 1));
  // Anslut i omgångar om 20, ungefär som när en sal full av folk skannar QR-koden.
  for (let i = 0; i < bots.length; i += 20) await Promise.all(bots.slice(i, i + 20).map((b) => b.start()));
  console.log(`${PLAYERS} botar anslutna via ${TRANSPORT === "sse" ? "SSE + POST" : "WebSocket"} på ${Math.round(performance.now() - t0)} ms`);

  if (!host) return followHostedGame(bots);

  await sleep(1000);
  if (hostState?.playerCount !== PLAYERS) throw new Error(`Värden ser ${hostState?.playerCount} spelare, väntade ${PLAYERS}`);

  // Spela som värd: tryck "nästa" när det behövs, vänta på timers annars.
  const deadline = Date.now() + (QUESTIONS * (TIME + 5) + 60) * 1000;
  let lastKey = "";
  const phasesSeen = [];
  while (hostState.phase !== "end") {
    if (Date.now() > deadline) throw new Error(`Spelet fastnade i fasen ${hostState.phase}`);
    const key = `${hostState.phase}:${hostState.index}`;
    if (key !== lastKey) {
      lastKey = key;
      phasesSeen.push(key);
      if (hostState.phase === "reveal") {
        const r = hostState.reveal;
        console.log(`  Fråga ${hostState.questionNumber}: ${r.answered}/${PLAYERS} svarade, ${r.correct} rätt`);
        if (r.answered !== PLAYERS) console.warn(`  ! bara ${r.answered} svar registrerades`);
      }
      if (["lobby", "slide", "reveal", "scoreboard"].includes(hostState.phase)) {
        await sleep(400);
        host.send(JSON.stringify({ t: "next", phase: hostState.phase, index: hostState.index }));
      }
    }
    await sleep(50);
  }

  const lb = hostState.leaderboard;
  console.log(`\nSlutresultat (topp 5 av ${lb.length}):`);
  for (const p of lb.slice(0, 5)) console.log(`  ${p.rank}. ${p.name}  ${p.score} p  (${p.correct} rätt)`);

  const botScores = bots.map((b) => b.state?.score).filter((s) => s !== undefined);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  if (sum(botScores) !== sum(lb.map((p) => p.score))) throw new Error("Botarnas poäng stämmer inte med topplistan!");
  if (lb.length !== PLAYERS) throw new Error(`Topplistan har ${lb.length} spelare`);
  if (!bots.every((b) => b.state?.phase === "end")) throw new Error("Alla botar fick inte slutskärmen");

  latencies.sort((a, b) => a - b);
  const pct = (p) => Math.round(latencies[Math.floor((latencies.length - 1) * p)] ?? 0);
  console.log(`\nSvarstid server→bekräftelse: median ${pct(0.5)} ms, 95:e percentil ${pct(0.95)} ms, max ${pct(1)} ms`);
  console.log(`Faser: ${phasesSeen.join(" → ")}`);
  console.log("✓ Lasttestet gick igenom");
  for (const b of bots) b.ws.close();
  host.close();
}

/**
 * Generalrepetition: värden styr spelet från värdsidan, botarna spelar med.
 * Skriver ut hur många svar som bekräftades på varje fråga och avslutar vid slutskärmen.
 */
async function followHostedGame(bots) {
  console.log("Botarna väntar i lobbyn. Styr spelet från värdsidan.");
  const limit = Date.now() + Number(args.minutes || 90) * 60_000;
  const reported = new Set();
  let lastLatency = 0;
  let allOk = true;
  while (Date.now() < limit) {
    await sleep(250);
    // En fråga är klar när botarna har lämnat frågefasen för den.
    for (const b of bots) {
      const s = b.state;
      if (s?.phase === "question") (b.seenQ ??= new Set()).add(s.index);
      if (!s || s.phase === "question" || !b.seenQ?.has(s.index) || reported.has(s.index)) continue;
      reported.add(s.index);
      setTimeout(() => {
        const idx = s.index;
        const asked = bots.filter((x) => x.answered.has(idx)).length;
        const saw = bots.filter((x) => x.seenQ?.has(idx)).length;
        const acked = bots.filter((x) => x.acked?.has(idx)).length;
        const lat = latencies.slice(lastLatency).sort((a, c) => a - c);
        lastLatency = latencies.length;
        const med = Math.round(lat[Math.floor((lat.length - 1) / 2)] ?? 0);
        const max = Math.round(lat.at(-1) ?? 0);
        const ok = acked === bots.length;
        if (!ok) allOk = false;
        console.log(`  ${ok ? "✓" : "!"} Fråga ${s.questionNumber ?? idx}: ${acked}/${bots.length} svar bekräftade (${asked} skickade, ${saw} såg frågan), svarstid median ${med} ms, max ${max} ms`);
      }, 1500);
    }
    if (bots.every((b) => b.state?.phase === "end")) {
      await sleep(1800);
      const connected = bots.filter((b) => b.state).length;
      console.log(`\nAlla ${connected} botar fick slutskärmen.`);
      latencies.sort((a, b) => a - b);
      const pct = (p) => Math.round(latencies[Math.floor((latencies.length - 1) * p)] ?? 0);
      console.log(`Svarstid totalt: median ${pct(0.5)} ms, 95:e percentil ${pct(0.95)} ms, max ${pct(1)} ms`);
      console.log(allOk ? "✓ Generalrepetitionen gick igenom" : "! Några svar bekräftades inte, se ovan");
      for (const b of bots) b.ws.close();
      return;
    }
  }
  console.log("Tiden tog slut innan spelet var klart.");
  for (const b of bots) b.ws.close();
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});
