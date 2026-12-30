import { toPcm, type AudioSource } from "./audio.js";
import { engine } from "./engine.js";
import { TinyAsrError } from "./errors.js";
import { cues, escapeVtt, fill, group, steps, wordsToSrt, wordsToText, wordsToVtt, type Cue, type Word } from "./format.js";
import { resolveLanguage } from "./languages.js";
import type { Pack } from "./manifest.js";
import { preload, type PreloadOptions } from "./preload.js";
import { Recognizer } from "./recognizer.js";
import { elementSound, PLAYLIST } from "./sound.js";
import { MediaClock, nextSpan, split, toFloat32, toInt16, type Span } from "./timeline.js";

const FILE_SECONDS = 30 * 60;
const FILE_BYTES = 100 * 1024 * 1024;
const AHEAD = 120;
const HOLD = 2;
const OVERLAP = 3;
const TICK_MS = 200;
const LOADING_DELAY_MS = 400;
const NO_END = 1e9;
const TEXT_WIDTH = 114;
const RIGHT_TO_LEFT = /^(ar|fa|he|ur|ku-Sorani)\b/;

export interface CaptionOptions {
  lang: string;
  label?: string;
  show?: boolean;
  audio?: AudioSource;
  ahead?: number;
  wordByWord?: boolean;
  loadingText?: (progress: number) => string;
  onProgress?: PreloadOptions["onProgress"];
  onWords?: (words: Word[]) => void;
  onError?: (err: Error) => void;
}

interface Stretch {
  words: Word[];
  cues: VTTCue[];
}

interface Heard extends Stretch {
  from: number;
  to: number;
  settledWords: number;
  settledCues: number;
}

const tracks = new WeakMap<HTMLMediaElement, Map<string, TextTrack>>();

function trackFor(media: HTMLMediaElement, label: string, language: string): TextTrack {
  const known = tracks.get(media) ?? new Map<string, TextTrack>();
  tracks.set(media, known);
  const name = `${language} ${label}`;
  const track = known.get(name) ?? media.addTextTrack("captions", label, language);
  known.set(name, track);
  return track;
}

function describe(lang: string): { language: string; label: string } {
  const language = lang.split(/[-_]/)[0]!;
  const name = new Intl.DisplayNames(undefined, { type: "language" }).of(language) ?? language;
  return { language, label: `${name} (auto)` };
}

const defaultLoadingText = (progress: number) =>
  progress < 1 ? `Getting captions ready: ${Math.round(progress * 100)}%` : "Getting captions ready";

export class Captions {
  readonly track: TextTrack;
  private readonly lang: string;
  private readonly pack: Pack;
  private run: AbortController | null = null;
  private file: Int16Array | null | undefined;
  private spans: (Stretch & Span)[] = [];
  private heard: Heard[] = [];
  private notice: VTTCue | null = null;

  constructor(
    private readonly media: HTMLMediaElement,
    private readonly options: CaptionOptions,
  ) {
    const { code, pack } = resolveLanguage(options.lang);
    this.lang = code;
    this.pack = pack;
    const { language, label } = describe(code);
    this.track = trackFor(media, options.label ?? label, language);
    this.track.mode = options.show ? "showing" : "disabled";
    media.textTracks.addEventListener("change", this.update);
    media.addEventListener("emptied", this.reset);
    this.update();
  }

  get words(): Word[] {
    return [...this.spans, ...this.heard].flatMap((s) => s.words).sort((a, b) => a.start - b.start);
  }

  get srt(): string {
    return wordsToSrt(this.words);
  }

  get vtt(): string {
    return wordsToVtt(this.words);
  }

  remove(): void {
    this.media.textTracks.removeEventListener("change", this.update);
    this.media.removeEventListener("emptied", this.reset);
    this.halt();
    this.clear();
    this.track.mode = "disabled";
  }

  private readonly update = () => {
    const on = this.track.mode !== "disabled";
    if (on === !!this.run) return;
    if (!on) return this.halt();
    const run = new AbortController();
    this.run = run;
    this.work(run.signal).catch((err) => {
      if (run.signal.aborted) return;
      this.halt();
      this.track.mode = "disabled";
      if (this.options.onError) this.options.onError(err);
      else console.error("tinyasr-web: captions stopped.", err);
    });
  };

  private readonly reset = () => {
    this.halt();
    this.clear();
    this.update();
  };

  private halt(): void {
    this.run?.abort();
    this.run = null;
    this.tell(null);
  }

  private clear(): void {
    for (const stretch of [...this.spans, ...this.heard]) this.draw(stretch, []);
    this.spans = [];
    this.heard = [];
    this.file = undefined;
  }

  private async work(signal: AbortSignal): Promise<void> {
    const loadingText = this.options.loadingText ?? defaultLoadingText;
    let progress = 1;
    let waiting = false;
    const timer = setTimeout(() => {
      waiting = true;
      this.tell(loadingText(progress));
    }, LOADING_DELAY_MS);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    const ready = () => {
      clearTimeout(timer);
      waiting = false;
      this.tell(null);
    };

    const [file] = await Promise.all([
      this.readFile(signal),
      preload(this.lang, {
        signal,
        onProgress: (p) => {
          progress = p.progress;
          if (waiting) this.tell(loadingText(progress));
          this.options.onProgress?.(p);
        },
      }),
    ]);
    signal.throwIfAborted();
    if (file) await this.captionFile(file, signal, ready);
    else {
      ready();
      await this.captionSound(signal);
    }
  }

