import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

function serviceWorker() {
  return {
    name: "service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const hash = createHash("sha256");
      const files = [];
      for (const [name, item] of Object.entries(bundle).sort()) {
        if (!/\.(html|js|css)$|inter-latin-wght.*\.woff2$/.test(name)) continue;
        files.push(`/${name.replace(/index\.html$/, "")}`);
        hash.update(name).update(item.code ?? item.source);
      }
      for (const name of readdirSync("public").sort()) {
        if (!/\.(svg|webmanifest)$/.test(name)) continue;
        files.push(`/${name}`);
        hash.update(name).update(readFileSync(`public/${name}`));
      }
      const source = readFileSync("src/sw.js", "utf8")
        .replace("__FILES__", JSON.stringify(files))
        .replace("__VERSION__", hash.digest("hex").slice(0, 12));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default {
  server: { headers },
  preview: { headers },
  plugins: [serviceWorker()],
  build: {
    target: "es2022",
    assetsDir: "files",
    rolldownOptions: { input: ["index.html", "docs/index.html", "captions/index.html", "showcase/index.html", "sponsor/index.html"] },
  },
};
