import { TinyAsrError } from "./errors.js";

export const SAMPLE_RATE = 16000;

export type AudioSource = Blob | ArrayBuffer | string | URL | AudioBuffer | Float32Array;

export async function toPcm(source: AudioSource, signal?: AbortSignal): Promise<Float32Array<ArrayBuffer>> {
  if (source instanceof Float32Array) return new Float32Array(source);
  if (source instanceof AudioBuffer) return resample(source);

  let bytes: ArrayBuffer;
  if (source instanceof Blob) bytes = await source.arrayBuffer();
  else if (source instanceof ArrayBuffer) bytes = source.slice(0);
  else bytes = await fetchBytes(source, signal);
  signal?.throwIfAborted();
  try {
    return mono(await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes));
  } catch (cause) {
    throw new TinyAsrError("decode-failed", "This browser cannot decode the audio, or the file has none.", { cause });
  }
}

async function fetchBytes(url: string | URL, signal?: AbortSignal): Promise<ArrayBuffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ?? null });
  } catch (cause) {
    signal?.throwIfAborted();
    throw new TinyAsrError("download-failed", `Could not fetch ${url}`, { cause });
  }
  if (!res.ok) throw new TinyAsrError("download-failed", `${url}: HTTP ${res.status}`);
  return res.arrayBuffer();
}

async function resample(b: AudioBuffer): Promise<Float32Array<ArrayBuffer>> {
  if (b.sampleRate === SAMPLE_RATE) return mono(b);
  const ctx = new OfflineAudioContext(b.numberOfChannels, Math.max(1, Math.ceil(b.duration * SAMPLE_RATE)), SAMPLE_RATE);
  const node = ctx.createBufferSource();
  node.buffer = b;
  node.connect(ctx.destination);
  node.start();
  return mono(await ctx.startRendering());
}

function mono(b: AudioBuffer): Float32Array<ArrayBuffer> {
  const out = new Float32Array(b.getChannelData(0));
  if (b.numberOfChannels === 1) return out;
  for (let c = 1; c < b.numberOfChannels; c++) {
    const ch = b.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += ch[i]!;
  }
  for (let i = 0; i < out.length; i++) out[i]! /= b.numberOfChannels;
  return out;
}
