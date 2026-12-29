import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { wordErrorRate } from "../wer.mjs";

const RATE = 16000;
const BLOCK = 640;
const PACKS = { hi: "hi-mr-ur", en: "en-ru-uk" };
const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

async function load(entry) {
  const { outputFiles } = await build({
    entryPoints: [new URL(entry, root).pathname],
    bundle: true,
    format: "esm",
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}

export function readClip(lang, file) {
  const wav = read(`.cache/clips/${lang}/${file}`);
  const start = wav.indexOf("data") + 8;
  return new Float32Array(Uint8Array.from(wav.subarray(start, start + wav.readUInt32LE(start - 4))).buffer);
}

function buildStream(lang, minutes, gap) {
  const { clips } = JSON.parse(read(`test/baseline/${lang}.json`));
  const parts = [];
  let at = 0;
  for (let i = 0; at < minutes * 60 * RATE; i++) {
    const clip = clips[i % clips.length];
    const pcm = readClip(lang, clip.file);
    parts.push({ ...clip, pcm, from: at / RATE, to: (at + pcm.length) / RATE });
    at += pcm.length + Math.round(gap * RATE);
  }
  const stream = new Float32Array(at + RATE);
  for (const p of parts) stream.set(p.pcm, Math.round(p.from * RATE));
  return { stream, parts };
}

export async function simulate({ lang, minutes, gap = 1, slowdown = 1, silence = 0, beam = 0, plainEngine = false }) {
  const [{ Native }, { LiveTranscriber }] = await Promise.all([load("src/native.ts"), load("src/live.ts")]);
  const clock = () => (performance.now() / 1000) * slowdown;
  const wasm = new WebAssembly.Module(read("vendor/tinyasr-relaxed.wasm"));
  const { exports } = new WebAssembly.Instance(wasm, { env: { now: clock } });
  const native = new Native(exports, exports.memory);
  const model = native.loadModel(
    gunzipSync(read(`.cache/models/${PACKS[lang]}.tzf.gz`)),
    gunzipSync(read(".cache/models/silero_vad.onnx.gz")),
    null,
  );
  const memory = () => exports.memory.buffer.byteLength / 1048576;
  const memoryAtStart = memory();

  const { stream, parts } = buildStream(lang, minutes, gap);
  const audio = new Float32Array(silence * 60 * RATE + stream.length);
  audio.set(stream, silence * 60 * RATE);
  const shift = silence * 60;

  const words = [];
  const problems = [];
  let shown = [];
  let turns = 0;
  let now = 0;
  const delays = [];
  let sessions = 0;
  const live = new LiveTranscriber(
    (lowPower) => {
      sessions++;
      return native.openSession(model, lang, lowPower ? 1 : beam, lowPower);
    },
    (event) => {
      if (event.type === "turnEnd") turns++;
      if (event.type === "partial") {
        shown = event.words;
        if (new Set(shown.map((w) => w.id)).size !== shown.length) problems.push("repeated id in a partial");
      }
      if (event.type === "final") {
        for (const w of event.words) if (words.some((o) => o.id === w.id)) problems.push(`final twice: ${w.text}`);
        words.push(...event.words);
        delays.push({ word: event.words.at(-1).end });
      }
    },
  );

  if (plainEngine) live.cut = live.restart = live.replayUnheard = () => {};
  let worstLag = 0;
  let compute = 0;
  for (let at = 0; at < audio.length; ) {
    const arrival = (at + BLOCK) / RATE;
    now = Math.max(now, arrival);
    const waiting = Math.floor((now * RATE - at) / BLOCK);
    const blocks = Math.min(8, Math.max(1, waiting));
    const lag = now - arrival;
    worstLag = Math.max(worstLag, lag);
    const before = clock();
    const seen = delays.length;
    live.push(audio.subarray(at, at + blocks * BLOCK), plainEngine ? 0 : lag);
    const cost = clock() - before;
    now += cost;
    compute += cost;
    for (const d of delays.slice(seen)) d.delay = now - d.word;
    at += blocks * BLOCK;
  }
  live.finish();

  const text = (w) => w.map((x, i) => (i && !x.join ? " " : "") + x.text).join("");
  const heard = parts.map((p) =>
    text(words.filter((w) => w.start - shift > p.from - gap / 2 && w.start - shift <= p.to + gap / 2)),
  );
  const lost = parts.filter((p, i) => wordErrorRate([p.transcript], [heard[i]]) > 50);
  const waits = delays.filter((d) => d.delay !== undefined).map((d) => d.delay).sort((a, b) => a - b);
  return {
    lang,
    minutes: Math.round(audio.length / RATE / 6) / 10,
    slowdown,
    gap,
    wer: +wordErrorRate(parts.map((p) => p.reference), heard).toFixed(1),
    fileWer: +wordErrorRate(parts.map((p) => p.reference), parts.map((p) => p.transcript)).toFixed(1),
    lost: lost.length,
    clips: parts.length,
    lostExamples: lost.slice(0, 4).map((p) => ({ said: p.transcript.slice(0, 70), heard: heard[parts.indexOf(p)].slice(0, 70) })),
    problems: problems.slice(0, 3),
    turns,
    sessions,
    load: +(compute / (audio.length / RATE)).toFixed(2),
    worstLag: +worstLag.toFixed(1),
    finalDelay: { median: +waits[waits.length >> 1]?.toFixed(1), worst: +waits.at(-1)?.toFixed(1) },
    memoryAtStart: Math.round(memoryAtStart),
    memory: Math.round(memory()),
  };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const options = JSON.parse(process.argv[2]);
  console.log(JSON.stringify(await simulate(options)));
}
