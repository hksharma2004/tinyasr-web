import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { wordErrorRate } from "../test/wer.mjs";

const PACKS = { hi: "hi-mr-ur", en: "en-ru-uk" };
const read = (path) => readFileSync(new URL(`../.cache/${path}`, import.meta.url));

function transcribeAll(lang) {
  const wasm = readFileSync(new URL("../vendor/tinyasr.wasm", import.meta.url));
  const { exports: asr } = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    env: { now: () => performance.now() / 1000 },
  });
  const copy = (bytes) => {
    const pointer = asr.tinyasr_alloc(bytes.length);
    new Uint8Array(asr.memory.buffer).set(bytes, pointer);
    return pointer;
  };
  const text = (pointer) => {
    const heap = new Uint8Array(asr.memory.buffer);
    return new TextDecoder().decode(heap.subarray(pointer, heap.indexOf(0, pointer)));
  };

  const pack = gunzipSync(read(`models/${PACKS[lang]}.tzf.gz`));
  const vad = gunzipSync(read("models/silero_vad.onnx.gz"));
  const model = asr.tinyasr_load(copy(pack), pack.length, copy(vad), vad.length, 0, 0);
  if (!model) throw new Error("model did not load");
  const code = copy(new TextEncoder().encode(`${lang}\0`));

  return JSON.parse(read(`clips/${lang}.json`)).map(({ file, reference }) => {
    const wav = read(`clips/${lang}/${file}`);
    const start = wav.indexOf("data") + 8;
    const pcm = wav.subarray(start, start + wav.readUInt32LE(start - 4));
    const job = asr.tinyasr_file_new(model, code, 0, 0, 0);
    const samples = copy(pcm);
    asr.tinyasr_file_push(job, samples, pcm.length / 4);
    asr.tinyasr_dealloc(samples, pcm.length);
    asr.tinyasr_file_finish(job);
    const words = [];
    for (let next; (next = asr.tinyasr_file_next(job)); ) words.push(...JSON.parse(text(next)));
    asr.tinyasr_file_free(job);
    const transcript = words.map((w, i) => (i && !w.join ? " " : "") + w.text).join("");
    return { file, reference, transcript };
  });
}

const lang = process.argv[2];
const clips = transcribeAll(lang);
const wer = wordErrorRate(
  clips.map((c) => c.reference),
  clips.map((c) => c.transcript),
);
const report = { wer: Number(wer.toFixed(2)), clips };
writeFileSync(new URL(`../test/baseline/${lang}.json`, import.meta.url), JSON.stringify(report, null, 1) + "\n");
console.log(`${lang}: ${report.wer}% word error rate over ${clips.length} clips`);
