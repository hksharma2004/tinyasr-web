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

## Mic button for any text box

```js
import { addMic } from "tinyasr-web";

addMic(document.querySelector("textarea"));
```

This puts a mic button next to the field and types what you say at the cursor. English starts on Spark, so the first words come in seconds. It works with fields that React or Vue control too. Pass `{ lang: "hi" }` for another language, or `{ button }` to use your own.

## React

```jsx
import { useDictation } from "tinyasr-web/react";

function Note() {
  const { text, listening, toggle } = useDictation();

  return (
    <>
      <button onClick={toggle}>{listening ? "Stop" : "Speak"}</button>
      <p>{text}</p>
    </>
  );
}
```

English starts on Spark and moves to the full model on its own, and `model` says which one is in use.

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

To keep the browser's own recognition and use the device only when it isn't there, is offline or fails:

```js
const recognition = new SpeechRecognition();
recognition.processLocally = false;
recognition.onfallback = () => console.log(recognition.engine);
```

It moves to the device in Firefox, offline, or when the browser's service fails, and keeps the results so far. Chrome and Safari send audio to their servers while their own recognition is in use.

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

## Credits

Built on [TinyASR](https://github.com/dkaraush/tinyasr) by its authors, with their [models](https://huggingface.co/TelegramMessenger/TinyASR). This is an independent project. Apache 2.0.
