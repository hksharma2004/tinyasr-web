import type { Word } from "./format.js";
import type { NativeEvent, NativeSession } from "./native.js";

export interface LiveWord extends Word {
  id: number;
}

export type LiveEvent =
  | { type: "partial"; words: LiveWord[] }
  | { type: "final"; words: LiveWord[] }
  | { type: "turnEnd"; at: number; probability: number }
  | { type: "upgraded" };

const RATE = 16000;
const IDLE_RESTART = 120 * RATE;
const IDLE_REPLAY = 15 * RATE;
const CUT_SEARCH = 2.5 * RATE;
const QUIET_WINDOW = 0.1 * RATE;
const TURN_REPLAY = 0.4 * RATE;
const LONGEST_SENTENCE = 45 * RATE;
const BEHIND_SECONDS = 5;
const UNHEARD_GAP = 2 * RATE;
const UNHEARD_SPEECH = 0.8 * RATE;
const FRAME = 0.02 * RATE;

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

export class LiveTranscriber {
  private session: NativeSession;
  private lowPower = false;
  private savingPower = false;
  private received = 0;
  private sessionStart = 0;
  private lastFinal = 0;
  private lastActivity = 0;
  private readonly recent = new RecentAudio(LONGEST_SENTENCE);
  private shown: LiveWord[] = [];
  private probability = 0;
  private unheard = 0;
  private replaying = false;
  private upgrading = false;
  private finalEnd = 0;
  private nextId = 1;

  constructor(
    private readonly openSession: (lowPower: boolean) => NativeSession,
    private readonly emit: (event: LiveEvent) => void,
  ) {
    this.session = openSession(false);
  }

  push(pcm: Float32Array, secondsBehind = 0): void {
    this.recent.add(pcm);
    this.received += pcm.length;
    this.handle(this.session.push(pcm));

    if (secondsBehind > BEHIND_SECONDS) this.lowPower = true;
    if (this.upgrading && !this.unheard && (!this.shown.length || this.lastFinal === this.received)) {
      this.switchModel();
    } else if (this.unheard) {
      this.replayUnheard();
    } else if (this.shown.length) {
      if (this.received - Math.max(this.lastFinal, this.sessionStart) > LONGEST_SENTENCE) this.cut();
    } else if (this.lowPower && !this.savingPower && this.lastFinal === this.received) {
      this.restart(TURN_REPLAY);
    } else if (this.received - Math.max(this.lastActivity, this.sessionStart + IDLE_REPLAY) > IDLE_RESTART) {
      this.restart(IDLE_REPLAY);
    }
  }

  upgrade(): void {
    this.upgrading = true;
  }

  finish(): void {
    this.handle(this.session.finish(), Infinity);
    if (!this.unheard) return;
    this.replayUnheard();
    this.handle(this.session.finish(), Infinity);
  }

  free(): void {
    this.session.free();
  }

  private cut(): void {
    const search = this.recent.last(CUT_SEARCH);
    const replay = search.length - quietest(search);
    const at = this.received - replay;
    this.handle(this.session.finish(), at / RATE);
    this.lastFinal = at;
    this.restart(replay);
  }

  private switchModel(): void {
    const spoken = Math.max(Math.round(this.finalEnd * RATE), this.sessionStart, this.received - IDLE_REPLAY);
    const next = this.shown.length ? Math.min(this.received, Math.round(this.shown[0]!.start * RATE)) : this.received;
    const gap = this.recent.last(this.received - spoken).subarray(0, Math.max(0, next - spoken));
    const at = spoken + (gap.length > QUIET_WINDOW ? quietest(gap) : 0);
    this.restart(this.received - at);
  }

  private replayUnheard(): void {
    const length = this.unheard;
    this.unheard = 0;
    this.replaying = true;
    this.restart(length);
    this.replaying = false;
  }

