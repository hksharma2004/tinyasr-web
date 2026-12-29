import type { Word } from "./format.js";

export type NativeEvent =
  | { type: "commit" | "replace"; words: Word[] }
  | { type: "partial"; open: Word[]; tail: Word[] }
  | { type: "eou"; at: number; p: number };

export interface NativeSession {
  push(pcm: Float32Array): NativeEvent[];
  finish(): NativeEvent[];
  free(): void;
}

export interface NativeFile {
  push(pcm: Float32Array): void;
  finish(): void;
  next(): Word[] | null;
  position(): number;
  free(): void;
}

const ERROR_SIZE = 512;

export class Native {
  constructor(
    private readonly asr: any,
    private readonly memory: WebAssembly.Memory,
    readonly threads = 1,
  ) {}

  loadModel(bytes: Uint8Array, vad: Uint8Array, paragraphs: Uint8Array | null): number {
    const model = this.withBytes(bytes, (p, n) =>
      this.withBytes(vad, (vp, vn) =>
        this.checked("could not load the model", (err, size) => this.asr.tinyasr_load(p, n, vp, vn, err, size)),
      ),
    );
    if (paragraphs) {
      this.withBytes(paragraphs, (p, n) =>
        this.checked("could not load the paragraph model", (err, size) =>
          this.asr.tinyasr_set_para(model, p, n, err, size),
        ),
      );
    }
    if (this.threads > 1) {
      this.asr.tinyasr_set_parallel_for(model, this.asr.tinyasr_web_parallel_for(), 0, this.threads);
    }
    return model;
  }

  freeModel(model: number): void {
    this.asr.tinyasr_free(model);
  }

  openSession(model: number, lang: string, beam: number, lowPower: boolean): NativeSession {
    const { asr } = this;
    const session = this.withLanguage(lang, (code, err, size) =>
      asr.tinyasr_session_new(model, code, asr.tinyasr_clock(), beam, lowPower ? 1 : 0, err, size),
    );
    return {
      push: (pcm) => JSON.parse(this.withSamples(pcm, (p, n) => this.text(asr.tinyasr_session_push(session, p, n)))),
      finish: () => JSON.parse(this.text(asr.tinyasr_session_finish(session))),
      free: () => asr.tinyasr_session_free(session),
    };
  }

  openFile(model: number, lang: string, beam: number): NativeFile {
    const { asr } = this;
    const file = this.withLanguage(lang, (code, err, size) => asr.tinyasr_file_new(model, code, beam, err, size));
    return {
      push: (pcm) => this.withSamples(pcm, (p, n) => asr.tinyasr_file_push(file, p, n)),
      finish: () => asr.tinyasr_file_finish(file),
      next: () => {
        const p = asr.tinyasr_file_next(file);
        return p ? JSON.parse(this.text(p)) : null;
      },
      position: () => asr.tinyasr_file_position(file),
      free: () => asr.tinyasr_file_free(file),
    };
  }

  private heap(): Uint8Array {
    return new Uint8Array(this.memory.buffer);
  }

  private text(pointer: number): string {
    const heap = this.heap();
    return new TextDecoder().decode(heap.slice(pointer, heap.indexOf(0, pointer)));
  }

  private withBytes<T>(bytes: Uint8Array, use: (pointer: number, length: number) => T): T {
    const pointer = this.asr.tinyasr_alloc(bytes.length);
    try {
      this.heap().set(bytes, pointer);
      return use(pointer, bytes.length);
    } finally {
      this.asr.tinyasr_dealloc(pointer, bytes.length);
    }
  }

  private withSamples<T>(pcm: Float32Array, use: (pointer: number, length: number) => T): T {
    return this.withBytes(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), (p) => use(p, pcm.length));
  }

  private withLanguage(lang: string, open: (code: number, err: number, size: number) => number): number {
    return this.withBytes(new TextEncoder().encode(`${lang}\0`), (code) =>
      this.checked("could not start recognition", (err, size) => open(code, err, size)),
    );
  }

  private checked(fallback: string, call: (err: number, size: number) => number): number {
    const err = this.asr.tinyasr_alloc(ERROR_SIZE);
    try {
      this.heap()[err] = 0;
      const result = call(err, ERROR_SIZE);
      if (!result) throw new Error(this.text(err) || fallback);
      return result;
    } finally {
      this.asr.tinyasr_dealloc(err, ERROR_SIZE);
    }
  }
}
