const LOBES = 16;
const PASSBAND = 0.92;

export class Resampler {
  private readonly ratio: number;
  private readonly half: number;
  private readonly kernels = new Map<number, Float32Array>();
  private history: Float32Array;
  private index: number;
  private remainder = 0;

  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {
    this.ratio = Math.min(1, to / from) * PASSBAND;
    this.half = Math.ceil(LOBES / this.ratio);
    this.history = new Float32Array(this.half);
    this.index = this.half;
  }

  process(input: Float32Array): Float32Array {
    if (this.from === this.to) return input.slice();
    const buffer = new Float32Array(this.history.length + input.length);
    buffer.set(this.history);
    buffer.set(input, this.history.length);

    const output: number[] = [];
    while (this.index + this.half < buffer.length) {
      const kernel = this.kernel(this.remainder);
      const start = this.index - this.half + 1;
      let sum = 0;
      for (let i = 0; i < kernel.length; i++) sum += buffer[start + i]! * kernel[i]!;
      output.push(sum);
      this.remainder += this.from;
      this.index += Math.floor(this.remainder / this.to);
      this.remainder %= this.to;
    }

    const drop = Math.min(buffer.length, Math.max(0, this.index - this.half + 1));
    this.history = buffer.slice(drop);
    this.index -= drop;
    return Float32Array.from(output);
  }

  private kernel(remainder: number): Float32Array {
    let kernel = this.kernels.get(remainder);
    if (!kernel) {
      kernel = new Float32Array(this.half * 2);
      const offset = remainder / this.to;
      let sum = 0;
      for (let i = 0; i < kernel.length; i++) {
        const x = i - this.half + 1 - offset;
        const angle = Math.PI * x * this.ratio;
        const sinc = x === 0 ? 1 : Math.sin(angle) / angle;
        const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / this.half);
        kernel[i] = sinc * window;
        sum += kernel[i]!;
      }
      for (let i = 0; i < kernel.length; i++) kernel[i]! /= sum;
      this.kernels.set(remainder, kernel);
    }
    return kernel;
  }
}
