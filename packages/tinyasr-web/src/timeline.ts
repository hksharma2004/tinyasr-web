import { SAMPLE_RATE } from "./audio.js";
import { quietest } from "./live.js";

const SHORTEST = 15 * SAMPLE_RATE;
const LONGEST = 25 * SAMPLE_RATE;

export interface Span {
  from: number;
  to: number;
  done: boolean;
}

export function toInt16(pcm: Float32Array): Int16Array {
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = Math.max(-1, Math.min(1, pcm[i]!)) * 32767;
  return out;
}

export function toFloat32(pcm: Int16Array, from: number, to: number): Float32Array<ArrayBuffer> {
  const start = Math.round(from * SAMPLE_RATE);
  const out = new Float32Array(Math.min(pcm.length, Math.round(to * SAMPLE_RATE)) - start);
  for (let i = 0; i < out.length; i++) out[i] = pcm[start + i]! / 32767;
  return out;
}

export function split(pcm: Int16Array): Span[] {
  const spans: Span[] = [];
  for (let at = 0; at < pcm.length; ) {
    let end = pcm.length;
    if (end - at > LONGEST) {
      const search = toFloat32(pcm, (at + SHORTEST) / SAMPLE_RATE, (at + LONGEST) / SAMPLE_RATE);
      end = at + SHORTEST + Math.round(quietest(search));
    }
    spans.push({ from: at / SAMPLE_RATE, to: end / SAMPLE_RATE, done: false });
    at = end;
  }
  return spans;
}

export function nextSpan<T extends Span>(spans: readonly T[], at: number, ahead: number): T | undefined {
  const next = spans.find((s) => !s.done && s.to > at && s.from < at + ahead);
  return next ?? (ahead === Infinity ? spans.find((s) => !s.done) : undefined);
}

export class MediaClock {
  private readonly points: { heard: number; at: number; rate: number }[] = [];

  add(heard: number, at: number, rate: number): void {
    const last = this.points.at(-1);
    if (last && rate === last.rate && Math.abs(last.at + (heard - last.heard) * rate - at) < 0.03) return;
    this.points.push({ heard, at, rate });
  }

  toMedia(heard: number): number {
    let i = this.points.length - 1;
    while (i > 0 && this.points[i]!.heard > heard) i--;
    const point = this.points[i];
    return point ? Math.max(0, point.at + (heard - point.heard) * point.rate) : heard;
  }
}
