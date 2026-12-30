import { expect, it } from "vitest";
import { MediaClock, nextSpan, split, toFloat32, toInt16 } from "../../src/timeline.js";

const RATE = 16000;

it("splits long audio in quiet places and loses nothing", () => {
  const pcm = new Int16Array(100 * RATE).fill(8000);
  pcm.fill(0, 18 * RATE, 19 * RATE);
  const spans = split(pcm);
  expect(spans[0]!.from).toBe(0);
  expect(spans[0]!.to).toBeGreaterThan(18);
  expect(spans[0]!.to).toBeLessThan(19);
  expect(spans.at(-1)!.to).toBe(100);
  spans.slice(1).forEach((s, i) => expect(s.from).toBe(spans[i]!.to));
  for (const s of spans) expect(s.to - s.from).toBeLessThanOrEqual(25.1);
  expect(spans.reduce((n, s) => n + toFloat32(pcm, s.from, s.to).length, 0)).toBe(pcm.length);
});

it("keeps short audio whole", () => {
  expect(split(new Int16Array(20 * RATE))).toEqual([{ from: 0, to: 20, done: false }]);
  expect(split(new Int16Array(0))).toEqual([]);
});

it("stores samples closely enough", () => {
  const back = toFloat32(toInt16(new Float32Array([0, 0.5, -0.5, 2, -2])), 0, 1);
  [0, 0.5, -0.5, 1, -1].forEach((x, i) => expect(back[i]).toBeCloseTo(x, 3));
});

it("works on what is about to play first", () => {
  const spans = [0, 20, 40, 60].map((from) => ({ from, to: from + 20, done: false }));
  expect(nextSpan(spans, 45, 30)!.from).toBe(40);
  spans[2]!.done = true;
  expect(nextSpan(spans, 45, 30)!.from).toBe(60);
  spans[3]!.done = true;
  expect(nextSpan(spans, 45, 30)).toBeUndefined();
  expect(nextSpan(spans, 45, Infinity)!.from).toBe(0);
  expect(nextSpan(spans, 0, 10)!.from).toBe(0);
});

it("follows the playing position through speed changes and stalls", () => {
  const clock = new MediaClock();
  clock.add(0, 10, 1);
  clock.add(1, 11, 1);
  clock.add(2, 12, 2);
  clock.add(3, 14, 2);
  clock.add(5, 14, 2);
  expect(clock.toMedia(0.5)).toBeCloseTo(10.5);
  expect(clock.toMedia(2.5)).toBeCloseTo(13);
  expect(clock.toMedia(5.5)).toBeCloseTo(15);
  expect(new MediaClock().toMedia(3)).toBe(3);
});
