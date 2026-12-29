import { writeFileSync } from "node:fs";
import { constants, gunzipSync } from "node:zlib";
import { HF, MODEL_BASE, MODEL_REVISION, REPO } from "./pins.mjs";

const PREFER = { en: "en-ru-uk", bn: "bn", fa: "fa" };

const ok = async (r) => {
  if (!r.ok) throw new Error(`${r.url}: ${r.status}`);
  return r;
};

const tree = await fetch(`${HF}/api/models/${REPO}/tree/${MODEL_REVISION}/models`).then(ok).then((r) => r.json());
const files = tree.map((f) => ({ name: f.path.replace("models/", ""), bytes: f.size, sha256: f.lfs?.oid }));
for (const f of files) if (!/^[0-9a-f]{64}$/.test(f.sha256 ?? "")) throw new Error(`${f.name}: no SHA-256`);

function languages(head, name) {
  if (!/^TZF[3-7]$/.test(head.toString("latin1", 0, 4))) throw new Error(`${name}: unknown model format`);
  let o = 4;
  const str = () => {
    const n = head.readUInt16LE(o);
    o += 2 + n;
    return head.toString("utf8", o - n, o);
  };
  const count = () => ((o += 4), head.readUInt32LE(o - 4));
  let expected = 0;
  for (let i = count(); i > 0; i--) {
    const key = str();
    if (key === "n_langs") expected = head.readInt32LE(o);
    o += 4;
  }
  const langs = [];
  for (let i = count(); i > 0; i--) {
    const m = /^lang\.(\d+)$/.exec(str());
    const value = str();
    if (m) langs[+m[1]] = value;
  }
  if (langs.length !== expected) throw new Error(`${name}: ${langs.length} languages, header says ${expected}`);
  return langs;
}

const packs = await Promise.all(
  files
    .filter((f) => f.name.endsWith(".tzf.gz"))
    .map(async (f) => {
      const r = await fetch(MODEL_BASE + f.name, { headers: { Range: "bytes=0-60000" } }).then(ok);
      const head = gunzipSync(Buffer.from(await r.arrayBuffer()), { finishFlush: constants.Z_SYNC_FLUSH });
      return { id: f.name.replace(".tzf.gz", ""), ...f, langs: languages(head, f.name) };
    }),
);

const seen = new Map();
for (const p of packs)
  for (const l of p.langs) seen.set(l, [...(seen.get(l) ?? []), p.id]);
for (const [l, ids] of seen) {
  if (ids.length > 1 && !ids.includes(PREFER[l])) throw new Error(`${l} is in ${ids}: add it to PREFER`);
}
const offered = packs
  .map((p) => ({ ...p, langs: p.langs.filter((l) => (PREFER[l] ?? p.id) === p.id) }))
  .filter((p) => p.langs.length);

const asset = (name) => {
  const { bytes, sha256 } = files.find((f) => f.name === name);
  return JSON.stringify({ file: name, bytes, sha256 });
};
writeFileSync(
  new URL("../src/manifest.ts", import.meta.url),
  `export interface Asset {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}
export interface Pack extends Asset {
  readonly langs: readonly string[];
}

export const MODEL_BASE = ${JSON.stringify(MODEL_BASE)};
export const VAD: Asset = ${asset("silero_vad.onnx.gz")};
export const PARAGRAPHS: Asset = ${asset("tinypar.tpar.gz")};
export const PACKS: readonly Pack[] = [
${offered.map((p) => "  " + JSON.stringify({ file: p.name, bytes: p.bytes, sha256: p.sha256, langs: p.langs })).join(",\n")},
];
`,
);
console.log(`${offered.length} packs, ${offered.flatMap((p) => p.langs).length} language codes`);
