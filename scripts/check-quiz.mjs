// Kontrollerar quizfiler innan quizet:
//   npm run check-quiz                                   (alla quizfiler i quiz/, media i public/media)
//   npm run check-quiz -- min-quiz.json                  (en viss fil)
//   npm run check-quiz -- min-quiz.json ~/Musik/quiz     (kontrollerar också att mediefilerna finns i mappen)
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { parseQuiz, mediaFiles } from "../src/quiz.ts";

const [fileArg, ...mediaDirs] = process.argv.slice(2);
if (!mediaDirs.length) mediaDirs.push("public/media");
const files = fileArg
  ? [fileArg]
  : readdirSync("quiz")
      .filter((f) => f.endsWith(".json"))
      .map((f) => join("quiz", f));

function listFiles(dir, prefix = "") {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out;
}
const available = new Set(mediaDirs.flatMap((d) => listFiles(d)));
const availableBase = new Set([...available].map((f) => basename(f)));

function checkFile(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`✗ Kunde inte läsa ${file}: ${e.message}`);
    return false;
  }

  const { quiz, errors } = parseQuiz(raw);
  if (!quiz) {
    console.error(`✗ ${file} innehåller fel:`);
    for (const e of errors) console.error(`  - ${e}`);
    return false;
  }

  const missing = mediaFiles(quiz).filter((m) => !available.has(m) && !availableBase.has(basename(m)));
  const questions = quiz.items.filter((i) => i.type !== "slide");
  const totalTime = quiz.items.reduce((s, i) => s + (i.type === "slide" ? 15 : i.time + quiz.settings.readTime + 20), 0);
  console.log(`✓ ${file} – ${quiz.title}: ${questions.length} frågor, ${quiz.items.length - questions.length} slides.`);
  console.log(
    `  Flervalsfrågor: ${questions.filter((q) => q.type === "choice").length}, fritext: ${questions.filter((q) => q.type === "text").length}, ` +
      `med bild: ${questions.filter((q) => q.image).length}, med ljud: ${questions.filter((q) => q.audio).length}`,
  );
  console.log(`  Uppskattad speltid: ca ${Math.round(totalTime / 60)} minuter.`);
  if (missing.length) {
    console.warn(`! ${missing.length} mediefil(er) hittades inte i ${mediaDirs.join(", ")}:`);
    for (const m of missing) console.warn(`  - ${m}`);
    console.warn("  (Går bra om du väljer filerna från din dator på värdsidan.)");
  }
  return true;
}

let ok = true;
for (const f of files) ok = checkFile(f) && ok;
process.exit(ok ? 0 : 1);
