import { TinyAsrError } from "./errors.js";
import { PACKS, type Pack } from "./manifest.js";

const byCode = new Map<string, { code: string; pack: Pack }>();
for (const pack of PACKS) for (const code of pack.langs) byCode.set(code.toLowerCase(), { code, pack });

const ALIASES: Record<string, string> = {
  zh: "zh-Hans",
  "zh-cn": "zh-Hans",
  "zh-sg": "zh-Hans",
  "zh-tw": "zh-Hant",
  "zh-hk": "zh-Hant",
  "zh-mo": "zh-Hant",
  uz: "uz-Latn",
  ku: "ku-Kurmanji",
  kmr: "ku-Kurmanji",
  ckb: "ku-Sorani",
  no: "no-Bokmål",
  nb: "no-Bokmål",
  nn: "no-Nynorsk",
  "sr-latn": "sr_latn",
};

export function resolveLanguage(tag: string): { code: string; pack: Pack } {
  for (let t = tag.trim().toLowerCase(); t; t = t.includes("-") ? t.slice(0, t.lastIndexOf("-")) : "") {
    const hit = byCode.get((ALIASES[t] ?? t).toLowerCase());
    if (hit) return hit;
  }
  throw new TinyAsrError("unsupported-language", `No TinyASR model for language "${tag}". See languages().`);
}

export function languages(): string[] {
  return PACKS.flatMap((p) => p.langs).sort();
}
