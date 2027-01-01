import { TinyAsrError, type TinyAsrErrorCode } from "./errors.js";
import { wordsToText, type Word } from "./format.js";
import { resolveLanguage } from "./languages.js";
import { isDownloaded, preload, prepare } from "./preload.js";
import { Recognizer } from "./recognizer.js";

export type SpeechErrorCode =
  | "no-speech"
  | "aborted"
  | "audio-capture"
  | "network"
  | "not-allowed"
  | "service-not-allowed"
  | "language-not-supported";

export interface SpeechAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

export interface SpeechResult extends ReadonlyArray<SpeechAlternative> {
  readonly isFinal: boolean;
  item(index: number): SpeechAlternative;
}

export interface SpeechResultList extends ReadonlyArray<SpeechResult> {
  item(index: number): SpeechResult;
}

export class SpeechResultEvent extends Event {
  constructor(
    readonly resultIndex: number,
    readonly results: SpeechResultList,
  ) {
    super("result");
  }
}

export class SpeechErrorEvent extends Event {
  constructor(
    readonly error: SpeechErrorCode,
    readonly message: string,
  ) {
    super("error");
  }
}

export interface SpeechLanguages {
  langs: string[];
}

export type SpeechEngine = "browser" | "device";

type Handler<E extends Event = Event> = ((event: E) => void) | null;

const EVENTS = [
  "start",
  "audiostart",
  "soundstart",
  "speechstart",
  "speechend",
  "soundend",
  "audioend",
  "result",
  "nomatch",
  "error",
  "end",
  "fallback",
] as const;

type EventType = (typeof EVENTS)[number];

interface BrowserRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
}

type BrowserRecognitionClass = new () => BrowserRecognition;

interface BrowserResultEvent extends Event {
  readonly resultIndex: number;
  readonly results: ArrayLike<ArrayLike<SpeechAlternative> & { readonly isFinal: boolean }>;
}

interface BrowserErrorEvent extends Event {
  readonly error: string;
  readonly message?: string;
}

interface Resume {
  finals: SpeechResult[];
  seen: ReadonlySet<EventType>;
  speaking: boolean;
}

const HANDOVER = new Set(["network", "service-not-allowed", "language-not-supported"]);
const BROWSER_START_MS = 4000;

const CODES: Record<TinyAsrErrorCode, SpeechErrorCode> = {
  "microphone-denied": "not-allowed",
  "microphone-unavailable": "audio-capture",
  "microphone-lost": "audio-capture",
  "audio-unavailable": "audio-capture",
  "unsupported-language": "language-not-supported",
  offline: "network",
  "download-failed": "network",
  "checksum-mismatch": "network",
  "decode-failed": "service-not-allowed",
  "engine-failed": "service-not-allowed",
};

