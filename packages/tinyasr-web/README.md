<p align="center">
  <a href="https://asr.harsh1.me"><img src="https://raw.githubusercontent.com/hksharma2004/tinyasr-web/main/site/public/logo.png" alt="tinyASR[web]" width="520"></a>
</p>

Speech to text that runs in the browser. No server, no API key, and audio never leaves the device.

**[Try it](https://asr.harsh1.me)** or **[read the docs](https://asr.harsh1.me/docs/)**

```
npm install tinyasr-web
```

With Vite, add `optimizeDeps: { exclude: ["tinyasr-web"] }` to `vite.config.js` so the dev server finds the engine
files.

## Live microphone

```js
import { createRecognizer, wordsToText } from "tinyasr-web";

const mic = await createRecognizer({ lang: "hi" });

mic.on("partial", (words) => console.log("draft:", wordsToText(words)));
mic.on("final", (words) => console.log("final:", wordsToText(words)));
mic.on("turnEnd", () => console.log("the speaker has finished"));

await mic.start();
await mic.stop();
```

Pass `mic.start({ stream })` to use a call or any other `MediaStream` instead of the microphone.

## Start in seconds

The English model is 33 MB. With `instant: true`, typing starts with Spark, a 2.5 MB model that comes with the package,
and the full model takes over at the next pause once it has downloaded.

```js
const mic = await createRecognizer({ lang: "en", instant: true });

mic.on("upgrade", () => console.log("now using the full model"));
```

On a 20 Mbit/s connection the first words came after about 3 seconds instead of 16.

## Audio or video file

```js
import { transcribe } from "tinyasr-web";

const { text, words, srt, vtt } = await transcribe(file, { lang: "en" });
```

## Captions for any video

```js
import { caption } from "tinyasr-web";

caption(document.querySelector("video"), { lang: "en" });
```

This adds automatic captions to the player's own captions menu. They are made on the viewer's device, and nothing downloads until a viewer turns them on. It works with video files and calls, and with live streams except in Safari.

[Options and limits](https://asr.harsh1.me/docs/#captions)

## Already using the browser's SpeechRecognition?

Keep your code and change where it comes from. It then runs on the device, works offline, and also works in browsers that have no speech recognition.

```js
import { SpeechRecognition } from "tinyasr-web";

const recognition = new SpeechRecognition();
```

It also plugs into [react-speech-recognition](https://github.com/JamesBrill/react-speech-recognition):

```js
import Listening from "react-speech-recognition";
import { SpeechRecognition } from "tinyasr-web";

Listening.applyPolyfill(SpeechRecognition);
```

[What's different from the browser's version](https://asr.harsh1.me/docs/#existing)

## AI coding agents

Give your coding agent the skill for this package, so it uses the right functions and options:

| Agent | Add the skill |
| --- | --- |
| Claude Code | `/plugin install tinyasr-web --marketplace hksharma2004/tinyasr-web` |
| Codex | `npx skills add hksharma2004/tinyasr-web -a codex` |
| Cursor | `npx skills add hksharma2004/tinyasr-web -a cursor` |
| Devin | `npx skills add hksharma2004/tinyasr-web -a devin` |

Codex, Cursor and Devin read it from `.agents/skills`. Commit that folder so Devin's cloud sessions and your team get it too.

Then ask in plain words, like "Add voice typing to the notes textarea with tinyasr-web."

## Good to know

- Each language is a download of about 35 MB, the first time only. The browser keeps it, and it then works offline.
- Browsers can delete saved files. Safari does after a week without a visit. [How to handle it](https://asr.harsh1.me/docs/#privacy)
- Every word has a start and end time. End times are approximate.
- Hindi and English are tested, and users have tested French, Vietnamese and Khmer. `languages()` lists the others, which haven't been checked yet.
- It handles one language at a time, and doesn't label speakers or translate.
- To use several processor threads, serve your page with these headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

## Credits

Built on [TinyASR](https://github.com/dkaraush/tinyasr) by its authors, with their [models](https://huggingface.co/TelegramMessenger/TinyASR). This is an independent project. Apache 2.0.
