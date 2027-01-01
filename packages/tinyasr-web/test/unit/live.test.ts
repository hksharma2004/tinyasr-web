import { describe, expect, it } from "vitest";
import type { Word } from "../../src/format.js";
import { LiveTranscriber, type LiveEvent } from "../../src/live.js";
import type { NativeEvent, NativeSession } from "../../src/native.js";

const RATE = 16000;
const word = (text: string, start: number, end = start + 0.4): Word => ({ text, start, end });
const seconds = (n: number, level = 0) =>
  Float32Array.from({ length: n * RATE }, (_, i) => level * Math.sin((2 * Math.PI * 200 * i) / RATE));

class FakeSession implements NativeSession {
  heard = 0;
  freed = false;
  replies: NativeEvent[][] = [];
  atFinish: NativeEvent[] = [];

  constructor(readonly lowPower: boolean) {}

  push(pcm: Float32Array): NativeEvent[] {
    if (this.freed) throw new Error("pushed to a freed session");
    this.heard += pcm.length / RATE;
    return this.replies.shift() ?? [];
  }

  finish(): NativeEvent[] {
    return this.atFinish;
  }

  free(): void {
    if (this.freed) throw new Error("freed twice");
    this.freed = true;
  }
}

function setup(prepare: (session: FakeSession, index: number) => void = () => {}) {
  const sessions: FakeSession[] = [];
  const events: LiveEvent[] = [];
  const live = new LiveTranscriber(
    (lowPower) => {
      const session = new FakeSession(lowPower);
      prepare(session, sessions.length);
      sessions.push(session);
      return session;
    },
    (event) => events.push(event),
  );
  const texts = (type: "partial" | "final") =>
    events.flatMap((e) => (e.type === type ? [e.words.map((w) => w.text).join(" ")] : []));
  return { live, sessions, events, texts };
}

const partial = (...open: Word[]): NativeEvent => ({ type: "partial", open, tail: [] });
const commit = (...words: Word[]): NativeEvent => ({ type: "commit", words });

