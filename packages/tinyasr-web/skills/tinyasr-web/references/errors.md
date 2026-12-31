# Errors

Errors from the package are `TinyAsrError` instances with a `code`. Cancelling with an AbortSignal rejects with a
normal `AbortError` instead, which usually needs no message.

```js
import { TinyAsrError } from "tinyasr-web";

const MESSAGES = {
  "microphone-denied": "Allow the microphone in the address bar, then try again.",
  "microphone-unavailable": "No microphone was found.",
  offline: "Connect once to download this language.",
  "download-failed": "The download stopped. Try again to continue it.",
};

function explain(error) {
  if (error.name === "AbortError") return "";
  if (!(error instanceof TinyAsrError)) return "Something went wrong. Try again.";
  return MESSAGES[error.code] ?? error.message;
}
```

| Code | What happened | What to show or do |
| --- | --- | --- |
| `microphone-denied` | The user or the browser blocked the microphone. | Ask them to allow it in the address bar, then try again. |
| `microphone-unavailable` | No microphone, a stream without audio, or the page isn't on HTTPS or localhost. | Check for a microphone. In development, use localhost, not a LAN IP over http. |
| `microphone-lost` | The microphone was unplugged or turned off while listening. Comes as an `error` event. | Keep the text so far and offer to start again. |
| `audio-unavailable` | Captions can't hear the video: no sound, protected, or another site without CORS. | Add `crossorigin="anonymous"` and CORS headers, or pass the sound as `audio`. |
| `unsupported-language` | No model for that code. | Pick a code from `languages()`. |
| `decode-failed` | The browser can't read the file, or it has no audio. | Ask for another format, such as MP3, M4A, WAV, MP4 or WebM. |
| `offline` | No connection, and the model or engine isn't saved yet. | "Connect once to download this language." |
| `download-failed` | A model, the engine or the audio file couldn't be downloaded. | Offer a retry. A retry continues where it stopped. If the message mentions the engine, see hosting.md. |
| `checksum-mismatch` | A downloaded model is damaged or a different version. | Call `clearCache()` and try again. |
| `engine-failed` | The recognizer crashed or was disposed. | Try again; the next call starts a new engine. |

Calling `start()` while the recognizer is not idle throws a plain Error. Disable the start button unless `state` is
`"idle"`.
