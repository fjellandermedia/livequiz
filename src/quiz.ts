// Quizformatet: validering, normalisering, poäng och rättning av fritextsvar.
// Den här filen används både av servern (Worker) och av scripts/check-quiz.mjs,
// så den får inte bero på något Cloudflare-specifikt.

export interface AudioSpec {
  /** Filnamn (t.ex. "lat01.mp3") eller full URL (https://...). */
  src: string;
  /** Starta uppspelningen så här många sekunder in i låten. */
  start: number;
  /** Spela så här många sekunder (0 = till slutet). */
  duration: number;
  /** Volym 0–1. */
  volume: number;
  /** Julscen på storskärmen medan låten spelas. Utelämnad = växlar automatiskt. */
  scene?: string;
}

export const SCENES = ["gran", "vinyl", "kulor", "pepparkakor", "ingen"];

interface ItemBase {
  image?: string;
  audio?: AudioSpec;
  /** false = hoppa över topplistan efter den här frågan (t.ex. mellan två frågor om samma låt). */
  scoreboard?: boolean;
  /** Bakgrundsmusik under just den här frågan (ersätter settings.backgroundMusic). */
  music?: AudioSpec;
}

/** Standardvolym för bakgrundsmusik, så att den inte tar över. */
const BACKGROUND_VOLUME = 0.35;

export interface ChoiceQuestion extends ItemBase {
  type: "choice";
  question: string;
  options: string[];
  /** Index (0-baserade) för de alternativ som räknas som rätt. */
  correct: number[];
  time: number;
  points: number;
}

export interface TextQuestion extends ItemBase {
  type: "text";
  question: string;
  accept: string[];
  fuzzy: boolean;
  time: number;
  points: number;
}

export interface Slide extends ItemBase {
  type: "slide";
  title: string;
  text: string;
}

export type Question = ChoiceQuestion | TextQuestion;
export type QuizItem = Question | Slide;

export interface QuizSettings {
  /** Standardtid per fråga i sekunder. */
  time: number;
  /** Sekunder som frågan visas innan man kan svara. */
  readTime: number;
  /** Visa topplistan efter var N:e fråga (0 = bara på slutet). */
  scoreboardEvery: number;
  /** Visa rätt svar direkt när alla anslutna har svarat. */
  autoReveal: boolean;
  /** Visa frågetexten på deltagarnas telefoner. */
  showQuestionOnPhones: boolean;
  maxPlayers: number;
  /** Musik som loopar svagt medan deltagarna svarar på frågor utan eget ljud. */
  backgroundMusic?: AudioSpec;
  /** Spelas en gång när slutresultatet visas (t.ex. en fanfar). */
  endMusic?: AudioSpec;
}

export interface Quiz {
  title: string;
  settings: QuizSettings;
  items: QuizItem[];
}

export const MAX_OPTIONS = 6;
export const MIN_OPTIONS = 2;

const DEFAULT_SETTINGS: QuizSettings = {
  time: 20,
  readTime: 3,
  scoreboardEvery: 1,
  autoReveal: true,
  showQuestionOnPhones: true,
  maxPlayers: 300,
};

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function num(v: unknown, fallback: number, min: number, max: number, label: string, errors: string[]): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    errors.push(`${label} måste vara ett tal mellan ${min} och ${max}.`);
    return fallback;
  }
  return v;
}

function bool(v: unknown, fallback: boolean, label: string, errors: string[]): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") {
    errors.push(`${label} måste vara true eller false.`);
    return fallback;
  }
  return v;
}

function media(v: unknown, label: string, errors: string[]): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (!isStr(v)) {
    errors.push(`${label} måste vara ett filnamn eller en URL.`);
    return undefined;
  }
  return v.trim();
}

/** Som audio(), men med lägre standardvolym (bakgrundsmusik). */
function backgroundAudio(v: unknown, label: string, errors: string[]): AudioSpec | undefined {
  const spec = audio(v, label, errors);
  if (spec && !(isObj(v) && v.volume !== undefined)) spec.volume = BACKGROUND_VOLUME;
  return spec;
}

