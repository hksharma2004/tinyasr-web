import { TinyAsrError } from "./errors.js";
import { MODEL_BASE, PARAGRAPHS, SPARK, VAD, type Asset, type Pack } from "./manifest.js";
import type { FromWorker, Request, Update } from "./protocol.js";
import { abortable, fetchAsset, gunzip, isEngineStored, isStored, saveEngine, savedEngine, type ByteProgress } from "./store.js";

declare const __WORKER_SOURCE__: string;
declare const __HELPER_SOURCE__: string;

export interface Config {
  modelBase?: string;
  wasmBase?: string;
  threads?: number;
}

let config: Config = {};
let current: Promise<Engine> | null = null;

export function configure(options: Config): void {
  if (current) throw new Error("tinyasr-web: call configure() before anything else, or after dispose().");
  config = { ...config, ...options };
}

export const modelBase = () => (config.modelBase ? new URL(config.modelBase, document.baseURI).href : MODEL_BASE);

const packageFile = (name: string, url: () => URL) =>
  config.wasmBase ? new URL(name, new URL(config.wasmBase, document.baseURI)) : url();

const sparkUrl = () => packageFile(SPARK.file, () => new URL("./wasm/spark-en.tzf.bin", import.meta.url));

function fetchModel(asset: Asset, signal?: AbortSignal, onProgress?: ByteProgress) {
  if (asset === SPARK) return fetchAsset("", { ...SPARK, file: sparkUrl().href }, signal, onProgress);
  return fetchAsset(modelBase(), asset, signal, onProgress);
}

const RELAXED = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253,
  128, 2, 11,
]);

const wasmUrl = {
  "tinyasr.wasm": () => new URL("./wasm/tinyasr.wasm", import.meta.url),
  "tinyasr-relaxed.wasm": () => new URL("./wasm/tinyasr-relaxed.wasm", import.meta.url),
  "tinyasr-mt.wasm": () => new URL("./wasm/tinyasr-mt.wasm", import.meta.url),
  "tinyasr-mt-relaxed.wasm": () => new URL("./wasm/tinyasr-mt-relaxed.wasm", import.meta.url),
};

const wasmName = (threaded: boolean) =>
  `tinyasr${threaded ? "-mt" : ""}${WebAssembly.validate(RELAXED) ? "-relaxed" : ""}.wasm` as const;

async function downloadWasm(name: ReturnType<typeof wasmName>): Promise<ArrayBuffer> {
  const url = packageFile(name, wasmUrl[name]);
  const fail = (why: string, cause?: unknown) =>
    new TinyAsrError("download-failed", `Could not load the engine from ${url} (${why}). See configure({ wasmBase }).`, {
      cause,
    });
  const r = await fetch(url).catch((err) => {
    if (navigator.onLine) throw fail("network error", err);
    throw new TinyAsrError("offline", `This device is offline, so ${url} could not be downloaded.`, { cause: err });
  });
  if (!r.ok) throw fail(`HTTP ${r.status}`);
  const bytes = await r.arrayBuffer();
  if (new DataView(bytes).getUint32(0) !== 0x0061736d) throw fail("not a WebAssembly file");
  return bytes;
}

async function fetchWasm(threaded: boolean): Promise<ArrayBuffer> {
  const name = wasmName(threaded);
  try {
    const bytes = await downloadWasm(name);
    await saveEngine(name, bytes);
    return bytes;
  } catch (err) {
    const saved = await savedEngine(name);
    if (saved) return saved;
    throw err;
  }
}

interface Pending {
  resolve(m: Done): void;
  reject(err: unknown): void;
  onUpdate?: ((update: Update) => void) | undefined;
}

type Done = Extract<FromWorker, { type: "done" }>;

export interface ModelChoice {
  pack: Pack;
  paragraphs?: boolean;
}

export interface FileJob extends ModelChoice {
  lang: string;
  pcm: Float32Array<ArrayBuffer>;
  beam: number;
  signal?: AbortSignal | undefined;
  onUpdate(update: Update): void;
}

export interface LiveJob extends ModelChoice {
  lang: string;
  audio: MessagePort;
  beam: number;
  onUpdate(update: Update): void;
}

export interface LiveRun {
  done: Promise<unknown>;
  finish(): void;
  upgrade(choice: ModelChoice): Promise<void>;
}

export class Engine {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private files: Promise<unknown> = Promise.resolve();
  private loading: Promise<unknown> = Promise.resolve();
  private readonly users = new Map<string, number>();
  private closed = false;

  private constructor(private readonly worker: Worker) {
    worker.onmessage = (ev: MessageEvent<FromWorker>) => this.receive(ev.data);
    worker.onerror = (ev) => {
      ev.preventDefault();
      this.fail(new TinyAsrError("engine-failed", ev.message || "The recognizer's worker could not start."));
    };
  }

