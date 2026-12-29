import { engine, type LiveRun } from "./engine.js";
import { TinyAsrError } from "./errors.js";
import { resolveLanguage } from "./languages.js";
import type { LiveWord } from "./live.js";
import type { Update } from "./protocol.js";

declare const __CAPTURE_SOURCE__: string;

export type RecognizerState = "idle" | "starting" | "listening" | "stopping";

export interface RecognizerEvents {
  partial: LiveWord[];
  final: LiveWord[];
  turnEnd: { at: number; probability: number };
  state: RecognizerState;
  error: Error;
}

export interface StartOptions {
  stream?: MediaStream;
  microphone?: MediaTrackConstraints;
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

  constructor(
    private readonly lang: string,
    private readonly beam: number,
  ) {}

  get state(): RecognizerState {
    return this.current;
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

  private async open(options: StartOptions): Promise<void> {
    const opening = Capture.open(options, () => this.lost());
    try {
      const [capture, asr] = await Promise.all([opening, engine()]);
      const { code, pack } = resolveLanguage(this.lang);
      const run = asr.transcribeLive({
        pack,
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
    this.setState("idle");
  }

  private receive(update: Update): void {
    if (update.type === "partial") this.emit("partial", update.words);
    else if (update.type === "final") this.emit("final", update.words);
    else if (update.type === "turnEnd") this.emit("turnEnd", { at: update.at, probability: update.probability });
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

class Capture {
  private constructor(
    readonly audio: MessagePort,
    private readonly context: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
    private readonly release: () => void,
  ) {}

  static async open({ stream, microphone }: StartOptions, onLost: () => void): Promise<Capture> {
    const context = new AudioContext();
    const url = URL.createObjectURL(new Blob([__CAPTURE_SOURCE__], { type: "text/javascript" }));
    let owned: MediaStream | null = null;
    try {
      const [input] = await Promise.all([
        stream ?? openMicrophone(microphone).then((s) => (owned = s)),
        context.audioWorklet.addModule(url),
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
      document.addEventListener("visibilitychange", resume);
      return new Capture(port2, context, source, node, () => {
        track.removeEventListener("ended", onLost);
        context.removeEventListener("statechange", resume);
        document.removeEventListener("visibilitychange", resume);
        player.srcObject = null;
        stopTracks(owned);
      });
    } catch (err) {
      stopTracks(owned);
      void context.close();
      throw err;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  end(): void {
    this.node.port.postMessage("end");
  }

  close(): void {
    this.release();
    this.source.disconnect();
    if (this.context.state !== "closed") void this.context.close();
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