  private findUnheard(lastWord: Word): number {
    const after = this.received - Math.round(lastWord.end * RATE);
    if (this.replaying || after < UNHEARD_GAP) return 0;
    const audio = this.recent.last(LONGEST_SENTENCE);
    const levels = frameEnergies(audio);
    const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)]!;
    const rest = levels.slice(Math.max(0, Math.ceil((audio.length - after) / FRAME)));
    if (rest.filter((level) => level > loud / 100).length * FRAME < UNHEARD_SPEECH) return 0;
    const start = Math.max(0, audio.length - after - 0.2 * RATE);
    return audio.length - start - quietest(audio.subarray(start, start + RATE));
  }

  private restart(replay: number): void {
    const audio = this.recent.last(replay);
    this.session.free();
    this.session = this.openSession(this.lowPower);
    if (this.upgrading) {
      this.upgrading = false;
      this.emit({ type: "upgraded" });
    }
    this.savingPower = this.lowPower;
    this.sessionStart = this.received - audio.length;
    this.lastActivity = this.received;
    this.handle(this.session.push(audio));
  }

  private handle(events: NativeEvent[], finalUntil?: number): void {
    const final: Word[] = [];
    let current: Word[] | null = null;
    for (const event of events) {
      if (event.type === "commit") final.push(...event.words);
      else if (event.type === "partial") current = [...event.open, ...event.tail];
      else if (event.type === "eou") this.probability = event.p;
    }
    if (!final.length && !current) return;
    this.lastActivity = this.received;

    const forced = finalUntil !== undefined && finalUntil !== Infinity;
    const place = (w: Word): Word => ({
      ...w,
      start: w.start + this.sessionStart / RATE,
      end: w.end + this.sessionStart / RATE,
    });
    let words = final.map(place);
    if (forced) {
      words = words.filter((w) => w.start < finalUntil);
      const last = words.at(-1);
      if (last) last.text = last.text.replace(/(\.\.\.|…)$/, "");
    }

    const finished = this.identify(words);
    if (finished.length) {
      this.finalEnd = finished.at(-1)!.end;
      this.emit({ type: "final", words: finished });
      this.lastFinal = this.received;
    }
    const done = new Set(finished.map((w) => w.id));
    this.shown = forced ? [] : current ? this.identify(current.map(place), done) : this.shown.filter((w) => !done.has(w.id));
    this.emit({ type: "partial", words: this.shown });

    if (finished.length && !this.shown.length && !forced) this.unheard = this.findUnheard(finished.at(-1)!);
    if (finished.length && !this.shown.length && !this.unheard && finalUntil === undefined) {
      this.emit({ type: "turnEnd", at: this.received / RATE, probability: this.probability });
      this.probability = 0;
    }
  }

  private identify(words: Word[], taken = new Set<number>()): LiveWord[] {
    const candidates = this.shown.filter((w) => !taken.has(w.id));
    let from = 0;
    return words.map((word) => {
      const text = plain(word.text);
      const near = (w: LiveWord) => Math.abs(w.start - word.start) < 0.5;
      let i = candidates.findIndex((w, k) => k >= from && near(w) && plain(w.text) === text);
      if (i < 0) i = candidates.findIndex((w, k) => k >= from && Math.abs(w.start - word.start) < 0.15);
      if (i < 0) return { ...word, id: this.nextId++ };
      from = i + 1;
      return { ...word, id: candidates[i]!.id };
    });
  }
}

class RecentAudio {
  private readonly buffer: Float32Array;
  private total = 0;

  constructor(private readonly size: number) {
    this.buffer = new Float32Array(size);
  }

  add(pcm: Float32Array): void {
    const kept = pcm.subarray(Math.max(0, pcm.length - this.size));
    const at = (this.total + pcm.length - kept.length) % this.size;
    const head = kept.subarray(0, this.size - at);
    this.buffer.set(head, at);
    this.buffer.set(kept.subarray(head.length));
    this.total += pcm.length;
  }

  last(length: number): Float32Array {
    const n = Math.min(length, this.size, this.total);
    const out = new Float32Array(n);
    const at = (((this.total - n) % this.size) + this.size) % this.size;
    const head = this.buffer.subarray(at, at + n);
    out.set(head);
    out.set(this.buffer.subarray(0, n - head.length), head.length);
    return out;
  }
}

export function quietest(pcm: Float32Array): number {
  let best = 0;
  let lowest = Infinity;
  for (let at = 0; at + QUIET_WINDOW <= pcm.length; at += QUIET_WINDOW / 4) {
    let energy = 0;
    for (let i = at; i < at + QUIET_WINDOW; i++) energy += pcm[i]! ** 2;
    if (energy < lowest) {
      lowest = energy;
      best = at;
    }
  }
  return best + QUIET_WINDOW / 2;
}

function frameEnergies(pcm: Float32Array): number[] {
  const out: number[] = [];
  for (let at = 0; at + FRAME <= pcm.length; at += FRAME) {
    let energy = 0;
    for (let i = at; i < at + FRAME; i++) energy += pcm[i]! ** 2;
    out.push(energy);
  }
  return out;
}