function audio(v: unknown, label: string, errors: string[]): AudioSpec | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string") return { src: v.trim(), start: 0, duration: 0, volume: 1 };
  if (!isObj(v) || !isStr(v.src)) {
    errors.push(`${label} ska vara ett filnamn, eller { "src": "fil.mp3", "start": 30, "duration": 20 }.`);
    return undefined;
  }
  let scene: string | undefined;
  if (v.scene !== undefined) {
    if (isStr(v.scene) && SCENES.includes(v.scene.trim().toLowerCase())) scene = v.scene.trim().toLowerCase();
    else errors.push(`${label}.scene ska vara en av: ${SCENES.map((x) => `"${x}"`).join(", ")}.`);
  }
  return {
    src: v.src.trim(),
    start: num(v.start, 0, 0, 36000, `${label}.start`, errors),
    duration: num(v.duration, 0, 0, 36000, `${label}.duration`, errors),
    volume: num(v.volume, 1, 0, 1, `${label}.volume`, errors),
    ...(scene ? { scene } : {}),
  };
}

/**
 * Läser in ett quiz (som JSON-objekt) och returnerar ett normaliserat quiz,
 * eller en lista med fel formulerade så att en människa kan rätta dem.
 */
export function parseQuiz(raw: unknown): { quiz?: Quiz; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ["Quizfilen måste vara ett JSON-objekt: { \"title\": ..., \"questions\": [...] }."] };

  const title = isStr(raw.title) ? raw.title.trim() : "Quiz";
  const s = isObj(raw.settings) ? raw.settings : {};
  if (raw.settings !== undefined && !isObj(raw.settings)) errors.push("settings måste vara ett objekt.");

  const settings: QuizSettings = {
    time: num(s.time, DEFAULT_SETTINGS.time, 3, 600, "settings.time", errors),
    readTime: num(s.readTime, DEFAULT_SETTINGS.readTime, 0, 60, "settings.readTime", errors),
    scoreboardEvery: num(s.scoreboardEvery, DEFAULT_SETTINGS.scoreboardEvery, 0, 1000, "settings.scoreboardEvery", errors),
    autoReveal: bool(s.autoReveal, DEFAULT_SETTINGS.autoReveal, "settings.autoReveal", errors),
    showQuestionOnPhones: bool(s.showQuestionOnPhones, DEFAULT_SETTINGS.showQuestionOnPhones, "settings.showQuestionOnPhones", errors),
    maxPlayers: num(s.maxPlayers, DEFAULT_SETTINGS.maxPlayers, 1, 2000, "settings.maxPlayers", errors),
  };
  const bg = backgroundAudio(s.backgroundMusic, "settings.backgroundMusic", errors);
  if (bg) settings.backgroundMusic = bg;
  const endMusic = audio(s.endMusic, "settings.endMusic", errors);
  if (endMusic) settings.endMusic = endMusic;

  const list = raw.questions;
  if (!Array.isArray(list) || list.length === 0) {
    errors.push("\"questions\" måste vara en lista med minst en fråga.");
    return { errors };
  }

  const items: QuizItem[] = [];
  list.forEach((q, i) => {
    const label = `Fråga ${i + 1}`;
    if (!isObj(q)) {
      errors.push(`${label}: måste vara ett objekt.`);
      return;
    }
    const type = q.type ?? (Array.isArray(q.options) ? "choice" : q.accept !== undefined ? "text" : undefined);
    const image = media(q.image, `${label}: image`, errors);
    const au = audio(q.audio, `${label}: audio`, errors);

    if (type === "slide") {
      if (!isStr(q.title) && !image) errors.push(`${label} (slide): saknar "title" (eller "image" för en helskärmsbild).`);
      items.push({
        type: "slide",
        title: isStr(q.title) ? q.title.trim() : "",
        text: isStr(q.text) ? q.text.trim() : "",
        image,
        audio: au,
      });
      return;
    }

    if (!isStr(q.question)) errors.push(`${label}: saknar "question" (frågetexten).`);
    const question = isStr(q.question) ? q.question.trim() : "";
    const time = num(q.time, settings.time, 3, 600, `${label}: time`, errors);
    const points = num(q.points, 1, 0, 10, `${label}: points`, errors);
    // Valfria fält som bara tas med när de angetts.
    const extra: { scoreboard?: boolean; music?: AudioSpec } = {};
    if (q.scoreboard !== undefined) extra.scoreboard = bool(q.scoreboard, true, `${label}: scoreboard`, errors);
    const music = backgroundAudio(q.music, `${label}: music`, errors);
    if (music) extra.music = music;

    if (type === "choice") {
      const options = Array.isArray(q.options) ? q.options : [];
      if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
        errors.push(`${label}: "options" måste ha ${MIN_OPTIONS}–${MAX_OPTIONS} svarsalternativ.`);
      }
      const opts = options.map((o) => (typeof o === "number" ? String(o) : o));
      if (!opts.every(isStr)) errors.push(`${label}: alla svarsalternativ måste vara text.`);
      const optStrs = opts.map((o) => (typeof o === "string" ? o.trim() : ""));
      if (new Set(optStrs.map((o) => o.toLowerCase())).size !== optStrs.length) {
        errors.push(`${label}: två svarsalternativ har samma text.`);
      }

      const answers = Array.isArray(q.answer) ? q.answer : [q.answer];
      const correct: number[] = [];
      for (const a of answers) {
        if (typeof a !== "string" && typeof a !== "number") {
          errors.push(`${label}: "answer" måste vara texten på det rätta alternativet.`);
          continue;
        }
        const idx = optStrs.findIndex((o) => o.toLowerCase() === String(a).trim().toLowerCase());
        if (idx === -1) {
          errors.push(`${label}: rätt svar "${a}" finns inte bland alternativen (${optStrs.join(", ")}).`);
        } else if (!correct.includes(idx)) {
          correct.push(idx);
        }
      }
      if (q.answer === undefined) errors.push(`${label}: saknar "answer" (texten på det rätta alternativet).`);
      items.push({ type: "choice", question, options: optStrs, correct, time, points, image, audio: au, ...extra });
      return;
    }

    if (type === "text") {
      const accept = (Array.isArray(q.accept) ? q.accept : [q.accept]).map((a) =>
        typeof a === "number" ? String(a) : a,
      );
      if (!accept.every(isStr) || accept.length === 0) {
        errors.push(`${label}: "accept" måste vara en lista med godkända svar, t.ex. ["ABBA"].`);
      }
      items.push({
        type: "text",
        question,
        accept: accept.filter(isStr).map((a) => a.trim()),
        fuzzy: bool(q.fuzzy, true, `${label}: fuzzy`, errors),
        time,
        points,
        image,
        audio: au,
        ...extra,
      });
      return;
    }

    errors.push(`${label}: okänd typ "${String(type)}". Använd "choice", "text" eller "slide".`);
  });

  if (!items.some((i) => i.type !== "slide")) errors.push("Quizet måste innehålla minst en fråga (inte bara slides).");

  return errors.length ? { errors } : { quiz: { title, settings, items }, errors };
}

