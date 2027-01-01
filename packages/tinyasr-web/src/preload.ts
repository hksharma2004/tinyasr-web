import { engine, ensurePack, hasPack, isEngineReady } from "./engine.js";
import { resolveLanguage } from "./languages.js";
import { SPARK } from "./manifest.js";
import { isStored } from "./store.js";

export interface Progress {
  phase: "download" | "transcribe" | "upgrade";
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

export async function prepare(lang: string, options: PreloadOptions & { instant?: boolean | undefined }): Promise<boolean> {
  const { signal, onProgress, instant } = options;
  const { code, pack } = resolveLanguage(lang);
  if (!instant || !SPARK.langs.includes(code) || (await hasPack(pack))) {
    await preload(lang, options);
    return false;
  }
  await Promise.all([
    engine(),
    ensurePack(SPARK, signal, (n, total) => onProgress?.({ phase: "download", progress: n / total })),
  ]);
  return true;
}

export async function isDownloaded(lang: string): Promise<boolean> {
  const { pack } = resolveLanguage(lang);
  return (await isStored(pack)) && (await isEngineReady());
}