const NO_SPEECH_MS = 8000;
const PHRASE_PAUSE_MS = 1500;
const OPENING = /^["'“”‘’«»([¿¡]+/;
const CLOSING = /[.,!?;:…"'“”‘’«»)\]।॥。、，！？؟،؛۔]+$/;

export class SpeechRecognition extends EventTarget {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  processLocally = true;
  punctuation = true;
  instant = false;

  onstart: Handler = null;
  onaudiostart: Handler = null;
  onsoundstart: Handler = null;
  onspeechstart: Handler = null;
  onspeechend: Handler = null;
  onsoundend: Handler = null;
  onaudioend: Handler = null;
  onresult: Handler<SpeechResultEvent> = null;
  onnomatch: Handler = null;
  onerror: Handler<SpeechErrorEvent> = null;
  onend: Handler = null;
  onfallback: Handler = null;

  private session: Session | BrowserSession | null = null;

  constructor() {
    super();
    for (const type of EVENTS) {
      this.addEventListener(type, (event) => (this[`on${type}`] as Handler)?.call(this, event));
    }
  }

  static async available({ langs }: SpeechLanguages): Promise<"available" | "downloadable" | "unavailable"> {
    try {
      const saved = await Promise.all(langs.map(isDownloaded));
      return saved.every(Boolean) ? "available" : "downloadable";
    } catch {
      return "unavailable";
    }
  }

  static async install({ langs }: SpeechLanguages): Promise<boolean> {
    try {
      await Promise.all(langs.map((lang) => preload(lang)));
      return true;
    } catch {
      return false;
    }
  }

  get engine(): SpeechEngine | null {
    return this.session?.engine ?? null;
  }

  start(track?: MediaStreamTrack): void {
    if (this.session) throw new DOMException("Recognition has already started.", "InvalidStateError");
    const given = track instanceof MediaStreamTrack ? track : undefined;
    if (given && (given.kind !== "audio" || given.readyState !== "live")) {
      throw new DOMException("start() needs a live audio track.", "InvalidStateError");
    }
    const release = () => (this.session = null);
    const Browser = this.processLocally || !navigator.onLine ? null : browserRecognition();
    this.session = Browser ? new BrowserSession(this, Browser, given, release) : new Session(this, given, release);
  }

  stop(): void {
    this.session?.stop();
  }

  abort(): void {
    this.session?.abort();
  }
}

class BrowserSession {
  private readonly browser: BrowserRecognition;
  private readonly seen = new Set<EventType>();
  private device: Session | null = null;
  private finals: SpeechResult[] = [];
  private speaking = false;
  private stopped = false;
  private failed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly target: SpeechRecognition,
    Browser: BrowserRecognitionClass,
    private readonly track: MediaStreamTrack | undefined,
    private readonly release: () => void,
  ) {
    const browser = new Browser();
    browser.lang = target.lang || document.documentElement.lang || navigator.language;
    browser.continuous = target.continuous;
    browser.interimResults = target.interimResults;
    browser.maxAlternatives = target.maxAlternatives;
    for (const type of EVENTS) {
      if (type === "result" || type === "error" || type === "end" || type === "fallback") continue;
      browser.addEventListener(type, () => this.pass(type));
    }
    browser.addEventListener("result", (event) => this.result(event as BrowserResultEvent));
    browser.addEventListener("error", (event) => this.error(event as BrowserErrorEvent));
    browser.addEventListener("end", () => this.end());
    this.browser = browser;
    try {
      if (track) browser.start(track);
      else browser.start();
    } catch {
      queueMicrotask(() => this.handOver());
      return;
    }
    this.waitForStart();
  }

  get engine(): SpeechEngine {
    return this.device ? "device" : "browser";
  }

  stop(): void {
    if (this.device) return this.device.stop();
    this.stopped = true;
    this.browser.stop();
  }

  abort(): void {
    if (this.device) return this.device.abort();
    this.stopped = true;
    this.browser.abort();
  }

  private waitForStart(): void {
    this.timer = setTimeout(async () => {
      if (this.seen.has("start") || this.device || this.stopped) return;
      const asking =
        !this.track &&
        (await navigator.permissions
          ?.query({ name: "microphone" as PermissionName })
          .then((status) => status.state === "prompt")
          .catch(() => false));
      if (this.seen.has("start") || this.device || this.stopped) return;
      if (asking) this.waitForStart();
      else this.handOver();
    }, BROWSER_START_MS);
  }

  private pass(type: EventType): void {
    if (this.device) return;
    if (type === "start") clearTimeout(this.timer);
    this.seen.add(type);
    if (type === "speechstart") this.speaking = true;
    if (type === "speechend") this.speaking = false;
    this.target.dispatchEvent(new Event(type));
  }

  private result({ resultIndex, results }: BrowserResultEvent): void {
    if (this.device) return;
    const copied = Array.from(results, (found) =>
      Object.assign(
        withItem(Array.from(found, ({ transcript, confidence }) => ({ transcript, confidence }))),
        { isFinal: found.isFinal },
      ),
    );
    this.finals = copied.filter((found) => found.isFinal);
    this.target.dispatchEvent(new SpeechResultEvent(resultIndex, withItem(copied) as SpeechResultList));
  }

  private error({ error, message }: BrowserErrorEvent): void {
    if (this.device) return;
    if (HANDOVER.has(error) && !this.stopped && (this.target.continuous || !this.finals.length)) {
      return this.handOver();
    }
    this.failed = true;
    this.target.dispatchEvent(new SpeechErrorEvent(error as SpeechErrorCode, message ?? ""));
  }

  private handOver(): void {
    if (this.device || this.stopped) return;
    clearTimeout(this.timer);
    const seen = new Set(this.seen);
    if (seen.has("audioend")) seen.delete("audiostart");
    const resume = { finals: this.finals, seen, speaking: this.speaking };
    this.device = new Session(this.target, this.track, this.release, resume);
    this.target.dispatchEvent(new Event("fallback"));
    this.browser.abort();
  }

  private end(): void {
    if (this.device) return;
    if (!this.seen.has("start") && !this.stopped && !this.failed) return this.handOver();
    clearTimeout(this.timer);
    this.release();
    this.target.dispatchEvent(new Event("end"));
  }
}

class Session {
  readonly engine = "device";
  private readonly lang: string;
  private readonly continuous: boolean;
  private readonly interim: boolean;
  private readonly punctuation: boolean;
  private readonly instant: boolean;
  private readonly loading = new AbortController();
  private readonly finals: SpeechResult[] = [];
  private mic: Recognizer | null = null;
  private listening = false;
  private speaking = false;
  private closed = false;
  private settled = false;
  private showed = false;
  private held: Word[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly seen: ReadonlySet<EventType>;

  constructor(
    private readonly target: SpeechRecognition,
    track: MediaStreamTrack | undefined,
    private readonly release: () => void,
    resume?: Resume,
  ) {
    this.lang = target.lang || document.documentElement.lang || navigator.language;
    this.continuous = target.continuous;
    this.interim = target.interimResults;
    this.punctuation = target.punctuation;
    this.instant = target.instant;
    this.seen = resume?.seen ?? new Set();
    if (resume) {
      this.finals.push(...resume.finals);
      this.speaking = resume.speaking;
    }
    void this.open(track);
  }

  stop(): void {
    if (this.closed || this.settled) return;
    this.finish();
  }

  abort(): void {
    if (this.closed) return;
    this.settled = true;
    this.held = [];
    this.finish();
    queueMicrotask(() => {
      this.fail("aborted", "Recognition was aborted.");
      this.end();
    });
  }

  private finish(): void {
    clearTimeout(this.timer);
    if (this.mic) void this.mic.stop();
    else this.loading.abort();
  }

  private async open(track: MediaStreamTrack | undefined): Promise<void> {
    try {
      const spark = await prepare(this.lang, { signal: this.loading.signal, instant: this.instant });
      this.loading.signal.throwIfAborted();
      const mic = new Recognizer(resolveLanguage(this.lang).code, 0, spark);
      mic.on("partial", (words) => this.draft(words));
      mic.on("final", (words) => this.settle(words));
      mic.on("turnEnd", () => this.endSoon());
      mic.on("error", (err) => this.report(err));
      mic.on("state", (state) => {
        if (state === "listening") this.opened();
        if (state === "idle" && this.listening) queueMicrotask(() => this.end());
      });
      this.mic = mic;
      await mic.start(track ? { stream: new MediaStream([track]) } : {});
    } catch (err) {
      if (!this.loading.signal.aborted) this.report(err);
      this.end();
    }
  }

  private opened(): void {
    this.listening = true;
    if (this.closed) return;
    if (!this.seen.has("start")) this.emit("start");
    if (!this.seen.has("audiostart")) this.emit("audiostart");
    if (this.continuous) return;
    this.timer = setTimeout(() => {
      this.fail("no-speech", "No speech was heard.");
      this.stop();
    }, NO_SPEECH_MS);
  }

  private draft(words: Word[]): void {
    if (this.settled) return;
    const all = [...this.held, ...words];
    if (!all.length && !this.showed) return;
    if (words.length) this.heard();
    else this.endSoon();
    this.showInterim(all);
  }

  private settle(words: Word[]): void {
    if (this.settled || !words.length) return;
    this.heard();
    if (this.continuous) this.addFinal(words);
    else this.held.push(...words);
  }

  private endSoon(): void {
    if (this.continuous || this.settled || !this.held.length) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.addHeld();
      this.finish();
    }, PHRASE_PAUSE_MS);
  }

  private addHeld(): void {
    if (this.held.length) this.addFinal(this.held);
    this.held = [];
    if (!this.continuous) this.settled = true;
  }

  private heard(): void {
    clearTimeout(this.timer);
    if (this.speaking) return;
    this.speaking = true;
    this.emit("soundstart");
    this.emit("speechstart");
  }

  private showInterim(words: Word[]): void {
    if (!this.interim) return;
    this.showed = words.length > 0;
    this.show(this.finals.length, [...this.finals, result(this.write(words), false)]);
  }

  private addFinal(words: Word[]): void {
    const text = this.write(words);
    if (!text.trim()) return;
    if (!this.showed) this.showInterim(words);
    this.showed = false;
    this.finals.push(result(text, true));
    this.show(this.finals.length - 1, [...this.finals]);
  }

  private write(words: Word[]): string {
    const kept = this.punctuation ? words : words.flatMap(withoutPunctuation);
    const text = wordsToText(kept);
    return text && this.finals.length && !kept[0]!.join ? ` ${text}` : text;
  }

  private show(index: number, results: SpeechResult[]): void {
    this.target.dispatchEvent(new SpeechResultEvent(index, withItem(results) as SpeechResultList));
  }

  private report(err: unknown): void {
    const code = err instanceof TinyAsrError ? CODES[err.code] : "service-not-allowed";
    this.fail(code, err instanceof Error ? err.message : String(err));
  }

  private fail(code: SpeechErrorCode, message: string): void {
    if (!this.closed) this.target.dispatchEvent(new SpeechErrorEvent(code, message));
  }

  private end(): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.addHeld();
    if (this.speaking) {
      this.emit("speechend");
      this.emit("soundend");
    }
    if (this.listening) this.emit("audioend");
    this.closed = true;
    this.release();
    this.target.dispatchEvent(new Event("end"));
  }

  private emit(type: EventType): void {
    this.target.dispatchEvent(new Event(type));
  }
}

function browserRecognition(): BrowserRecognitionClass | null {
  const scope = globalThis as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  const found = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  if (typeof found !== "function") return null;
  if (found === SpeechRecognition || found.prototype instanceof SpeechRecognition) return null;
  return found as BrowserRecognitionClass;
}

function withItem<T>(list: T[]): T[] & { item(index: number): T } {
  return Object.assign(list, { item: (index: number) => list[index]! });
}

function result(transcript: string, isFinal: boolean): SpeechResult {
  return Object.assign(withItem([{ transcript, confidence: 1 }]), { isFinal });
}

function withoutPunctuation(word: Word): Word[] {
  const text = word.text.replace(OPENING, "").replace(CLOSING, "");
  return /[\p{L}\p{N}\p{S}%&@#]/u.test(text) ? [{ ...word, text }] : [];
}
