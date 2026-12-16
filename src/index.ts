import qrcode from "qrcode-generator";
import { QUIZZES } from "./quizzes.gen.ts";
import { parseQuiz } from "./quiz.ts";

export { QuizRoom } from "./room.ts";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

async function passwordOk(env: Env, given: unknown): Promise<boolean> {
  const expected = env.HOST_PASSWORD;
  if (!expected) return true; // Inget lösenord konfigurerat: vem som helst får skapa spel.
  if (typeof given !== "string") return false;
  return crypto.subtle.timingSafeEqual(await sha256(given), await sha256(expected));
}

const roomFor = (env: Env, pin: string) => env.ROOMS.get(env.ROOMS.idFromName(pin));

async function createGame(request: Request, env: Env): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Ogiltig förfrågan." }, 400);
  }
  if (!(await passwordOk(env, body.password))) return json({ error: "Fel värdlösenord." }, 403);

  // Antingen en uppladdad quizfil, eller namnet på en fil i quiz/-mappen i repot.
  let raw = body.quiz;
  if (raw === undefined) {
    const id = typeof body.quizId === "string" ? body.quizId : "example";
    if (!Object.hasOwn(QUIZZES, id)) return json({ error: `Hittar inget quiz som heter "${id}".` }, 404);
    raw = QUIZZES[id];
  }
  const { quiz, errors } = parseQuiz(raw);
  if (!quiz) return json({ error: "Quizfilen innehåller fel.", details: errors }, 422);

  const hostKey = crypto.randomUUID();
  for (let attempt = 0; attempt < 10; attempt++) {
    const pin = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    if (await roomFor(env, pin).create(pin, hostKey, quiz)) return json({ pin, hostKey });
  }
  return json({ error: "Kunde inte skapa ett spel, försök igen." }, 503);
}

function qrSvg(text: string): Response {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=3600" } });
}

// Sidorna kan ligga på en annan server (t.ex. ett webbhotell) och anropa API:t härifrån.
// Ingen inloggning sker via cookies, så det är ofarligt att tillåta alla ursprung.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (/^\/(api|sse|send)\//.test(path) && request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (path === "/api/config") {
      // Quizen i repot, med titel och antal frågor (inga svar).
      const quizzes = Object.entries(QUIZZES).map(([id, raw]) => {
        const { quiz, errors } = parseQuiz(raw);
        return {
          id,
          title: quiz?.title ?? id,
          questions: quiz ? quiz.items.filter((i) => i.type !== "slide").length : 0,
          errors: errors.length,
        };
      });
      return withCors(json({ passwordRequired: !!env.HOST_PASSWORD, quizzes }));
    }

    if (path === "/api/create") {
      if (request.method !== "POST") return json({ error: "Använd POST." }, 405);
      return withCors(await createGame(request, env));
    }

    let m = path.match(/^\/ws\/(\d{6})$/);
    if (m) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Förväntade WebSocket", { status: 426 });
      return roomFor(env, m[1]).fetch(request);
    }

    // Reserv när WebSocket är blockerat: händelser via Server-Sent Events, meddelanden via POST.
    m = path.match(/^\/(sse|send)\/(\d{6})$/);
    if (m) {
      if (m[1] === "sse" && request.method !== "GET") return withCors(new Response("Använd GET.", { status: 405 }));
      if (m[1] === "send" && request.method !== "POST") return withCors(new Response("Använd POST.", { status: 405 }));
      return withCors(await roomFor(env, m[2]).fetch(request));
    }

    m = path.match(/^\/api\/qr\/(\d{6})\.svg$/);
    if (m) {
      // Värdsidan skickar med deltagarsidans adress (?base=), så att QR-koden pekar rätt
      // även när sidorna ligger på en egen domän, bakom en proxy eller på ett webbhotell.
      const given = url.searchParams.get("base");
      const base = given && /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/([\w.~%-]+\/)*$/i.test(given) ? given : `${url.origin}/`;
      return withCors(qrSvg(`${base}?pin=${m[1]}`));
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
