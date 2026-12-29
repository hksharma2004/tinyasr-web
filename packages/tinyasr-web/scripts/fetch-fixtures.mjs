import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { MODEL_BASE } from "./pins.mjs";

const FLEURS = "https://huggingface.co/datasets/google/fleurs/resolve/main/data";
const CLIPS = 40;
const SEGMENT = 8_000_000;
const SEGMENTS = 4;
const LANGUAGES = { hi: "hi_in", en: "en_us" };
const MODELS = ["hi-mr-ur.tzf.gz", "en-ru-uk.tzf.gz", "silero_vad.onnx.gz", "tinypar.tpar.gz"];

const cache = new URL("../.cache/", import.meta.url);
const at = (path) => new URL(path, cache);

const run = promisify(execFile);
const CURL = "-sfL --retry 8 --retry-all-errors --retry-delay 1 --speed-limit 20000 --speed-time 10".split(" ");

async function get(url, range) {
  const { stdout } = await run("curl", [...CURL, ...(range ? ["-r", range] : []), url], {
    encoding: "buffer",
    maxBuffer: 1 << 28,
  });
  return stdout;
}

async function fetchModel(name) {
  const manifest = readFileSync(new URL("../src/manifest.ts", import.meta.url), "utf8");
  const sha256 = manifest.match(new RegExp(`"${name.replaceAll(".", "\\.")}".*?"sha256":"(\\w+)"`))[1];
  const path = at(`models/${name}`);
  const matches = (bytes) => createHash("sha256").update(bytes).digest("hex") === sha256;
  if (existsSync(path) && matches(readFileSync(path))) return;
  const bytes = await get(MODEL_BASE + name);
  if (!matches(bytes)) throw new Error(`${name}: wrong checksum`);
  writeFileSync(path, bytes);
}

async function fetchClips(lang, folder) {
  if (existsSync(at(`clips/${lang}.json`))) return;
  const ranges = Array.from({ length: SEGMENTS }, (_, i) => `${i * SEGMENT}-${(i + 1) * SEGMENT - 1}`);
  const [tsv, ...segments] = await Promise.all([
    get(`${FLEURS}/${folder}/test.tsv`),
    ...ranges.map((range) => get(`${FLEURS}/${folder}/audio/test.tar.gz`, range)),
  ]);
  const rows = tsv.toString().trim().split("\n").map((line) => line.split("\t"));
  const references = new Map(rows.map((columns) => [columns[1], columns[3]]));

  const work = at(`tmp-${lang}/`);
  mkdirSync(work, { recursive: true });
  writeFileSync(new URL("part.tar.gz", work), Buffer.concat(segments));
  try {
    execFileSync("tar", ["-xzf", "part.tar.gz"], { cwd: work, stdio: "ignore" });
  } catch {}

  const clips = [];
  mkdirSync(at(`clips/${lang}/`), { recursive: true });
  for (const file of readdirSync(new URL("test/", work)).sort()) {
    if (clips.length === CLIPS) break;
    const wav = readFileSync(new URL(`test/${file}`, work));
    const data = wav.indexOf("data");
    const complete = data > 0 && data + 8 + wav.readUInt32LE(data + 4) <= wav.length;
    if (!complete || !references.has(file)) continue;
    writeFileSync(at(`clips/${lang}/${file}`), wav);
    clips.push({ file, reference: references.get(file) });
  }
  if (clips.length < CLIPS) throw new Error(`${lang}: only ${clips.length} clips`);
  writeFileSync(at(`clips/${lang}.json`), JSON.stringify(clips));
  rmSync(work, { recursive: true });
}

mkdirSync(at("models/"), { recursive: true });
await Promise.all([
  ...MODELS.map(fetchModel),
  ...Object.entries(LANGUAGES).map(([lang, folder]) => fetchClips(lang, folder)),
]);
console.log("fixtures ready");
