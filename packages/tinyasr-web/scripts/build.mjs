import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/wasm", { recursive: true });

const sums = readFileSync("vendor/SHA256SUMS", "utf8");
const engineVersion = createHash("sha256").update(sums).digest("hex").slice(0, 12);
for (const line of sums.trim().split("\n")) {
  const [sum, file] = line.split(/\s+/);
  const bytes = readFileSync(`vendor/${file}`);
  if (createHash("sha256").update(bytes).digest("hex") !== sum) throw new Error(`vendor/${file}: wrong checksum`);
  cpSync(`vendor/${file}`, `dist/wasm/${file}`);
}

const common = { bundle: true, target: "es2022", legalComments: "none" };
const inline = async (entry) => {
  const r = await build({ ...common, entryPoints: [entry], format: "iife", minify: true, write: false });
  return JSON.stringify(r.outputFiles[0].text);
};
const [worker, helper, capture] = await Promise.all(
  ["src/worker.ts", "src/helper.ts", "src/capture.ts"].map(inline),
);
await Promise.all([
  build({
    ...common,
    entryPoints: ["src/index.ts"],
    format: "esm",
    outfile: "dist/index.js",
    sourcemap: true,
    define: {
      __WORKER_SOURCE__: worker,
      __HELPER_SOURCE__: helper,
      __CAPTURE_SOURCE__: capture,
      __ENGINE_VERSION__: JSON.stringify(engineVersion),
    },
  }),
  build({
    ...common,
    entryPoints: ["src/react.ts"],
    format: "esm",
    outfile: "dist/react.js",
    banner: { js: '"use client";' },
    external: ["react"],
    plugins: [
      {
        name: "main-entry",
        setup(b) {
          b.onResolve({ filter: /^\.\/index\.js$/ }, () => ({ path: "./index.js", external: true }));
        },
      },
    ],
  }),
  (async () =>
    execFileSync("npx", ["tsc", "--declaration", "--emitDeclarationOnly", "--stripInternal"], { stdio: "inherit" }))(),
]);
