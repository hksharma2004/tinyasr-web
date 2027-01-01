# Hosting, speed and storage

## Faster with cross-origin isolation

Without extra setup it uses one thread. With these two headers on the page it uses up to four:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

They also block images, scripts and iframes from other sites unless those send `Cross-Origin-Resource-Policy` or CORS
headers, and they break popups that talk back to the opener, such as some sign-in flows. Ask before adding them to an
existing site, and check the page afterwards. `result.threads` shows how many threads were used.

Vite, while developing:

```js
export default {
  optimizeDeps: { exclude: ["tinyasr-web"] },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
};
```

Next.js, in `next.config.js`:

```js
module.exports = {
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
    ];
  },
};
```

Vercel, in `vercel.json`:

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
        { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" }
      ]
    }
  ]
}
```

Netlify, in `_headers`:

```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

## The engine files

The engine is four `.wasm` files in `node_modules/tinyasr-web/dist/wasm/`, next to `spark-en.tzf.bin`, the small
English model used by `instant`. They are found with `new URL(..., import.meta.url)`. Vite builds and webpack 5, which
Next.js uses, handle this. Vite's dev server needs `optimizeDeps: { exclude: ["tinyasr-web"] }`, or it looks for them
in `.vite/deps`. If a bundler doesn't find them, the error is `download-failed` and mentions the engine. Then copy the
folder and point to it:

```bash
cp -r node_modules/tinyasr-web/dist/wasm public/tinyasr
```

```js
import { configure } from "tinyasr-web";

configure({ wasmBase: "/tinyasr/" });
```

## Self-hosting the models

Models come from Hugging Face by default. To serve them yourself, download the language file (see languages.md) and
the voice detector, both pinned to the tested revision:

```bash
BASE=https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models
curl -L --create-dirs -o public/models/en-ru-uk.tzf.gz $BASE/en-ru-uk.tzf.gz
curl -L -o public/models/silero_vad.onnx.gz $BASE/silero_vad.onnx.gz
curl -L -o public/models/tinypar.tpar.gz $BASE/tinypar.tpar.gz
```

The last file is only needed with `paragraphs: true`. Then, before any other call:

```js
configure({ modelBase: "/models/" });
```

Serve the `.gz` files as they are, without a `Content-Encoding: gzip` header. The package checks a SHA-256 of every
file, so a different revision fails with `checksum-mismatch`.

## Content Security Policy

With a CSP, the engine needs `blob:` workers and scripts, WebAssembly, and the model host. This policy was tested
with the microphone, files and captions:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src blob:; connect-src 'self' https://huggingface.co https://*.hf.co
```

Without `blob:` in `script-src` the microphone fails to start. With self-hosted models, `connect-src 'self'` is enough.

## Offline

Once a language is downloaded, recognition needs no network. The page itself needs a service worker to open offline.
Check `isDownloaded(lang)` on every visit, because browsers can delete saved files:

```js
if (!(await isDownloaded("en")) && !navigator.onLine) {
  message.textContent = "Connect once to download English.";
}
```

## Storage

Each language takes about 35 MB in the browser's storage. Safari deletes a site's saved files after seven days of use
without a visit, and other browsers may when the disk is nearly full. Ask to keep them:

```js
await navigator.storage.persist();
```

Firefox asks the user. Chrome and Safari decide themselves, and Safari agrees more often for sites added to the Home
Screen or Dock. `clearCache()` deletes everything the package saved.