  private async readFile(signal: AbortSignal): Promise<Int16Array | null> {
    if (this.file !== undefined) return this.file;
    const { media } = this;
    let file: Int16Array | null = null;
    if (this.options.audio) {
      file = toInt16(await toPcm(this.options.audio, signal));
    } else {
      while (!media.srcObject && media.readyState < HTMLMediaElement.HAVE_METADATA) {
        await next(media, ["loadedmetadata"], signal);
      }
      const bytes = !media.srcObject && media.duration <= FILE_SECONDS ? await download(media, signal) : null;
      if (bytes) file = await toPcm(bytes, signal).then(toInt16, () => null);
    }
    signal.throwIfAborted();
    this.file = file;
    return file;
  }

  private async captionFile(pcm: Int16Array, signal: AbortSignal, ready: () => void): Promise<void> {
    const { media, lang, pack } = this;
    const ahead = this.options.ahead ?? AHEAD;
    if (!this.spans.length) this.spans = split(pcm).map((span) => ({ ...span, words: [], cues: [] }));
    while (this.spans.some((s) => !s.done)) {
      const span = nextSpan(this.spans, media.currentTime, ahead);
      if (!span) {
        ready();
        await next(media, ["timeupdate", "seeking"], signal);
        continue;
      }
      const turn = new AbortController();
      const stop = () => turn.abort();
      const moved = () => {
        const wanted = nextSpan(this.spans, media.currentTime, ahead);
        if (wanted && wanted !== span) stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      media.addEventListener("seeking", moved);
      span.words = [];
      try {
        await (await engine()).transcribeFile({
          pack,
          lang,
          pcm: toFloat32(pcm, span.from, span.to),
          beam: 0,
          signal: turn.signal,
          onUpdate: (update) => {
            if (update.type !== "words") return;
            span.words.push(...update.words.map((w) => ({ ...w, start: w.start + span.from, end: w.end + span.from })));
            ready();
            const groups = group(span.words);
            const list = fit(cues(groups), span.to);
            this.draw(span, this.wordByWord ? list.flatMap((cue, i) => steps(groups[i]!, cue)) : list);
          },
        });
        span.done = true;
        ready();
        if (span.words.length) this.options.onWords?.(span.words);
      } catch (err) {
        signal.throwIfAborted();
        if (!turn.signal.aborted) throw err;
      } finally {
        signal.removeEventListener("abort", stop);
        media.removeEventListener("seeking", moved);
      }
    }
  }

  private async captionSound(signal: AbortSignal): Promise<void> {
    const { media } = this;
    for (;;) {
      signal.throwIfAborted();
      if (media.paused || media.ended || media.seeking || this.isHeard(media.currentTime)) {
        await next(media, ["playing", "seeked", "timeupdate"], signal);
      } else {
        await this.listen(signal);
      }
    }
  }

  private isHeard(at: number, current?: Heard): boolean {
    if (this.media.srcObject) return false;
    return this.heard.some((h) => h !== current && at >= h.from && at < h.to - OVERLAP);
  }

  private async listen(signal: AbortSignal): Promise<void> {
    const { media } = this;
    const sound = await elementSound(media);
    const recognizer = new Recognizer(this.lang, 0);
    const clock = new MediaClock();
    const at = media.currentTime;
    const heard: Heard = { words: [], cues: [], from: at, to: at, settledWords: 0, settledCues: 0 };
    this.heard.push(heard);

    let failure: Error | null = null;
    const place = (words: Word[]) =>
      words.map((w) => ({ ...w, start: clock.toMedia(w.start), end: clock.toMedia(w.end) }));
    recognizer.on("partial", (words) => {
      if (!signal.aborted) this.drawHeard(heard, place(words));
    });
    recognizer.on("final", (words) => {
      if (signal.aborted) return;
      const placed = place(words);
      heard.words.push(...placed);
      this.options.onWords?.(placed);
    });
    recognizer.on("error", (err) => {
      if ((err as TinyAsrError).code !== "microphone-lost") failure = err;
    });

    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      await recognizer.start({ stream: sound.stream, context: sound.context });
      await new Promise<void>((resolve) => {
        const stops = ["pause", "seeking", "ended", "emptied"];
        const finish = () => {
          clearInterval(timer);
          for (const event of stops) media.removeEventListener(event, finish);
          signal.removeEventListener("abort", finish);
          leave();
          resolve();
        };
        const leave = recognizer.on("state", finish);
        for (const event of stops) media.addEventListener(event, finish);
        signal.addEventListener("abort", finish);
        const tick = () => {
          heard.to = Math.max(heard.to, media.currentTime);
          clock.add(recognizer.time, media.currentTime, media.playbackRate);
          if (this.isHeard(media.currentTime, heard)) finish();
        };
        tick();
        timer = setInterval(tick, TICK_MS);
        if (media.paused || media.seeking || signal.aborted) finish();
      });
    } finally {
      await recognizer.stop();
      sound.release();
      if (!signal.aborted) this.drawHeard(heard, [], true);
    }
    if (failure) throw failure;
  }

