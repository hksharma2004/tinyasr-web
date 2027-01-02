import { SAMPLE_RATE, toPcm, type AudioSource } from "./audio.js";
import { engine, ensurePack } from "./engine.js";
import { wordsToSrt, wordsToText, wordsToVtt, type Word } from "./format.js";
import { resolveLanguage } from "./languages.js";
import { prepare, type PreloadOptions } from "./preload.js";
import { Recognizer } from "./recognizer.js";

export type { AudioSource } from "./audio.js";
export { caption, type CaptionOptions, type Captions } from "./caption.js";
export { configure, dispose, type Config } from "./engine.js";
export { TinyAsrError, type TinyAsrErrorCode } from "./errors.js";
export { wordsToSrt, wordsToText, wordsToVtt, type Word } from "./format.js";
export { languages } from "./languages.js";
export type { LiveWord } from "./live.js";
export { addMic, type Mic, type MicOptions } from "./mic.js";
export { isDownloaded, preload, type PreloadOptions, type Progress } from "./preload.js";
export type { Recognizer, RecognizerEvents, RecognizerModel, RecognizerState, StartOptions } from "./recognizer.js";
export {
  SpeechRecognition,
  type SpeechAlternative,
  type SpeechErrorCode,
  type SpeechEngine,
  type SpeechErrorEvent,
  type SpeechLanguages,
  type SpeechResult,
  type SpeechResultEvent,
  type SpeechResultList,
} from "./speech.js";
export { clearCache } from "./store.js";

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

export interface RecognizerOptions extends PreloadOptions {
  lang: string;
  beam?: number;
  instant?: boolean;
}

export async function createRecognizer(options: RecognizerOptions): Promise<Recognizer> {
  const spark = await prepare(options.lang, options);
  return new Recognizer(options.lang, options.beam ?? 0, spark, options.onProgress);
}
