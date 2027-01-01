import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const root = new URL("../../", import.meta.url);
const TYPES = { ".js": "text/javascript", ".wasm": "application/wasm", ".wav": "audio/wav", ".gz": "application/gzip" };

const listen = (handler, port = 0) =>
  new Promise((resolve) => {
    const server = createServer((req, res) =>
      handler(req, res).catch((err) => {
        res.statusCode = 404;
        res.end(String(err));
      }),
    );
    server.listen(port, "127.0.0.1", () => resolve({ server, origin: `http://localhost:${server.address().port}` }));
  });

async function talk(lang, count) {
  const clips = JSON.parse(await readFile(new URL(`test/baseline/${lang}.json`, root), "utf8")).clips.slice(0, count);
  const sounds = await Promise.all(clips.map((c) => readFile(new URL(`.cache/clips/${lang}/${c.file}`, root))));
  const pause = Buffer.alloc(16000);
  const pcm = Buffer.concat(sounds.flatMap((wav) => [wav.subarray(wav.indexOf("data") + 8), pause]));
  const head = Buffer.from(sounds[0].subarray(0, sounds[0].indexOf("data") + 8));
  head.writeUInt32LE(head.length - 8 + pcm.length, 4);
  head.writeUInt32LE(pcm.length, head.length - 4);
  return Buffer.concat([head, pcm]);
}

async function sendMedia(req, res, query) {
  if (query.has("playonly") && req.headers["sec-fetch-dest"] === "empty") throw new Error("only for players");
  const bytes = await talk(query.get("lang") ?? "en", Number(query.get("clips") ?? 1));
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  res.setHeader("Content-Type", "audio/wav");
  res.setHeader("Accept-Ranges", "bytes");
  if (!range) return res.end(bytes);
  const from = Number(range[1]);
  const to = Math.min(bytes.length - 1, range[2] ? Number(range[2]) : Infinity);
  res.statusCode = 206;
  res.setHeader("Content-Range", `bytes ${from}-${to}/${bytes.length}`);
  res.end(bytes.subarray(from, to + 1));
}

export async function startPage({ isolated, port, home }) {
  return listen(async (req, res) => {
    if (isolated) {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    }
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname === "/talk.wav") return sendMedia(req, res, searchParams);
    if (pathname === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        home ? await readFile(new URL(home, root)) : "<!doctype html><title>tinyasr-web tests</title>",
      );
    }
    const body = await readFile(new URL(`.${pathname}`, root));
    res.setHeader("Content-Type", TYPES[extname(pathname)] ?? "application/octet-stream");
    res.end(body);
  }, port);
}

export async function startModels() {
  const requests = [];
  const faults = { cutAt: 0, corrupt: false, encoding: false, hold: false, delay: 0 };
  const site = await listen(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    if (req.method === "OPTIONS") return res.end();
    const file = req.url.slice(1);
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    requests.push({ file, from });

    const bytes = Buffer.from(await readFile(new URL(`.cache/models/${file}`, root)));
    const isPack = file.endsWith(".tzf.gz");
    if (isPack && faults.corrupt) bytes[bytes.length >> 1] ^= 1;
    if (isPack && faults.encoding) res.setHeader("Content-Encoding", "gzip");
    if (from) {
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${from}-${bytes.length - 1}/${bytes.length}`);
    }
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Length", bytes.length - from);

    if (isPack && faults.delay) await new Promise((resolve) => setTimeout(resolve, faults.delay));
    if (isPack && faults.hold) return void res.write(bytes.subarray(0, 1_000_000));
    if (isPack && faults.cutAt > from) {
      const end = faults.cutAt;
      faults.cutAt = 0;
      return void res.write(bytes.subarray(from, end), () => setTimeout(() => res.destroy(), 200));
    }
    res.end(bytes.subarray(from));
  });
  return { ...site, requests, faults };
}
