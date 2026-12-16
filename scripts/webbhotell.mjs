// Bygger en mapp (och en zip-fil om `zip` finns) med deltagar- och värdsidorna,
// färdig att ladda upp till ett vanligt webbhotell. Själva spelet körs fortfarande
// på Cloudflare-Workern, som sidorna ansluter till i bakgrunden.
//
//   node scripts/webbhotell.mjs https://livequiz.dittnamn.workers.dev
//
// Resultat: webbhotell/ och livequiz-webbhotell.zip (båda ignoreras av git).
import { cpSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const server = (process.argv[2] || "").trim().replace(/\/+$/, "");
if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(server)) {
  console.error("Ange Workerns adress, till exempel:\n  node scripts/webbhotell.mjs https://livequiz.dittnamn.workers.dev");
  process.exit(1);
}

const out = "webbhotell";
rmSync(out, { recursive: true, force: true });
cpSync("public", out, { recursive: true });
writeFileSync(
  `${out}/config.js`,
  `// Adressen till quizservern (Cloudflare Workern) som sidorna ansluter till.\nwindow.LIVEQUIZ_SERVER = ${JSON.stringify(server)};\n`,
);
// Versionsmärk sidornas filer (?v=…) så att webbläsare och webbhotell aldrig
// kör en gammal host.js/player.js ur cachen efter en uppdatering.
const hash = createHash("sha256");
for (const f of ["config.js", ...readdirSync(`${out}/js`).map((f) => `js/${f}`), "css/style.css", "host.html", "index.html"])
  hash.update(readFileSync(`${out}/${f}`));
const v = hash.digest("hex").slice(0, 10);
for (const f of ["host.html", "index.html"]) {
  const html = readFileSync(`${out}/${f}`, "utf8").replace(/(href|src)="((?:css|js)\/[\w.-]+\.(?:css|js)|config\.js)"/g, `$1="$2?v=${v}"`);
  writeFileSync(`${out}/${f}`, html);
}
for (const f of readdirSync(`${out}/js`)) {
  const js = readFileSync(`${out}/js/${f}`, "utf8").replace(/(from\s+["']\.\/[\w.-]+\.js)(["'])/g, `$1?v=${v}$2`);
  writeFileSync(`${out}/js/${f}`, js);
}

// Många webbhotell skickar en strikt Content-Security-Policy som stoppar anslutningen
// till Workern. På Apache-webbhotell ersätter den här .htaccess-filen den med en
// policy som tillåter just quizservern (och inget annat utifrån).
const host = new URL(server).host;
const ws = server.replace(/^http/, "ws");
const csp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${server}`,
  "media-src 'self' data: blob:",
  `connect-src 'self' blob: ${server} ${ws}`,
  "font-src 'self' data:",
  "frame-ancestors 'self'",
].join("; ");
writeFileSync(
  `${out}/.htaccess`,
  `# LiveQuiz: tillåt sidorna att ansluta till quizservern ${host}.
# Webbhotellets egen Content-Security-Policy stoppar annars anslutningen.
<IfModule mod_headers.c>
  Header unset Content-Security-Policy
  Header always unset Content-Security-Policy
  Header always set Content-Security-Policy "${csp}"
  # Sidorna och skripten hämtas alltid färska efter en uppdatering.
  <FilesMatch "\\.(html|js|css)$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
`,
);
writeFileSync(`${out}/csp.txt`, csp + "\n");

// Privata mediefiler (t.ex. musik som inte ligger i repot) följer med om de finns.
if (existsSync("privat/media")) cpSync("privat/media", `${out}/media`, { recursive: true });

console.log(`✓ ${out}/ är klar (version ${v}). Ladda upp innehållet till webbhotellet.`);
try {
  rmSync("livequiz-webbhotell.zip", { force: true });
  execFileSync("zip", ["-qr", "../livequiz-webbhotell.zip", "."], { cwd: out });
  console.log("✓ livequiz-webbhotell.zip");
} catch {
  console.log("(zip saknas, så ingen zip-fil skapades. Ladda upp mappen i stället.)");
}
console.log(`  Värdsidan:     <din adress>/host.html\n  Deltagarna:    <din adress>/ (QR-koden visas på värdsidan)\n  Server:        ${server}`);
