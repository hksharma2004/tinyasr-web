import { TinyAsrError } from "./errors.js";
import { PACKS, PARAGRAPHS, SPARK, VAD, type Asset } from "./manifest.js";

declare const __ENGINE_VERSION__: string;

const CACHE = "tinyasr-web-v1";
const PART = 4 * 1024 * 1024;
const ATTEMPTS = 4;
const STALL_MS = 20_000;

const PREFIX = "https://tinyasr-web.invalid/";
const key = (a: Asset) => PREFIX + a.sha256;
const partKey = (a: Asset, i: number) => `${key(a)}/part/${i}`;
const engineFolder = () => `engine-${__ENGINE_VERSION__}`;
const engineKey = (name: string) => `${PREFIX}${engineFolder()}/${name}`;

export type ByteProgress = (loaded: number, total: number) => void;

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE);
  } catch {
    return null;
  }
}

async function prune(cache: Cache): Promise<void> {
  const current = new Set([engineFolder(), ...[VAD, PARAGRAPHS, SPARK, ...PACKS].map((a) => a.sha256)]);
  for (const r of await cache.keys()) {
    const owner = r.url.slice(PREFIX.length).split("/")[0];
    if (!owner || !current.has(owner)) await cache.delete(r);
  }
}
let pruned = false;

async function put(cache: Cache | null, k: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (!cache) return false;
  try {
    await cache.put(k, new Response(bytes));
    return true;
  } catch (err) {
    console.warn("tinyasr-web: could not store a download; it will be fetched again next time.", err);
    return false;
  }
}

async function dropParts(cache: Cache | null, a: Asset): Promise<void> {
  if (!cache) return;
  await Promise.all(Array.from({ length: Math.ceil(a.bytes / PART) }, (_, i) => cache.delete(partKey(a, i))));
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

async function download(base: string, a: Asset, cache: Cache | null, signal: AbortSignal, onProgress: ByteProgress) {
  const url = base + a.file;
  const buf = new Uint8Array(a.bytes);
  let got = 0;
  let stored = 0;

  for (; cache && got < a.bytes; stored++) {
    const hit = await cache.match(partKey(a, stored));
    if (!hit) break;
    const part = new Uint8Array(await hit.arrayBuffer());
    if (part.length !== Math.min(PART, a.bytes - got)) break;
    buf.set(part, got);
    got += part.length;
  }
  if (got) onProgress(got, a.bytes);

  let failures = 0;
  let connected = false;
  while (got < a.bytes) {
    signal.throwIfAborted();
    const from = got;
    const attempt = new AbortController();
    const forward = () => attempt.abort(signal.reason);
    signal.addEventListener("abort", forward, { once: true });
    let timer = 0;
    const expectData = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => attempt.abort(new Error(`${url}: no data for ${STALL_MS / 1000} s`)), STALL_MS);
    };
    try {
      expectData();
      const r = await fetch(url, {
        signal: attempt.signal,
        cache: "no-store",
        headers: from ? { Range: `bytes=${from}-` } : {},
      });
      if (!r.ok) {
        await r.body?.cancel();
        const err = new TinyAsrError("download-failed", `${url}: HTTP ${r.status}`);
        if (r.status < 500 && r.status !== 408 && r.status !== 429) throw err;
        throw new Error(err.message);
      }
      if (from && r.status !== 206) got = stored = 0;
      const reader = r.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        connected = true;
        expectData();
        if (got === 0 && (value[0] !== 0x1f || (value.length > 1 && value[1] !== 0x8b))) {
          await reader.cancel();
          throw new TinyAsrError(
            "download-failed",
            `${url} is not gzip data. If you host the models yourself, serve .gz files without "Content-Encoding: gzip".`,
          );
        }
        if (got + value.length > a.bytes) {
          await reader.cancel();
          throw new TinyAsrError("checksum-mismatch", `${url} is larger than the ${a.bytes} bytes expected.`);
        }
        buf.set(value, got);
        got += value.length;
        onProgress(got, a.bytes);
        while (cache && got >= (stored + 1) * PART) {
          if (!(await put(cache, partKey(a, stored), buf.slice(stored * PART, (stored + 1) * PART)))) cache = null;
          stored++;
        }
      }
      if (got < a.bytes) throw new Error(`${url}: connection closed early`);
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof TinyAsrError) throw err;
      failures = got > from ? 1 : failures + 1;
      if (navigator.onLine === false && (!connected || failures >= ATTEMPTS)) {
        throw new TinyAsrError("offline", `This device is offline, so ${url} could not be downloaded.`, { cause: err });
      }
      if (failures >= ATTEMPTS) {
        throw new TinyAsrError("download-failed", `Could not download ${url}`, { cause: err });
      }
      if (got === from && failures === ATTEMPTS - 1) got = stored = 0;
      await pause(500 * 2 ** (failures - 1), signal);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", forward);
    }
  }
  return buf;
}

