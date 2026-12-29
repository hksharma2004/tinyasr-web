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

export async function startPage({ isolated, port, home }) {
  return listen(async (req, res) => {
    if (isolated) {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    }
    const { pathname } = new URL(req.url, "http://localhost");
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
  const faults = { cutAt: 0, corrupt: false, encoding: false, hold: false };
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
