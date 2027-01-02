---
name: tinyasr-web
description: Add speech to text to a web page or web app with the tinyasr-web npm package, which runs entirely in the browser with no server or API key. Use it for live microphone dictation, voice input, transcribing audio or video files, SRT or VTT subtitles, automatic captions on a video or audio element, a mic button on a text box, a React dictation hook, or replacing webkitSpeechRecognition and react-speech-recognition with a private, on-device version.
---

# tinyasr-web

On-device speech recognition for the browser. Audio never leaves the device. Each language is a model of about 35 MB
that downloads once from Hugging Face and stays cached. 90+ languages; English and Hindi are the tested ones.

Use something else when the user needs transcription on a server or in Node, speaker labels, translation, automatic
language detection, or word-perfect English (Whisper Large or a cloud service makes fewer mistakes).

```bash
npm install tinyasr-web
```

Without a build step, import from `https://cdn.jsdelivr.net/npm/tinyasr-web@0.5/dist/index.js`.

In a Vite project, add `optimizeDeps: { exclude: ["tinyasr-web"] }` to the Vite config. Without it the dev server
fails with `download-failed` and "Could not load the engine from .../.vite/deps/wasm/...". Builds work either way.

## Rules

1. It runs only in the browser. In Next.js, Remix, Nuxt or SvelteKit, call it from client code: a click handler,
   `useEffect`, `onMounted` or `onMount`, inside a `"use client"` component for Next.js. Importing it on the server is
   safe; calling it there is not.
2. Start the microphone from a click or tap, on HTTPS or localhost. Browsers block it otherwise.
3. `lang` is required, except for `addMic` and `useDictation`, which default to English. One language per recognizer,
   no auto-detect. Regional codes like `en-US` work. See [references/languages.md](references/languages.md).
4. The first use of a language downloads about 35 MB. Always show progress with `onProgress`, or call `preload(lang)`
   earlier, for example when the page opens or the user picks a language. For English live dictation, pass
   `instant: true` to start in seconds with a small model and switch to the full one automatically.
5. Create one recognizer and reuse it. `start()` and `stop()` can be called many times. Stop it when the component
   unmounts.
6. `partial` words are the current draft: replace the shown draft each time. `final` words are settled: append them.
7. Catch errors and show a message based on `error.code`. See [references/errors.md](references/errors.md).
8. Use only the exports listed in [references/api.md](references/api.md). Do not guess options.

## Live microphone

```js
import { createRecognizer, wordsToText } from "tinyasr-web";

const mic = await createRecognizer({
  lang: "en",
  onProgress: ({ progress }) => (status.textContent = `Downloading ${Math.round(progress * 100)}%`),
});
status.textContent = "";

mic.on("partial", (words) => (draft.textContent = wordsToText(words)));
mic.on("final", (words) => transcript.append(wordsToText(words) + " "));
mic.on("error", (error) => (status.textContent = error.message));

startButton.onclick = () => mic.start().catch((error) => (status.textContent = error.message));
stopButton.onclick = () => mic.stop();
```

For English, add `instant: true` to start with Spark, a 2.5 MB model, while the full model downloads. Progress
then has phase `"upgrade"` for the background download, `mic.model` is `"spark"` or `"full"`, and the `upgrade`
event fires when the full model takes over.

`stop()` waits for the last words. For a call, a shared tab or a video, pass `mic.start({ stream })` with any
`MediaStream` that has audio. For speakerphones or pages that play sound, pass
`mic.start({ microphone: { echoCancellation: true, noiseSuppression: true } })`.

## Audio or video file to text

```js
import { transcribe } from "tinyasr-web";

fileInput.onchange = async () => {
  const result = await transcribe(fileInput.files[0], {
    lang: "en",
    onProgress: ({ phase, progress }) => (status.textContent = `${phase} ${Math.round(progress * 100)}%`),
  });
  output.textContent = result.text;
  subtitlesLink.href = URL.createObjectURL(new Blob([result.srt], { type: "text/plain" }));
  subtitlesLink.download = "subtitles.srt";
};
```