async function load(base: string, a: Asset, signal: AbortSignal, onProgress: ByteProgress) {
  const cache = await openCache();
  if (cache && !pruned) {
    pruned = true;
    await prune(cache).catch(() => {});
  }
  const hit = await cache?.match(key(a));
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (bytes.length === a.bytes) {
      onProgress(a.bytes, a.bytes);
      return bytes;
    }
  }
  for (let last = false; ; last = true) {
    const bytes = await download(base, a, cache, signal, onProgress);
    const sum = await sha256(bytes);
    if (sum === null || sum === a.sha256) {
      await put(cache, key(a), bytes);
      await dropParts(cache, a);
      return bytes;
    }
    await dropParts(cache, a);
    if (last) throw new TinyAsrError("checksum-mismatch", `${base + a.file} is not the file this version expects.`);
  }
}

interface Running {
  promise: Promise<Uint8Array<ArrayBuffer>>;
  controller: AbortController;
  listeners: Set<ByteProgress>;
  waiting: number;
  loaded: number;
}
const running = new Map<string, Running>();

export async function fetchAsset(
  base: string,
  a: Asset,
  signal?: AbortSignal,
  onProgress?: ByteProgress,
): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  const id = base + a.sha256;
  let r = running.get(id);
  if (!r) {
    const controller = new AbortController();
    const listeners = new Set<ByteProgress>();
    const entry: Running = { controller, listeners, waiting: 0, loaded: 0, promise: null! };
    entry.promise = load(base, a, controller.signal, (n, total) => {
      entry.loaded = n;
      for (const f of listeners) f(n, total);
    }).finally(() => {
      if (running.get(id) === entry) running.delete(id);
    });
    entry.promise.catch(() => {});
    running.set(id, entry);
    r = entry;
  }
  const mine = r;
  mine.waiting++;
  if (onProgress) {
    mine.listeners.add(onProgress);
    if (mine.loaded) onProgress(mine.loaded, a.bytes);
  }
  try {
    return await abortable(mine.promise, signal);
  } finally {
    if (onProgress) mine.listeners.delete(onProgress);
    if (--mine.waiting === 0 && signal?.aborted) {
      if (running.get(id) === mine) running.delete(id);
      mine.controller.abort(signal.reason);
    }
  }
}

export function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function saveEngine(name: string, bytes: ArrayBuffer): Promise<void> {
  const cache = await openCache();
  if (cache && !(await cache.match(engineKey(name)))) await put(cache, engineKey(name), new Uint8Array(bytes));
}

export async function savedEngine(name: string): Promise<ArrayBuffer | undefined> {
  const cache = await openCache();
  return (await cache?.match(engineKey(name)))?.arrayBuffer();
}

export async function isEngineStored(name: string): Promise<boolean> {
  const cache = await openCache();
  return !!(await cache?.match(engineKey(name))) && isStored(VAD);
}

export async function isStored(a: Asset): Promise<boolean> {
  const cache = await openCache();
  return !!(await cache?.match(key(a)));
}

export async function clearCache(): Promise<void> {
  await globalThis.caches?.delete(CACHE);
}

export async function gunzip(gz: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
