import { SAMPLE_RATE, toPcm, type AudioSource } from "./audio.js";
import { engine, ensurePack, isEngineReady } from "./engine.js";
import { wordsToSrt, wordsToText, wordsToVtt, type Word } from "./format.js";
import { resolveLanguage } from "./languages.js";
import { Recognizer } from "./recognizer.js";
import { isStored } from "./store.js";

export type { AudioSource } from "./audio.js";
export { configure, dispose, type Config } from "./engine.js";
export { TinyAsrError, type TinyAsrErrorCode } from "./errors.js";
export { wordsToSrt, wordsToText, wordsToVtt, type Word } from "./format.js";
export { languages } from "./languages.js";
export type { LiveWord } from "./live.js";
export type { Recognizer, RecognizerEvents, RecognizerState, StartOptions } from "./recognizer.js";
export { clearCache } from "./store.js";

export interface Progress {
  phase: "download" | "transcribe";
  progress: number;
}

export interface PreloadOptions {
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}

export interface TranscribeOptions extends PreloadOptions {
  lang: string;
  onWords?: (words: Word[]) => void;
  paragraphs?: boolean;
  beam?: number;
}

export interface Transcript {
  text: string;
  words: Word[];
  srt: string;
  vtt: string;
  lang: string;
  duration: number;
  elapsed: number;
  threads: number;
}

export async function transcribe(source: AudioSource, options: TranscribeOptions): Promise<Transcript> {
  const { signal, onProgress, onWords, paragraphs = false, beam = 0 } = options;
  const { code, pack } = resolveLanguage(options.lang);
  signal?.throwIfAborted();

  const setup = new AbortController();
  const stop = () => setup.abort(signal!.reason);
  signal?.addEventListener("abort", stop, { once: true });
  let ready;
  try {
    ready = await Promise.all([
      toPcm(source, setup.signal),
      engine(),
      ensurePack(pack, setup.signal, (n, total) => onProgress?.({ phase: "download", progress: n / total })),
    ]);
  } catch (err) {
    setup.abort(err);
    throw err;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  const [pcm, e] = ready;

  const duration = pcm.length / SAMPLE_RATE;
  const words: Word[] = [];
  onProgress?.({ phase: "transcribe", progress: 0 });
  const { threads, seconds } = await e.transcribeFile({
    pack,
    lang: code,
    pcm,
    beam,
    paragraphs,
    signal,
    onUpdate(update) {
      if (update.type !== "words") return;
      words.push(...update.words);
      onWords?.(update.words);
      onProgress?.({ phase: "transcribe", progress: update.progress });
    },
  });
  onProgress?.({ phase: "transcribe", progress: 1 });
  return {
    text: wordsToText(words),
    words,
    srt: wordsToSrt(words),
    vtt: wordsToVtt(words),
    lang: code,
    duration,
    elapsed: seconds,
    threads,
  };
}

export async function preload(lang: string, options: PreloadOptions = {}): Promise<void> {
  const { signal, onProgress } = options;
  const { pack } = resolveLanguage(lang);
  await Promise.all([
    engine(),
    ensurePack(pack, signal, (n, total) => onProgress?.({ phase: "download", progress: n / total })),
  ]);
}

export async function isDownloaded(lang: string): Promise<boolean> {
  const { pack } = resolveLanguage(lang);
  return (await isStored(pack)) && (await isEngineReady());
}

export interface RecognizerOptions extends PreloadOptions {
  lang: string;
  beam?: number;
}

export async function createRecognizer(options: RecognizerOptions): Promise<Recognizer> {
  await preload(options.lang, options);
  return new Recognizer(options.lang, options.beam ?? 0);
}
