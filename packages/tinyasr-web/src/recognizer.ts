import { engine, ensurePack, type LiveRun } from "./engine.js";
import { TinyAsrError } from "./errors.js";
import { resolveLanguage } from "./languages.js";
import type { LiveWord } from "./live.js";
import { SPARK } from "./manifest.js";
import type { Progress } from "./preload.js";
import type { Update } from "./protocol.js";

declare const __CAPTURE_SOURCE__: string;

export type RecognizerState = "idle" | "starting" | "listening" | "stopping";

export type RecognizerModel = "spark" | "full";

export interface RecognizerEvents {
  partial: LiveWord[];
  final: LiveWord[];
  turnEnd: { at: number; probability: number };
  state: RecognizerState;
  upgrade: RecognizerModel;
  error: Error;
}

export interface StartOptions {
  stream?: MediaStream;
  microphone?: MediaTrackConstraints;
  context?: AudioContext;
}

type Listener<K extends keyof RecognizerEvents> = (event: RecognizerEvents[K]) => void;

const RAW_VOICE: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};
const FLUSH_TIMEOUT = 1000;

export class Recognizer {
  private readonly listeners: { [K in keyof RecognizerEvents]?: Set<Listener<K>> } = {};
  private current: RecognizerState = "idle";
  private capture: Capture | null = null;
  private run: LiveRun | null = null;
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private using: RecognizerModel;
  private fullReady = false;
  private upgrading: Promise<void> | null = null;

  constructor(
    private readonly lang: string,
    private readonly beam: number,
    spark = false,
    private readonly onProgress?: (p: Progress) => void,
  ) {
    this.using = spark ? "spark" : "full";
    if (spark) this.upgrade();
  }

  get state(): RecognizerState {
    return this.current;
  }

  get model(): RecognizerModel {
    return this.using;
  }

  get time(): number {
    return this.capture?.time ?? 0;
  }

  on<K extends keyof RecognizerEvents>(event: K, listener: Listener<K>): () => void {
    const listeners = ((this.listeners[event] as Set<Listener<K>> | undefined) ??= new Set<Listener<K>>() as never) as Set<
      Listener<K>
    >;
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  start(options: StartOptions = {}): Promise<void> {
    if (this.current !== "idle") {
      return Promise.reject(new Error(`tinyasr-web: start() was called while ${this.current}.`));
    }
    this.setState("starting");
    this.starting = this.open(options);
    return this.starting;
  }

  stop(): Promise<void> {
    this.stopping ??= this.finish().finally(() => (this.stopping = null));
    return this.stopping;
  }

  private upgrade(): void {
    if (this.upgrading || this.fullReady) return;
    const { pack } = resolveLanguage(this.lang);
    const report = (n: number, total: number) => this.onProgress?.({ phase: "upgrade", progress: n / total });
    this.upgrading = ensurePack(pack, undefined, report).then(
      () => {
        this.fullReady = true;
        if (this.run) void this.run.upgrade({ pack }).catch((err) => this.upgradeFailed(err));
        else this.useFull();
      },
      (err) => this.upgradeFailed(err),
    );
  }

  private upgradeFailed(err: unknown): void {
    this.upgrading = null;
    this.fullReady = false;
    console.warn("tinyasr-web: could not switch to the full model; it will try again on the next start().", err);
  }

  private useFull(): void {
    if (this.using === "full") return;
    this.using = "full";
    this.emit("upgrade", "full");
  }

  private async open(options: StartOptions): Promise<void> {
    const opening = Capture.open(options, () => this.lost());
    try {
      if (this.using === "spark") this.upgrade();
      const [capture, asr] = await Promise.all([opening, engine()]);
      const { code, pack } = resolveLanguage(this.lang);
      if (this.fullReady) this.useFull();
      const run = asr.transcribeLive({
        pack: this.using === "spark" ? SPARK : pack,
        lang: code,
        beam: this.beam,
        audio: capture.audio,
        onUpdate: (update) => this.receive(update),
      });
      this.capture = capture;
      this.run = run;
      run.done.catch((err) => this.fail(run, err));
      this.setState("listening");
    } catch (err) {
      opening.then((capture) => capture.close()).catch(() => {});
      this.setState("idle");
      throw err;
    }
  }

  private async finish(): Promise<void> {
    await this.starting?.catch(() => {});
    const { capture, run } = this;
    if (!capture || !run) return;
    this.setState("stopping");
    capture.end();
    const timer = setTimeout(run.finish, FLUSH_TIMEOUT);
    await run.done.catch(() => {});
    clearTimeout(timer);
    this.release(run);
  }

  private lost(): void {
    if (this.current !== "listening") return;
    this.emit("error", new TinyAsrError("microphone-lost", "The microphone was disconnected or turned off."));
    void this.stop();
  }

  private fail(run: LiveRun, err: Error): void {
    if (this.run !== run) return;
    this.release(run);
    this.emit("error", err);
  }

  private release(run: LiveRun): void {
    if (this.run !== run) return;
    this.capture?.close();
    this.capture = null;
    this.run = null;
    if (this.fullReady) this.useFull();
    this.setState("idle");
  }

  private receive(update: Update): void {
    if (update.type === "partial") this.emit("partial", update.words);
    else if (update.type === "final") this.emit("final", update.words);
    else if (update.type === "turnEnd") this.emit("turnEnd", { at: update.at, probability: update.probability });
    else if (update.type === "upgraded") this.useFull();
  }

  private setState(state: RecognizerState): void {
    if (state === this.current) return;
    this.current = state;
    this.emit("state", state);
  }

  private emit<K extends keyof RecognizerEvents>(event: K, value: RecognizerEvents[K]): void {
    for (const listener of [...((this.listeners[event] as Set<Listener<K>> | undefined) ?? [])]) {
      try {
        listener(value);
      } catch (err) {
        reportError(err);
      }
    }
  }
}

const prepared = new WeakMap<AudioContext, Promise<void>>();

function prepare(context: AudioContext): Promise<void> {
  const known = prepared.get(context);
  if (known) return known;
  const url = URL.createObjectURL(new Blob([__CAPTURE_SOURCE__], { type: "text/javascript" }));
  const loading = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
  prepared.set(context, loading);
  loading.catch(() => prepared.delete(context));
  return loading;
}

class Capture {
  private readonly startedAt: number;

