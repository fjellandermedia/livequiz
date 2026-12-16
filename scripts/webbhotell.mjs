// Bygger en mapp (och en zip-fil om `zip` finns) med deltagar- och värdsidorna,
// färdig att ladda upp till ett vanligt webbhotell. Själva spelet körs fortfarande
// på Cloudflare-Workern, som sidorna ansluter till i bakgrunden.
//
//   node scripts/webbhotell.mjs https://livequiz.dittnamn.workers.dev
//
// Resultat: webbhotell/ och livequiz-webbhotell.zip (båda ignoreras av git).
import { cpSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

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
// Privata mediefiler (t.ex. musik som inte ligger i repot) följer med om de finns.
if (existsSync("privat/media")) cpSync("privat/media", `${out}/media`, { recursive: true });

console.log(`✓ ${out}/ är klar. Ladda upp innehållet till webbhotellet.`);
try {
  rmSync("livequiz-webbhotell.zip", { force: true });
  execFileSync("zip", ["-qr", "../livequiz-webbhotell.zip", "."], { cwd: out });
  console.log("✓ livequiz-webbhotell.zip");
} catch {
  console.log("(zip saknas, så ingen zip-fil skapades. Ladda upp mappen i stället.)");
}
console.log(`  Värdsidan:     <din adress>/host.html\n  Deltagarna:    <din adress>/ (QR-koden visas på värdsidan)\n  Server:        ${server}`);
