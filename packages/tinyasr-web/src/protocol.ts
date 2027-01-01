import type { Word } from "./format.js";
import type { LiveEvent } from "./live.js";

export type Request =
  | { type: "init"; wasm: ArrayBuffer; threaded: ArrayBuffer | null; threads: number; helper: string; vad: ArrayBuffer }
  | { type: "load"; model: string; bytes: ArrayBuffer; paragraphs: ArrayBuffer | null; drop: string[] }
  | { type: "file"; model: string; lang: string; beam: number; pcm: Float32Array<ArrayBuffer> }
  | { type: "live"; model: string; lang: string; beam: number; audio: MessagePort };

export type ToWorker =
  | (Request & { id: number })
  | { type: "cancel"; id: number }
  | { type: "finish"; id: number }
  | { type: "swap"; id: number; model: string };

export type Update = { type: "words"; words: Word[]; progress: number } | LiveEvent;

export type FromWorker = { id: number } & (
  | Update
  | { type: "done"; threads: number; seconds: number }
  | { type: "cancelled" }
  | { type: "error"; message: string; fatal: boolean }
);
