export interface HelperInit {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  control: Int32Array;
  stackTop: number;
  tls: number;
  spin: number;
}

self.onmessage = (ev: MessageEvent<HelperInit>) => {
  const { module, memory, control, stackTop, tls, spin } = ev.data;
  const x = new WebAssembly.Instance(module, {
    env: {
      memory,
      now: () => performance.now() / 1000,
      parallel_for: () => {
        throw new Error("nested parallel step");
      },
    },
  }).exports as any;
  x.__stack_pointer.value = stackTop;
  x.__wasm_init_tls(tls);
  (self as unknown as Worker).postMessage("up");
  let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(control, 0) === seen; k++) if (k > spin) Atomics.wait(control, 0, seen);
    seen = Atomics.load(control, 0);
    const n = control[1]!;
    const task = control[4]!;
    const ctx = control[5]!;
    for (;;) {
      const i = Atomics.add(control, 2, 1);
      if (i >= n) break;
      x.tinyasr_web_task(task, ctx, i);
    }
    Atomics.add(control, 3, 1);
    Atomics.notify(control, 3);
  }
};