The source can be a File, Blob, URL, ArrayBuffer, AudioBuffer or a Float32Array of 16 kHz mono samples. Any format
the browser plays works. The whole file is decoded in memory, so split recordings longer than about two hours. Pass
`onWords` to show text before the file is done, and `signal` to cancel.

## Captions on a video

```js
import { caption } from "tinyasr-web";

const captions = caption(document.querySelector("video"), { lang: "en" });
```

This adds "English (auto)" to the player's captions menu. Nothing downloads until the viewer turns it on. Pass
`show: true` to turn it on at once. `captions.track` is a normal TextTrack, and `captions.srt`, `captions.vtt` and
`captions.remove()` exist. A video from another site needs `crossorigin="anonymous"` and CORS headers. YouTube
embeds and protected videos can't be captioned.

## Mic button on a text box

For voice typing in an existing input or textarea, use `addMic` instead of wiring a recognizer by hand:

```js
import { addMic } from "tinyasr-web";

const mic = addMic(document.querySelector("#message"), { lang: "en" });
// later: mic.remove();
```

It adds a round mic button after the field and types at the cursor, replacing the draft as words settle. It fires
`input` events and sets the value the way React and Vue expect, so controlled fields stay in sync. English starts on
Spark. Style it through `.tinyasr-mic` and its `data-state` (`idle`, `starting`, `listening`, `stopping`), or pass
`{ button }` to use an existing button. In React, call it in `useEffect` with a ref and return `mic.remove`.

## React

```jsx
import { useDictation } from "tinyasr-web/react";

export function Dictation() {
  const { text, interim, state, listening, model, error, toggle, reset } = useDictation({ lang: "en" });

  return (
    <>
      <button onClick={toggle} disabled={state === "starting" || state === "stopping"}>
        {listening ? "Stop" : "Speak"}
      </button>
      <p>{text}</p>
      {error && <p role="alert">{error.message}</p>}
    </>
  );
}
```

`text` is everything heard so far, `interim` the draft at its end. Nothing downloads until the first `start()`. English
starts on Spark and `model` turns to `"full"` when the full model takes over. It stops by itself on unmount, and a new
`lang` starts fresh. Pass `onProgress` to show the download for other languages. The hook file starts with
`"use client"`, so it works in Next.js components.

## Replacing SpeechRecognition

Existing code that uses the browser's `SpeechRecognition` keeps working. Change where it comes from:

```js
import { SpeechRecognition } from "tinyasr-web";
```

For react-speech-recognition, add this once before any component renders:

```js
import Listening from "react-speech-recognition";
import { SpeechRecognition } from "tinyasr-web";

Listening.applyPolyfill(SpeechRecognition);
```

Differences: text has capitals and punctuation (set `recognition.punctuation = false` for exact voice commands),
`confidence` is always 1, there is one alternative, and the first `start()` downloads the language.

To keep the browser's own recognition and use the device only as a fallback (Firefox, offline, or when the
browser's service fails), set `recognition.processLocally = false`. `recognition.engine` tells which one is
listening, and a `fallback` event fires when it moves to the device.

## Before you finish

- Run it on localhost and click through once with an empty cache: the download progress must be visible.
- Deny the microphone once and check the user sees a clear message.
- In a Vite project, check the config has `optimizeDeps: { exclude: ["tinyasr-web"] }`.
- For more threads and faster results, the page can send cross-origin isolation headers. Read
  [references/hosting.md](references/hosting.md) before adding them, because they can break embeds on the page.

## References

- [references/api.md](references/api.md): every export, option, event and result field.
- [references/errors.md](references/errors.md): error codes and what to show or do for each.
- [references/hosting.md](references/hosting.md): speed headers, self-hosting the models and engine, offline use, storage.
- [references/languages.md](references/languages.md): language codes, model files and sizes.
