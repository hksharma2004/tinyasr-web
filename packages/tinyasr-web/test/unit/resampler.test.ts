import { describe, expect, it } from "vitest";
import { Resampler } from "../../src/resampler.js";

const tone = (hz: number, rate: number, seconds = 1) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));

function resample(input: Float32Array, from: number, to: number, block = 128): Float32Array {
  const resampler = new Resampler(from, to);
  const out: number[] = [];
  for (let at = 0; at < input.length; at += block) out.push(...resampler.process(input.subarray(at, at + block)));
  return Float32Array.from(out);
}

const middle = (pcm: Float32Array) => pcm.subarray(pcm.length * 0.2, pcm.length * 0.8);
const rms = (pcm: Float32Array) => Math.sqrt(pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length);

describe("Resampler", () => {
  it.each([48000, 44100, 96000, 32000, 8000])("keeps a 1 kHz tone intact from %i Hz", (rate) => {
    const out = resample(tone(1000, rate), rate, 16000);
    expect(Math.abs(out.length - 16000)).toBeLessThan(80);
    const expected = tone(1000, 16000);
    const worst = middle(out.map((x, i) => Math.abs(x - expected[i]!))).reduce((a, b) => Math.max(a, b));
    expect(worst).toBeLessThan(0.005);
  });

  it.each([48000, 44100])("removes sound above 8 kHz from %i Hz", (rate) => {
    expect(rms(middle(resample(tone(10000, rate), rate, 16000)))).toBeLessThan(0.001);
  });

  it("gives the same samples for any block size", () => {
    const input = tone(700, 44100);
    const small = resample(input, 44100, 16000, 128);
    const large = resample(input, 44100, 16000, 5000);
    expect(small).toEqual(large);
  });

  it("does not drift over a long recording", () => {
    const resampler = new Resampler(44100, 16000);
    const block = new Float32Array(441);
    let samples = 0;
    for (let i = 0; i < 6000; i++) samples += resampler.process(block).length;
    expect(Math.abs(samples - 60 * 16000)).toBeLessThan(80);
  });

  it("copies 16 kHz audio unchanged", () => {
    const input = tone(440, 16000);
    expect(resample(input, 16000, 16000)).toEqual(input);
  });
});