describe("LiveTranscriber", () => {
  it("keeps a word's id while its text settles", () => {
    const { live, sessions, events } = setup();
    sessions[0]!.replies = [
      [partial(word("hello", 0.2), word("word", 0.7))],
      [partial(word("Hello,", 0.3), word("world", 0.72), word("again", 1.2))],
      [commit(word("Hello,", 0.3), word("world", 0.72), word("again.", 1.2)), partial()],
    ];
    for (let i = 0; i < 3; i++) live.push(seconds(0.6));
    const ids = events.flatMap((e) => (e.type === "turnEnd" ? [] : [e.words.map((w) => w.id)]));
    expect(ids).toEqual([[1, 2], [1, 2, 3], [1, 2, 3], []]);
  });

  it("ends the turn only when nothing is left open", () => {
    const { live, sessions, events } = setup();
    sessions[0]!.replies = [
      [{ type: "eou", at: 1, p: 0.8 }],
      [commit(word("One.", 0.1)), partial(word("two", 0.8))],
      [{ type: "eou", at: 2, p: 0.9 }, commit(word("Two.", 0.8)), partial()],
    ];
    live.push(seconds(0.5));
    live.push(seconds(0.5));
    expect(events.some((e) => e.type === "turnEnd")).toBe(false);
    live.push(seconds(0.5));
    expect(events.at(-1)).toEqual({ type: "turnEnd", at: 1.5, probability: 0.9 });
  });

  it("transcribes speech that a finished turn left out", () => {
    const { live, sessions, events, texts } = setup((session, i) => {
      if (i === 1) session.replies = [[commit(word("Second.", 0.5)), partial()]];
    });
    sessions[0]!.replies = [[], [], [commit(word("First.", 0.5)), partial()]];
    live.push(seconds(1, 0.3));
    live.push(seconds(5, 0.3));
    live.push(seconds(0.5));
    expect(texts("final")).toEqual(["First.", "Second."]);
    expect(sessions[0]!.freed).toBe(true);
    const finals = events.flatMap((e) => (e.type === "final" ? e.words : []));
    expect(finals[1]!.start).toBeGreaterThan(finals[0]!.end - 0.2);
    expect(events.filter((e) => e.type === "turnEnd")).toHaveLength(1);
    expect(events.at(-1)!.type).toBe("turnEnd");
  });

  it("does not replay silence after a turn", () => {
    const { live, sessions } = setup();
    sessions[0]!.replies = [[], [commit(word("Done.", 0.5)), partial()]];
    live.push(seconds(1, 0.3));
    live.push(seconds(4, 0.001));
    expect(sessions).toHaveLength(1);
  });

  it("transcribes left out speech when stopping", () => {
    const { live, sessions, texts } = setup((session, i) => {
      if (i === 1) session.atFinish = [commit(word("Last.", 0.5)), partial()];
    });
    sessions[0]!.atFinish = [commit(word("First.", 0.5)), partial()];
    live.push(seconds(6, 0.3));
    live.finish();
    live.free();
    expect(texts("final")).toEqual(["First.", "Last."]);
    expect(sessions.every((s) => s.freed)).toBe(true);
  });

  it("cuts a sentence that never ends, at a quiet point", () => {
    const { live, sessions, texts } = setup();
    sessions[0]!.replies = Array.from({ length: 46 }, () => [partial(word("on", 1), word("and", 43.2), word("on", 45.2))]);
    sessions[0]!.atFinish = [commit(word("on", 1), word("and...", 43.2), word("on", 45.2))];
    for (let i = 0; i < 44; i++) live.push(seconds(1, 0.3));
    live.push(seconds(1, 0));
    live.push(seconds(1, 0.3));
    expect(texts("final")).toEqual(["on and"]);
    expect(sessions).toHaveLength(2);
    expect(sessions[1]!.heard).toBeGreaterThan(1);
    expect(sessions[1]!.heard).toBeLessThan(2.5);
  });

  it("restarts a long silent session and keeps the clock", () => {
    const { live, sessions, events } = setup((session, i) => {
      if (i === 1) session.replies = [[], [partial(word("hi", 15.2))]];
    });
    while (sessions.length < 2) live.push(seconds(1));
    const at = sessions[0]!.heard;
    expect(at).toBeLessThan(140);
    live.push(seconds(1));
    const last = events.at(-1)!;
    expect(last.type === "partial" && last.words[0]!.start).toBeCloseTo(at + 0.2, 3);
  });

  it("saves power once it falls behind, at the end of a sentence", () => {
    const { live, sessions } = setup();
    sessions[0]!.replies = [[partial(word("slow", 0.2))], [commit(word("slow", 0.2)), partial()]];
    live.push(seconds(0.5), 8);
    expect(sessions).toHaveLength(1);
    live.push(seconds(0.5), 8);
    expect(sessions.map((s) => s.lowPower)).toEqual([false, true]);
  });
  it("moves to a new model at the next pause", () => {
    const { live, sessions, events } = setup();
    sessions[0]!.replies = [[partial(word("one", 0.1))], [commit(word("One.", 0.1)), partial()]];
    live.push(seconds(0.5, 0.1));
    live.upgrade();
    expect(sessions.length).toBe(1);
    live.push(seconds(0.5));
    live.push(seconds(0.5));
    expect(sessions.length).toBe(2);
    expect(sessions[0]!.freed).toBe(true);
    expect(events.filter((e) => e.type === "upgraded").length).toBe(1);
  });

  it("moves to a new model after a sentence even when speech does not stop", () => {
    const { live, sessions, events, texts } = setup();
    sessions[0]!.replies = [
      [partial(word("one", 0.1), word("two", 0.6))],
      [commit(word("One", 0.1), word("two.", 0.6)), partial(word("three", 1.1))],
    ];
    live.push(seconds(1, 0.1));
    live.upgrade();
    live.push(seconds(0.5, 0.1));
    expect(sessions.length).toBe(2);
    expect(events.filter((e) => e.type === "upgraded").length).toBe(1);
    expect(texts("final")).toContain("One two.");
  });
});