  private constructor(
    readonly audio: MessagePort,
    private readonly context: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
    private readonly release: () => void,
  ) {
    this.startedAt = context.currentTime;
  }

  get time(): number {
    return this.context.currentTime - this.startedAt;
  }

  static async open(options: StartOptions, onLost: () => void): Promise<Capture> {
    const { stream, microphone } = options;
    const context = options.context ?? new AudioContext();
    const close = () => {
      if (!options.context && context.state !== "closed") void context.close();
    };
    let owned: MediaStream | null = null;
    try {
      const [input] = await Promise.all([
        stream ?? openMicrophone(microphone).then((s) => (owned = s)),
        prepare(context),
      ]);
      const track = input.getAudioTracks()[0];
      if (!track) throw new TinyAsrError("microphone-unavailable", "The stream has no audio track.");

      const node = new AudioWorkletNode(context, "tinyasr-capture", {
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      const { port1, port2 } = new MessageChannel();
      node.port.postMessage(port1, [port1]);
      const player = new Audio();
      player.muted = true;
      player.srcObject = input;
      const source = context.createMediaStreamSource(input);
      source.connect(node);

      const resume = () => {
        if (context.state !== "running" && context.state !== "closed") context.resume().catch(() => {});
      };
      resume();
      track.addEventListener("ended", onLost);
      context.addEventListener("statechange", resume);
      const wake = ["visibilitychange", "click", "keydown"];
      for (const event of wake) document.addEventListener(event, resume);
      return new Capture(port2, context, source, node, () => {
        track.removeEventListener("ended", onLost);
        context.removeEventListener("statechange", resume);
        for (const event of wake) document.removeEventListener(event, resume);
        player.srcObject = null;
        stopTracks(owned);
        close();
      });
    } catch (err) {
      stopTracks(owned);
      close();
      throw err;
    }
  }

  end(): void {
    this.node.port.postMessage("end");
  }

  close(): void {
    this.source.disconnect();
    this.release();
  }
}

function stopTracks(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

async function openMicrophone(constraints: MediaTrackConstraints = {}): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new TinyAsrError("microphone-unavailable", "The microphone needs a secure page (https or localhost).");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...RAW_VOICE, ...constraints } });
  } catch (cause) {
    const denied = cause instanceof DOMException && ["NotAllowedError", "SecurityError"].includes(cause.name);
    throw denied
      ? new TinyAsrError("microphone-denied", "The microphone was not allowed.", { cause })
      : new TinyAsrError("microphone-unavailable", "No usable microphone was found.", { cause });
  }
}
