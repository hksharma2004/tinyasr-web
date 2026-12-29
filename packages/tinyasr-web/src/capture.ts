import { Resampler } from "./resampler.js";

declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const BLOCK = 640;
const FRAME = 128;

class Capture extends AudioWorkletProcessor {
  private readonly resampler = new Resampler(sampleRate, 16000);
  private block = new Float32Array(BLOCK);
  private filled = 0;
  private target: MessagePort | null = null;
  private ended = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<MessagePort | "end">) => {
      if (data !== "end") {
        this.target = data;
        return;
      }
      this.ended = true;
      this.send(this.block.slice(0, this.filled));
      this.target?.postMessage(null);
    };
  }

  process([input]: Float32Array[][]): boolean {
    if (this.ended) return false;
    const samples = this.resampler.process(input?.[0] ?? new Float32Array(FRAME));
    for (const sample of samples) {
      this.block[this.filled++] = sample;
      if (this.filled === BLOCK) {
        this.send(this.block);
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }

  private send(block: Float32Array<ArrayBuffer>): void {
    if (block.length) this.target?.postMessage(block, [block.buffer]);
  }
}

registerProcessor("tinyasr-capture", Capture);
