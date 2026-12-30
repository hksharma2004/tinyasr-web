import { engine, ensurePack, isEngineReady } from "./engine.js";
import { resolveLanguage } from "./languages.js";
import { isStored } from "./store.js";

export interface Progress {
  phase: "download" | "transcribe";
  progress: number;
}

export interface PreloadOptions {
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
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