  static async start(signal?: AbortSignal): Promise<Engine> {
    const wanted = config.threads ?? Math.min(4, navigator.hardwareConcurrency || 1);
    const isolated = globalThis.crossOriginIsolated && typeof SharedArrayBuffer === "function";
    if (wanted > 1 && !isolated) {
      console.info(
        "tinyasr-web: using one thread. To use several, serve the page with the headers " +
          '"Cross-Origin-Opener-Policy: same-origin" and "Cross-Origin-Embedder-Policy: require-corp".',
      );
    }
    const threads = isolated ? Math.max(1, Math.floor(wanted)) : 1;
    const [wasm, threaded, vad] = await Promise.all([
      fetchWasm(false),
      threads > 1 ? fetchWasm(true).catch(() => null) : null,
      fetchAsset(modelBase(), VAD, signal).then(gunzip),
    ]);
    const url = URL.createObjectURL(new Blob([__WORKER_SOURCE__], { type: "text/javascript" }));
    const engine = new Engine(new Worker(url, { name: "tinyasr" }));
    try {
      await engine.call({ type: "init", wasm, threaded, threads, helper: __HELPER_SOURCE__, vad }, [
        wasm,
        vad,
        ...(threaded ? [threaded] : []),
      ]);
      return engine;
    } catch (err) {
      engine.close();
      throw err;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private receive(m: FromWorker): void {
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.type !== "done" && m.type !== "cancelled" && m.type !== "error") return p.onUpdate?.(m);
    this.pending.delete(m.id);
    if (m.type === "done") p.resolve(m);
    else if (m.type === "cancelled") p.reject(new DOMException("Cancelled", "AbortError"));
    else {
      const err = new TinyAsrError("engine-failed", m.message);
      p.reject(err);
      if (m.fatal) this.fail(err);
    }
  }

  private fail(err: TinyAsrError): void {
    this.close();
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  close(): void {
    this.closed = true;
    this.worker.terminate();
    if (active === this) {
      active = null;
      current = null;
    }
  }

  dispose(): void {
    this.fail(new TinyAsrError("engine-failed", "The recognizer was disposed."));
  }

  private call(
    request: Request,
    transfer: Transferable[],
    onUpdate?: Pending["onUpdate"],
    signal?: AbortSignal,
  ): Promise<Done> {
    if (this.closed) return Promise.reject(new TinyAsrError("engine-failed", "The recognizer was disposed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const cancel = () => this.worker.postMessage({ type: "cancel", id });
      const settle = () => signal?.removeEventListener("abort", cancel);
      this.pending.set(id, {
        resolve: (m) => (settle(), resolve(m)),
        reject: (e) => (settle(), reject(e)),
        onUpdate,
      });
      signal?.addEventListener("abort", cancel, { once: true });
      this.worker.postMessage({ ...request, id }, transfer);
    });
  }

  private async hold(choice: ModelChoice, signal?: AbortSignal): Promise<string> {
    const model = choice.pack.file + (choice.paragraphs ? "+paragraphs" : "");
    const loaded = this.loading.then(async () => {
      if (!this.users.has(model)) await this.load(model, choice, signal);
      this.users.set(model, this.users.get(model)! + 1);
    });
    this.loading = loaded.catch(() => {});
    await loaded;
    return model;
  }

  private letGo(model: string): void {
    this.users.set(model, this.users.get(model)! - 1);
  }

  private async withModel<T>(choice: ModelChoice, signal: AbortSignal | undefined, use: (model: string) => Promise<T>) {
    const model = await this.hold(choice, signal);
    try {
      return await use(model);
    } finally {
      this.letGo(model);
    }
  }

  private async load(model: string, { pack, paragraphs }: ModelChoice, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const unpack = async (asset: Asset) => gunzip(await fetchModel(asset, signal));
    const [bytes, extra] = await Promise.all([unpack(pack), paragraphs ? unpack(PARAGRAPHS) : null]);
    const drop = [...this.users].filter(([, users]) => users === 0).map(([name]) => name);
    for (const name of drop) this.users.delete(name);
    await this.call({ type: "load", model, bytes, paragraphs: extra, drop }, extra ? [bytes, extra] : [bytes]);
    this.users.set(model, 0);
  }

  transcribeFile(job: FileJob): Promise<Done> {
    const { signal, lang, beam, pcm } = job;
    const result = this.files.then(() =>
      this.withModel(job, signal, (model) => {
        signal?.throwIfAborted();
        const onUpdate = (update: Update) => {
          if (!signal?.aborted) job.onUpdate(update);
        };
        return this.call({ type: "file", model, lang, beam, pcm }, [pcm.buffer], onUpdate, signal);
      }),
    );
    this.files = result.catch(() => {});
    return abortable(result, signal);
  }

  transcribeLive(job: LiveJob): LiveRun {
    const { lang, beam, audio } = job;
    let id = 0;
    let finished = false;
    const finish = () => {
      finished = true;
      if (id) this.worker.postMessage({ type: "finish", id });
    };
    let ended = false;
    const done = this.withModel(job, undefined, (model) => {
      id = this.nextId;
      const running = this.call({ type: "live", model, lang, beam, audio }, [audio], job.onUpdate);
      if (finished) finish();
      return running;
    });
    const settled = done.then(
      () => void (ended = true),
      () => void (ended = true),
    );
    const upgrade = async (choice: ModelChoice) => {
      if (ended) return;
      const model = await this.hold(choice);
      if (ended || !id) return this.letGo(model);
      this.worker.postMessage({ type: "swap", id, model });
      void settled.then(() => this.letGo(model));
    };
    return { done, finish, upgrade };
  }

  isLoaded(pack: Pack): boolean {
    return this.users.has(pack.file);
  }
}

let active: Engine | null = null;

export function engine(): Promise<Engine> {
  if (!current) {
    const p: Promise<Engine> = Engine.start().then(
      (e) => {
        if (current === p) active = e;
        else e.close();
        return e;
      },
      (err) => {
        if (current === p) current = null;
        throw err;
      },
    );
    current = p;
  }
  return current;
}

export function dispose(): void {
  const e = active;
  active = null;
  current = null;
  e?.dispose();
}

export async function isEngineReady(): Promise<boolean> {
  return !!active || isEngineStored(wasmName(false));
}

export async function ensurePack(pack: Pack, signal?: AbortSignal, onProgress?: ByteProgress): Promise<void> {
  if (active?.isLoaded(pack)) return;
  await fetchModel(pack, signal, onProgress);
}

export async function hasPack(pack: Pack): Promise<boolean> {
  return !!active?.isLoaded(pack) || isStored(pack);
}