/** Alla lokala mediefiler (inte URL:er) som quizet refererar till. */
export function mediaFiles(quiz: Quiz): string[] {
  const out = new Set<string>();
  for (const m of [quiz.settings.backgroundMusic?.src, quiz.settings.endMusic?.src]) {
    if (m && !/^https?:\/\//i.test(m)) out.add(m);
  }
  for (const it of quiz.items) {
    for (const m of [it.image, it.audio?.src, it.type === "slide" ? undefined : it.music?.src]) {
      if (m && !/^https?:\/\//i.test(m)) out.add(m);
    }
  }
  return [...out];
}

/**
 * Poäng för ett rätt svar: 1000 × points för ett blixtsnabbt svar,
 * ner till 500 × points för ett svar i sista sekunden.
 */
export function scoreFor(elapsedMs: number, timeMs: number, multiplier: number): number {
  const frac = Math.min(1, Math.max(0, elapsedMs / timeMs));
  return Math.round(1000 * multiplier * (1 - frac / 2));
}

/** Gör fritextsvar jämförbara: små bokstäver, utan accenter, skiljetecken och mellanslag. */
export function normalizeAnswer(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "och")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Är fritextsvaret rätt? Tillåter små stavfel när fuzzy är på. */
export function isTextCorrect(q: TextQuestion, given: string): boolean {
  const g = normalizeAnswer(given);
  if (!g) return false;
  return q.accept.some((a) => {
    const n = normalizeAnswer(a);
    if (n === g) return true;
    if (!q.fuzzy) return false;
    const allowed = n.length >= 10 ? 2 : n.length >= 5 ? 1 : 0;
    return allowed > 0 && levenshtein(n, g) <= allowed;
  });
}