  private get wordByWord(): boolean {
    return this.options.wordByWord ?? true;
  }

  private drawHeard(heard: Heard, partial: Word[], finished = false): void {
    const final = heard.words.length - heard.settledWords;
    const open = [...heard.words.slice(heard.settledWords), ...partial].filter((w) => w.text.trim());
    const groups = group(open);
    const list = cues(groups);
    const last = list.at(-1);
    if (!last) return this.draw(heard, [], heard.settledCues);
    last.end = Math.max(last.end, this.media.currentTime + HOLD);
    this.forget(heard, list[0]!.start, last.end);

    let count = 0;
    let settled = groups.slice(0, -1).filter((g) => (count += g.length) < final).length;
    if (finished) settled = groups.length;
    const done = list
      .slice(0, settled)
      .flatMap((cue, i) => (this.wordByWord ? steps(groups[i]!, cue) : [cue]));
    const growing = list
      .slice(settled)
      .map((cue, i) => (this.wordByWord ? { ...cue, text: fill(wordsToText(groups[settled + i]!)) } : cue));
    this.draw(heard, [...done, ...growing], heard.settledCues);
    heard.settledCues += done.length;
    for (const g of groups.slice(0, settled)) heard.settledWords += g.length;
  }

  private forget(current: Heard, from: number, to: number): void {
    if (this.media.srcObject) return;
    for (const old of this.heard) {
      if (old === current || old.from > to || old.to < from) continue;
      old.words = old.words.filter((w) => w.end <= from || w.start >= to);
      old.cues = old.cues.filter((cue) => {
        if (cue.endTime <= from || cue.startTime >= to) return true;
        this.track.removeCue(cue);
        return false;
      });
    }
  }

  private draw(stretch: Stretch, list: Cue[], from = 0): void {
    list.forEach(({ start, end, text }, i) => {
      const escaped = escapeVtt(text);
      const cue = stretch.cues[from + i];
      if (!cue) {
        stretch.cues[from + i] = this.place(this.show(start, end, escaped));
        return;
      }
      if (cue.startTime !== start) cue.startTime = start;
      if (cue.endTime !== end) cue.endTime = end;
      if (cue.text !== escaped) cue.text = escaped;
    });
    for (const cue of stretch.cues.splice(from + list.length)) this.track.removeCue(cue);
  }

  private place(cue: VTTCue): VTTCue {
    if (!this.wordByWord) return cue;
    const { videoWidth: width = 0, videoHeight: height = 0 } = this.media as HTMLVideoElement;
    const shape = width && height ? Math.min(width, height) / width : 9 / 16;
    const edge = Math.max(5, Math.round((100 - TEXT_WIDTH * shape) / 2));
    const rtl = RIGHT_TO_LEFT.test(this.lang);
    cue.align = rtl ? "right" : "left";
    cue.position = rtl ? 100 - edge : edge;
    cue.size = 100 - 2 * edge;
    return cue;
  }

  private show(start: number, end: number, text: string): VTTCue {
    const cue = new VTTCue(start, end, text);
    this.track.addCue(cue);
    return cue;
  }

  private tell(text: string | null): void {
    if (text === null) {
      if (this.notice) this.track.removeCue(this.notice);
      this.notice = null;
    } else if (this.notice) {
      this.notice.text = escapeVtt(text);
    } else {
      this.notice = this.show(0, NO_END, escapeVtt(text));
    }
  }
}

export function caption(media: HTMLMediaElement, options: CaptionOptions): Captions {
  return new Captions(media, options);
}

function fit(list: Cue[], limit: number): Cue[] {
  for (const cue of list) cue.end = Math.max(cue.start + 0.1, Math.min(cue.end, limit));
  return list;
}

function next(target: EventTarget, events: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = () => {
      for (const event of events) target.removeEventListener(event, settle);
      signal.removeEventListener("abort", settle);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    if (signal.aborted) return settle();
    for (const event of events) target.addEventListener(event, settle);
    signal.addEventListener("abort", settle);
  });
}

async function download(media: HTMLMediaElement, signal: AbortSignal): Promise<ArrayBuffer | null> {
  const credentials = media.crossOrigin === "use-credentials" ? "include" : "same-origin";
  try {
    const response = await fetch(media.currentSrc, { signal, credentials });
    const reader = response.body?.getReader();
    if (!reader) return null;
    const playlist = PLAYLIST.test(response.headers.get("content-type") ?? "");
    if (!response.ok || playlist || Number(response.headers.get("content-length")) > FILE_BYTES) {
      await reader.cancel();
      return null;
    }
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return await new Blob(parts).arrayBuffer();
      parts.push(value);
      size += value.length;
      if (size > FILE_BYTES) {
        await reader.cancel();
        return null;
      }
    }
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
