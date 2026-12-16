// Bygger src/quizzes.gen.ts med alla quizfiler i quiz/, så att de går att välja på värdsidan.
// Körs automatiskt av wrangler (se "build" i wrangler.jsonc) och av `npm run typecheck`.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";

const files = readdirSync("quiz")
  .filter((f) => f.endsWith(".json"))
  .sort();
const lines = ["// Genereras av scripts/gen-quizzes.mjs. Ändra inte för hand.", ""];
files.forEach((f, i) => lines.push(`import q${i} from "../quiz/${f}";`));
lines.push("", "export const QUIZZES: Record<string, unknown> = {");
files.forEach((f, i) => lines.push(`  ${JSON.stringify(f.replace(/\.json$/, ""))}: q${i},`));
lines.push("};", "");
const out = lines.join("\n");
const target = "src/quizzes.gen.ts";
// Skriv bara om innehållet ändrats, så att wrangler dev inte bygger om i en loop.
if (!existsSync(target) || readFileSync(target, "utf8") !== out) writeFileSync(target, out);
