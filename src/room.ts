import { DurableObject } from "cloudflare:workers";
import {
  isTextCorrect,
  mediaFiles,
  scoreFor,
  type Question,
  type Quiz,
  type QuizItem,
} from "./quiz.ts";

// Ett spelrum = en Durable Object, adresserad med spelets PIN.
// Alla telefoner och storskärmen är anslutna hit via WebSocket. Rummet använder
// Cloudflares "hibernation"-API: mellan meddelanden kan objektet sovas ner utan
// att anslutningarna bryts, och då läses tillståndet tillbaka från lagringen.

type Phase = "lobby" | "slide" | "intro" | "question" | "reveal" | "scoreboard" | "end";

interface Player {
  id: string;
  token: string;
  name: string;
  score: number;
  correctCount: number;
  lastPoints: number;
  lastCorrect: boolean | null;
  joinedAt: number;
}

interface Answer {
  choice?: number;
  text?: string;
  elapsedMs: number;
  correct: boolean;
  points: number;
}

interface GameState {
  pin: string;
  hostKey: string;
  createdAt: number;
  phase: Phase;
  /** Index i quiz.items, -1 i lobbyn. */
  index: number;
  /** Frågenummer (slides räknas inte), 0 i lobbyn. */
  questionNumber: number;
  phaseStartedAt: number;
  phaseEndsAt: number | null;
  players: Record<string, Player>;
  answers: Record<string, Answer>;
}

type NextStep =
  | { action: "goto"; index: number }
  | { action: "open" }
  | { action: "reveal" }
  | { action: "scoreboard" }
  | { action: "end" };

interface Attachment {
  role: "host" | "player";
  /** Spelar-id för en spelare, "host" för en inloggad värd, null innan inloggning. */
  id: string | null;
}

/** Svarstid efter deadline som ändå godtas (nätverksfördröjning). */
const GRACE_MS = 750;
const MAX_NAME = 24;
const LEADERBOARD_SIZE = 10;

const randomId = (bytes = 9) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

