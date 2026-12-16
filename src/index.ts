import qrcode from "qrcode-generator";
import exampleQuiz from "../quiz/example.json";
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

  const { quiz, errors } = parseQuiz(body.quiz ?? exampleQuiz);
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

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/config") return json({ passwordRequired: !!env.HOST_PASSWORD });

    if (path === "/api/create") {
      if (request.method !== "POST") return json({ error: "Använd POST." }, 405);
      return createGame(request, env);
    }

    let m = path.match(/^\/ws\/(\d{6})$/);
    if (m) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Förväntade WebSocket", { status: 426 });
      return roomFor(env, m[1]).fetch(request);
    }

    m = path.match(/^\/api\/qr\/(\d{6})\.svg$/);
    if (m) return qrSvg(`${url.origin}/?pin=${m[1]}`);

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
