// Hemligheter som inte syns i wrangler.jsonc. Sätts med `npx wrangler secret put HOST_PASSWORD`
// (eller i Cloudflare-panelen) och lokalt i .dev.vars.
interface Env {
  HOST_PASSWORD?: string;
}
