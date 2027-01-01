import type { HelperInit } from "./helper.js";
import { LiveTranscriber } from "./live.js";
import { Native } from "./native.js";
import type { FromWorker, Request, ToWorker } from "./protocol.js";

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

const RATE = 16000;
const CHUNK = 5 * RATE;
const SPIN = 2000;
const STACK = 1 << 20;

const LIVE_BLOCKS = 8;

let native: Native;
let vad: Uint8Array;
const models = new Map<string, number>();
const cancelled = new Set<number>();
const lives = new Map<number, () => void>();
const swaps = new Map<number, (model: number) => void>();

const now = () => performance.now() / 1000;

async function startThreaded(bytes: ArrayBuffer, threads: number, helperSource: string): Promise<Native> {
  const workers: Worker[] = [];
  const url = URL.createObjectURL(new Blob([helperSource], { type: "text/javascript" }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const shared = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
    const control = new Int32Array(new SharedArrayBuffer(64));
    let runTask: (task: number, ctx: number, i: number) => void;
    const parallelFor = (n: number, task: number, ctx: number) => {
      control[1] = n;
      control[4] = task;
      control[5] = ctx;
      Atomics.store(control, 2, 0);
      Atomics.store(control, 3, 0);
      Atomics.add(control, 0, 1);
      Atomics.notify(control, 0);
      for (;;) {
        const i = Atomics.add(control, 2, 1);
        if (i >= n) break;
        runTask(task, ctx, i);
      }
      for (let k = 0, done; (done = Atomics.load(control, 3)) < threads - 1; k++) {
        if (k > SPIN) Atomics.wait(control, 3, done, 1);
      }
    };
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module, { env: { memory: shared, now, parallel_for: parallelFor } });
    const e = instance.exports as any;
    runTask = e.tinyasr_web_task;
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("helper threads did not start in time")), 10000);
      let up = 0;
      for (let k = 1; k < threads; k++) {
        const w = new Worker(url);
        workers.push(w);
        w.onerror = (ev) => {
          ev.preventDefault();
          reject(new Error(ev.message || "a helper thread failed to start"));
        };
        w.onmessage = () => {
          if (++up === threads - 1) resolve();
        };
        const init: HelperInit = {
          module,
          memory: shared,
          control,
          stackTop: e.tinyasr_alloc(STACK) + STACK,
          tls: e.tinyasr_alloc(e.__tls_size.value),
          spin: SPIN,
        };
        w.postMessage(init);
      }
    });
    return new Native(e, shared, threads);
  } catch (err) {
    for (const w of workers) w.terminate();
    throw err;
  } finally {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
  }
}

async function init(m: Extract<Request, { type: "init" }>): Promise<Native> {
  vad = new Uint8Array(m.vad);
  if (m.threaded && m.threads > 1) {
    try {
      return await startThreaded(m.threaded, m.threads, m.helper);
    } catch (err) {
      console.warn("tinyasr-web: threads are not available, using one.", err);
    }
  }
  const { instance } = await WebAssembly.instantiate(m.wasm, { env: { now } });
  return new Native(instance.exports, instance.exports.memory as WebAssembly.Memory);
}

function load(m: Extract<Request, { type: "load" }>): void {
  for (const name of m.drop) {
    native.freeModel(models.get(name)!);
    models.delete(name);
  }
  const paragraphs = m.paragraphs && new Uint8Array(m.paragraphs);
  models.set(m.model, native.loadModel(new Uint8Array(m.bytes), vad, paragraphs));
}

const channel = new MessageChannel();
const breathing: (() => void)[] = [];
channel.port1.onmessage = () => breathing.shift()!();

function breathe(): Promise<void> {
  return new Promise((resolve) => {
    breathing.push(resolve);
    channel.port2.postMessage(0);
  });
}

async function transcribeFile(m: Extract<Request, { type: "file" }> & { id: number }): Promise<boolean> {
  const { id, pcm } = m;
  const file = native.openFile(models.get(m.model)!, m.lang, m.beam);
  try {
    const total = pcm.length / RATE;
    const drain = () => {
      for (let words; (words = file.next()); ) {
        post({ id, type: "words", words, progress: Math.min(1, file.position() / total) });
      }
    };
    for (let at = 0; at < pcm.length; at += CHUNK) {
      if (cancelled.has(id)) return false;
      file.push(pcm.subarray(at, at + CHUNK));
      drain();
      await breathe();
    }
    if (cancelled.has(id)) return false;
    file.finish();
    drain();
    return true;
  } finally {
    file.free();
  }
}

async function transcribeLive(m: Extract<Request, { type: "live" }> & { id: number }): Promise<boolean> {
  const { id, audio, lang, beam } = m;
  let model = models.get(m.model)!;
  const live = new LiveTranscriber(
    (lowPower) => native.openSession(model, lang, lowPower ? 1 : beam, lowPower),
    (event) => post({ id, ...event }),
  );
  swaps.set(id, (next) => {
    model = next;
    live.upgrade();
  });
  const queue: Float32Array[] = [];
  let ended = false;
  let wake = () => {};
  lives.set(id, () => {
    ended = true;
    wake();
  });
  audio.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
    if (data) queue.push(data);
    else ended = true;
    wake();
  };
  try {
    while (!cancelled.has(id)) {
      if (queue.length) {
        const waiting = queue.reduce((n, block) => n + block.length, 0);
        live.push(concat(queue.splice(0, LIVE_BLOCKS)), waiting / RATE);
        await breathe();
      } else if (ended) {
        live.finish();
        return true;
      } else {
        await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return false;
  } finally {
    live.free();
    audio.close();
    lives.delete(id);
    swaps.delete(id);
  }
}

function concat(blocks: Float32Array[]): Float32Array {
  const out = new Float32Array(blocks.reduce((n, block) => n + block.length, 0));
  let at = 0;
  for (const block of blocks) {
    out.set(block, at);
    at += block.length;
  }
  return out;
}

self.onmessage = async ({ data: m }: MessageEvent<ToWorker>) => {
  if (m.type === "finish") {
    lives.get(m.id)?.();
    return;
  }
  if (m.type === "swap") {
    const next = models.get(m.model);
    if (next !== undefined) swaps.get(m.id)?.(next);
    return;
  }
  if (m.type === "cancel") {
    cancelled.add(m.id);
    lives.get(m.id)?.();
    return;
  }
  const started = performance.now();
  try {
    let finished = true;
    if (m.type === "init") native = await init(m);
    else if (m.type === "load") load(m);
    else if (m.type === "file") finished = await transcribeFile(m);
    else finished = await transcribeLive(m);
    const seconds = (performance.now() - started) / 1000;
    post(finished ? { id: m.id, type: "done", threads: native.threads, seconds } : { id: m.id, type: "cancelled" });
  } catch (err) {
    const fatal = err instanceof WebAssembly.RuntimeError || err instanceof RangeError;
    post({ id: m.id, type: "error", message: err instanceof Error ? err.message : String(err), fatal });
  } finally {
    cancelled.delete(m.id);
  }
};
