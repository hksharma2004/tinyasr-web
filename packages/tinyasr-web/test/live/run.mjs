import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const AT_ONCE = 3;
const quick = [
  { lang: "en", minutes: 1.5 },
  { lang: "hi", minutes: 1.5 },
  { lang: "hi", minutes: 3, slowdown: 7 },
  { lang: "hi", minutes: 3, slowdown: 12 },
  { lang: "en", minutes: 3, slowdown: 10 },
  { lang: "en", minutes: 3, gap: 0.2, slowdown: 4 },
  { lang: "en", minutes: 1, silence: 6, slowdown: 4 },
];
const soak = [
  { lang: "en", minutes: 30 },
  { lang: "hi", minutes: 30 },
];

const run = promisify(execFile);
const script = fileURLToPath(new URL("simulate.mjs", import.meta.url));
const queue = process.argv.includes("soak") ? soak : quick;
let failed = 0;

async function work() {
  for (let options; (options = queue.shift()); ) {
    const { stdout } = await run(process.execPath, [script, JSON.stringify(options)]);
    const r = JSON.parse(stdout);
    const wrong = [];
    if (r.lost) wrong.push(`lost ${r.lost} sentences: ${JSON.stringify(r.lostExamples)}`);
    if (r.problems.length) wrong.push(r.problems.join(", "));
    if (r.wer > r.fileWer + 4) wrong.push("live text is much worse than the file text");
    if (r.memory - r.memoryAtStart > 80) wrong.push("memory grew too much");
    if (wrong.length) failed++;
    console.log(
      `${wrong.length ? "FAIL " : "ok   "} ${JSON.stringify(options)}: word error rate ${r.wer}% (file ${r.fileWer}%), ` +
        `${r.lost}/${r.clips} lost, load ${r.load}, final after ${r.finalDelay.median}s, ` +
        `memory ${r.memoryAtStart} to ${r.memory} MB${wrong.map((w) => `\n      ${w}`).join("")}`,
    );
  }
}

await Promise.all(Array.from({ length: AT_ONCE }, work));
process.exit(failed ? 1 : 0);