export class QuizRoom extends DurableObject<Env> {
  private game: GameState | null = null;
  private quiz: Quiz | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.game = (await ctx.storage.get<GameState>("game")) ?? null;
      this.quiz = (await ctx.storage.get<Quiz>("quiz")) ?? null;
    });
    // Klienterna pingar för att hålla mobilanslutningar vid liv; svaret kräver inte att objektet vaknar.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // ---------- Anrop från Worker ----------

  /** Skapar spelet. Returnerar false om PIN:en redan används. */
  async create(pin: string, hostKey: string, quiz: Quiz): Promise<boolean> {
    if (this.game) return false;
    this.quiz = quiz;
    this.game = {
      pin,
      hostKey,
      createdAt: Date.now(),
      phase: "lobby",
      index: -1,
      questionNumber: 0,
      phaseStartedAt: Date.now(),
      phaseEndsAt: null,
      players: {},
      answers: {},
    };
    await this.ctx.storage.put("quiz", quiz);
    await this.save();
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Förväntade WebSocket", { status: 426 });
    }
    const role = new URL(request.url).searchParams.get("role") === "host" ? "host" : "player";
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, id: null } satisfies Attachment);

    if (!this.game || !this.quiz) {
      this.send(server, { t: "error", code: "nogame", message: "Det finns inget spel med den koden." });
      server.close(4004, "nogame");
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- WebSocket-händelser ----------

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > 4096) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!this.game || !this.quiz) return;
    const att = ws.deserializeAttachment() as Attachment;

    if (att.role === "host") {
      if (msg.t === "host") return this.hostLogin(ws, msg.key);
      if (att.id !== "host") return this.send(ws, { t: "error", code: "auth", message: "Inte inloggad som värd." });
      return this.hostCommand(msg);
    }

    if (msg.t === "join") return this.playerJoin(ws, msg);
    if (!att.id || !this.game.players[att.id]) return;
    if (msg.t === "answer") return this.playerAnswer(ws, this.game.players[att.id], msg);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      const sendable = code >= 1000 && code < 5000 && ![1005, 1006, 1015].includes(code);
      ws.close(sendable ? code : 1000, "bye");
    } catch {
      /* redan stängd */
    }
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att?.role === "player" && att.id) this.broadcastHosts();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att?.role === "player" && att.id) this.broadcastHosts();
  }

  /** Larmet driver tidsstyrda fasbyten: läsläge → fråga → facit. */
  async alarm(): Promise<void> {
    const g = this.game;
    if (!g || g.phaseEndsAt === null) return;
    const now = Date.now();
    if (now < g.phaseEndsAt - 25) {
      await this.ctx.storage.setAlarm(g.phaseEndsAt);
      return;
    }
    if (g.phase === "intro") await this.openQuestion();
    else if (g.phase === "question") await this.reveal();
  }

  // ---------- Värd ----------

  private hostLogin(ws: WebSocket, key: unknown) {
    if (typeof key !== "string" || key !== this.game!.hostKey) {
      this.send(ws, { t: "error", code: "auth", message: "Fel värdnyckel." });
      ws.close(4003, "auth");
      return;
    }
    ws.serializeAttachment({ role: "host", id: "host" } satisfies Attachment);
    this.send(ws, this.hostView());
  }

  private async hostCommand(msg: Record<string, unknown>) {
    const g = this.game!;
    switch (msg.t) {
      case "next":
        // Skyddar mot dubbeltryck: kommandot gäller bara den fas värden såg.
        if (typeof msg.phase === "string" && (msg.phase !== g.phase || msg.index !== g.index)) return;
        return this.next();
      case "skip":
        if (g.phase === "intro") return this.openQuestion();
        if (g.phase === "question") return this.reveal();
        return;
      case "kick":
        return this.kick(String(msg.id));
      case "end":
        return this.setPhase("end", g.index);
    }
  }

  /** Vad "Nästa" gör i nuvarande fas. Används både av next() och för knapptexten hos värden. */
  private nextStep(): NextStep | null {
    const g = this.game!;
    const q = this.quiz!;
    switch (g.phase) {
      case "lobby":
      case "slide":
      case "scoreboard":
        return { action: "goto", index: g.index + 1 };
      case "intro":
        return { action: "open" };
      case "question":
        return { action: "reveal" };
      case "reveal": {
        const remaining = q.items.slice(g.index + 1);
        if (remaining.length === 0) return { action: "end" };
        const every = q.settings.scoreboardEvery;
        const moreQuestions = remaining.some((i) => i.type !== "slide");
        if (moreQuestions && every > 0 && g.questionNumber % every === 0) return { action: "scoreboard" };
        return { action: "goto", index: g.index + 1 };
      }
      case "end":
        return null;
    }
  }

  /** Kort beskrivning av nästa steg för värdens knapp. */
  private nextLabel(): string | null {
    const step = this.nextStep();
    if (!step) return null;
    if (step.action !== "goto") return step.action;
    const item = this.quiz!.items[step.index];
    return !item ? "end" : item.type === "slide" ? "slide" : "question";
  }

  private async next() {
    const step = this.nextStep();
    if (!step) return;
    switch (step.action) {
      case "goto":
        return this.goTo(step.index);
      case "open":
        return this.openQuestion();
      case "reveal":
        return this.reveal();
      case "scoreboard":
        return this.setPhase("scoreboard", this.game!.index);
      case "end":
        return this.setPhase("end", this.game!.index);
    }
  }

  private async goTo(index: number) {
    const q = this.quiz!;
    if (index >= q.items.length) return this.setPhase("end", this.game!.index);
    const item = q.items[index];
    if (item.type === "slide") return this.setPhase("slide", index);

    const g = this.game!;
    g.questionNumber = q.items.slice(0, index + 1).filter((i) => i.type !== "slide").length;
    g.answers = {};
    if (q.settings.readTime <= 0) {
      g.index = index;
      return this.openQuestion();
    }
    return this.setPhase("intro", index, q.settings.readTime * 1000);
  }

  private async openQuestion() {
    const item = this.currentItem() as Question;
    await this.setPhase("question", this.game!.index, item.time * 1000);
  }

  private async reveal() {
    const g = this.game!;
    for (const p of Object.values(g.players)) {
      const a = g.answers[p.id];
      p.lastPoints = a?.points ?? 0;
      p.lastCorrect = a ? a.correct : null;
      p.score += p.lastPoints;
      if (a?.correct) p.correctCount++;
    }
    await this.setPhase("reveal", g.index);
  }

  private async setPhase(phase: Phase, index: number, durationMs?: number) {
    const g = this.game!;
    const now = Date.now();
    g.phase = phase;
    g.index = index;
    g.phaseStartedAt = now;
    g.phaseEndsAt = durationMs ? now + durationMs : null;
    if (phase !== "question" && phase !== "intro" && phase !== "reveal") g.answers = {};
    await this.save();
    if (g.phaseEndsAt) await this.ctx.storage.setAlarm(g.phaseEndsAt);
    else await this.ctx.storage.deleteAlarm();
    this.broadcast();
  }

  private async kick(id: string) {
    const g = this.game!;
    if (!g.players[id]) return;
    delete g.players[id];
    delete g.answers[id];
    await this.save();
    for (const ws of this.ctx.getWebSockets("player")) {
      const att = ws.deserializeAttachment() as Attachment;
      if (att.id === id) {
        this.send(ws, { t: "kicked" });
        ws.serializeAttachment({ role: "player", id: null } satisfies Attachment);
        try {
          ws.close(4001, "kicked");
        } catch {
          /* redan stängd */
        }
      }
    }
    this.broadcastHosts();
  }

  // ---------- Spelare ----------

  private async playerJoin(ws: WebSocket, msg: Record<string, unknown>) {
    const g = this.game!;
    // Återanslutning med sparad token (t.ex. efter omladdning eller tappad täckning).
    if (typeof msg.token === "string") {
      const p = Object.values(g.players).find((x) => x.token === msg.token);
      if (p) {
        ws.serializeAttachment({ role: "player", id: p.id } satisfies Attachment);
        this.send(ws, { t: "joined", id: p.id, token: p.token, name: p.name });
        this.send(ws, this.playerView(p));
        this.broadcastHosts();
        return;
      }
    }

    const name = typeof msg.name === "string" ? msg.name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) : "";
    if (!name) return this.send(ws, { t: "error", code: "name", message: "Skriv ett namn." });
    const taken = Object.values(g.players).some((p) => p.name.toLowerCase() === name.toLowerCase());
    if (taken) return this.send(ws, { t: "error", code: "name", message: "Namnet är upptaget – välj ett annat." });
    if (Object.keys(g.players).length >= this.quiz!.settings.maxPlayers) {
      return this.send(ws, { t: "error", code: "full", message: "Spelet är fullt." });
    }
    if (g.phase === "end") return this.send(ws, { t: "error", code: "ended", message: "Quizet är redan slut." });

    const p: Player = {
      id: randomId(6),
      token: randomId(18),
      name,
      score: 0,
      correctCount: 0,
      lastPoints: 0,
      lastCorrect: null,
      joinedAt: Date.now(),
    };
    g.players[p.id] = p;
    await this.save();
    ws.serializeAttachment({ role: "player", id: p.id } satisfies Attachment);
    this.send(ws, { t: "joined", id: p.id, token: p.token, name: p.name });
    this.send(ws, this.playerView(p));
    this.broadcastHosts();
  }

  private async playerAnswer(ws: WebSocket, p: Player, msg: Record<string, unknown>) {
    const g = this.game!;
    const item = this.currentItem();
    if (g.phase !== "question" || !item || item.type === "slide") return;
    if (msg.index !== g.index || g.answers[p.id]) return;
    const now = Date.now();
    if (g.phaseEndsAt !== null && now > g.phaseEndsAt + GRACE_MS) return;

    const elapsedMs = Math.min(now - g.phaseStartedAt, item.time * 1000);
    let answer: Answer;
    if (item.type === "choice") {
      const choice = msg.choice;
      if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= item.options.length) return;
      const correct = item.correct.includes(choice);
      answer = { choice, elapsedMs, correct, points: correct ? scoreFor(elapsedMs, item.time * 1000, item.points) : 0 };
    } else {
      const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 100) : "";
      if (!text) return;
      const correct = isTextCorrect(item, text);
      answer = { text, elapsedMs, correct, points: correct ? scoreFor(elapsedMs, item.time * 1000, item.points) : 0 };
    }
    g.answers[p.id] = answer;
    await this.save();
    this.send(ws, this.playerView(p));

    if (this.quiz!.settings.autoReveal) {
      const connected = this.connectedPlayerIds();
      const allAnswered = connected.size > 0 && [...connected].every((id) => g.answers[id]);
      if (allAnswered) return this.reveal();
    }
    this.broadcastHosts();
  }

  // ---------- Vyer ----------

  private currentItem(): QuizItem | undefined {
    return this.quiz?.items[this.game!.index];
  }

  private questionCount(): number {
    return this.quiz!.items.filter((i) => i.type !== "slide").length;
  }

  private connectedPlayerIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets("player")) {
      const att = ws.deserializeAttachment() as Attachment;
      if (att.id && this.game!.players[att.id]) ids.add(att.id);
    }
    return ids;
  }

  /** Rangordning: poäng, sedan antal rätt, sedan vem som gick med först. Lika poäng = delad placering. */
  private ranking() {
    const players = Object.values(this.game!.players).sort(
      (a, b) => b.score - a.score || b.correctCount - a.correctCount || a.joinedAt - b.joinedAt,
    );
    const rank = new Map<string, number>();
    players.forEach((p, i) => {
      const prev = players[i - 1];
      rank.set(p.id, prev && prev.score === p.score ? rank.get(prev.id)! : i + 1);
    });
    return { players, rank };
  }

  private timing() {
    const g = this.game!;
    if (g.phaseEndsAt === null) return {};
    return { remainingMs: Math.max(0, g.phaseEndsAt - Date.now()), durationMs: g.phaseEndsAt - g.phaseStartedAt };
  }

  private hostView() {
    const g = this.game!;
    const quiz = this.quiz!;
    const item = this.currentItem();
    const connected = this.connectedPlayerIds();
    const { players, rank } = this.ranking();
    const showBoard = g.phase === "scoreboard" || g.phase === "end";

    let reveal: unknown;
    if (g.phase === "reveal" && item && item.type !== "slide") {
      const answers = Object.values(g.answers);
      reveal = {
        answered: answers.length,
        correct: answers.filter((a) => a.correct).length,
        counts: item.type === "choice" ? item.options.map((_, i) => answers.filter((a) => a.choice === i).length) : undefined,
      };
    }

    const nextItem = quiz.items[g.index + 1];
    return {
      t: "state",
      role: "host",
      pin: g.pin,
      title: quiz.title,
      settings: quiz.settings,
      phase: g.phase,
      index: g.index,
      itemCount: quiz.items.length,
      questionNumber: g.questionNumber,
      questionCount: this.questionCount(),
      item,
      next: this.nextLabel(),
      nextItem: nextItem ? { type: nextItem.type, image: nextItem.image, audio: nextItem.audio } : undefined,
      media: g.phase === "lobby" ? mediaFiles(quiz) : undefined,
      ...this.timing(),
      playerCount: players.length,
      connectedCount: connected.size,
      answeredCount: Object.keys(g.answers).length,
      players:
        g.phase === "lobby" ? players.map((p) => ({ id: p.id, name: p.name, connected: connected.has(p.id) })) : undefined,
      reveal,
      leaderboard: showBoard
        ? (g.phase === "end" ? players : players.slice(0, LEADERBOARD_SIZE)).map((p) => ({
            rank: rank.get(p.id),
            name: p.name,
            score: p.score,
            correct: p.correctCount,
            lastPoints: p.lastPoints,
          }))
        : undefined,
    };
  }

  private playerView(p: Player, ranking = this.ranking()) {
    const g = this.game!;
    const quiz = this.quiz!;
    const item = this.currentItem();
    const { players, rank } = ranking;
    const a = g.answers[p.id];

    let question: unknown;
    if (item && (g.phase === "intro" || g.phase === "question" || g.phase === "reveal")) {
      if (item.type === "choice") {
        question = {
          type: "choice",
          text: quiz.settings.showQuestionOnPhones ? item.question : undefined,
          options: item.options,
          hasMedia: !!(item.image || item.audio),
        };
      } else if (item.type === "text") {
        question = {
          type: "text",
          text: quiz.settings.showQuestionOnPhones ? item.question : undefined,
          hasMedia: !!(item.image || item.audio),
        };
      }
    } else if (item?.type === "slide" && g.phase === "slide") {
      question = { type: "slide", title: item.title };
    }

    let result: unknown;
    if (g.phase === "reveal" && item && item.type !== "slide") {
      result = {
        correct: p.lastCorrect,
        points: p.lastPoints,
        answer: item.type === "choice" ? item.correct.map((i) => item.options[i]).join(" / ") : item.accept[0],
        correctIndexes: item.type === "choice" ? item.correct : undefined,
      };
    }

    return {
      t: "state",
      role: "player",
      title: quiz.title,
      phase: g.phase,
      index: g.index,
      name: p.name,
      score: p.score,
      rank: rank.get(p.id),
      playerCount: players.length,
      questionNumber: g.questionNumber,
      questionCount: this.questionCount(),
      question,
      ...this.timing(),
      answered: !!a,
      myAnswer: a ? { choice: a.choice, text: a.text } : undefined,
      result,
    };
  }

  // ---------- Hjälpfunktioner ----------

  private send(ws: WebSocket, data: unknown) {
    try {
      ws.send(JSON.stringify(data));
    } catch {
      /* anslutningen håller på att stängas */
    }
  }

  private broadcastHosts() {
    const hosts = this.ctx.getWebSockets("host").filter((ws) => (ws.deserializeAttachment() as Attachment).id === "host");
    if (!hosts.length) return;
    const view = JSON.stringify(this.hostView());
    for (const ws of hosts) {
      try {
        ws.send(view);
      } catch {
        /* ignorera */
      }
    }
  }

  private broadcast() {
    const g = this.game!;
    const ranking = this.ranking();
    for (const ws of this.ctx.getWebSockets("player")) {
      const att = ws.deserializeAttachment() as Attachment;
      const p = att.id ? g.players[att.id] : undefined;
      if (p) this.send(ws, this.playerView(p, ranking));
    }
    this.broadcastHosts();
  }

  private async save() {
    await this.ctx.storage.put("game", this.game);
  }
}
