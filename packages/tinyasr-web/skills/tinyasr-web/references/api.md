# tinyasr-web API

Everything below is exported from `"tinyasr-web"`. TypeScript types ship with the package.

## transcribe(source, options): Promise<Transcript>

Transcribes a whole recording.

`source`: File, Blob, URL string, ArrayBuffer, AudioBuffer, or Float32Array of 16 kHz mono samples.

| Option | Type | Notes |
| --- | --- | --- |
| `lang` | string | Required. |
| `onProgress` | `({ phase, progress }) => void` | `phase` is `"download"` or `"transcribe"`, `progress` goes from 0 to 1. |
| `onWords` | `(words: Word[]) => void` | Each new group of words, before the file is done. |
| `paragraphs` | boolean | Splits long text into paragraphs. Off by default. Downloads a small extra model. |
| `signal` | AbortSignal | Cancels. The promise rejects with an `AbortError`. |

| Result field | Type | Notes |
| --- | --- | --- |
| `text` | string | The whole transcript. |
| `words` | `Word[]` | `{ text, start, end }` in seconds. End times are approximate. |
| `srt`, `vtt` | string | Ready-made subtitle files. |
| `lang` | string | The resolved language code. |
| `duration` | number | Audio length in seconds. |
| `elapsed` | number | Seconds spent transcribing, without the download. |
| `threads` | number | Threads used: 1, or up to 4 with cross-origin isolation. |

## createRecognizer(options): Promise<Recognizer>

Downloads the language if needed and returns a live recognizer.

| Option | Type | Notes |
| --- | --- | --- |
| `lang` | string | Required. |
| `instant` | boolean | English only. Start with Spark, a 2.5 MB model in the package, and switch to the full model at a pause once it downloads. Ignored once the full model is saved. |
| `onProgress` | `({ phase, progress }) => void` | Download progress. With `instant`, phase `"upgrade"` reports the full model downloading in the background. |
| `signal` | AbortSignal | Cancels the download. |

### Recognizer

| Member | Notes |
| --- | --- |
| `start(options?)` | Promise. Opens the microphone and starts listening. Rejects if not idle. Call from a user gesture. |
| `stop()` | Promise. Stops after the last words arrive. Safe to call twice. |
| `on(event, listener)` | Returns a function that removes the listener. |
| `state` | `"idle"`, `"starting"`, `"listening"` or `"stopping"`. |
| `time` | Seconds since listening started. |
| `model` | `"spark"` or `"full"`. Always `"full"` without `instant`. |

`start` options: `stream` (any MediaStream with audio, instead of the microphone), `microphone`
(MediaTrackConstraints, for example `{ echoCancellation: true, noiseSuppression: true }`; all processing is off by
default), `context` (an AudioContext to reuse).

| Event | Value | Meaning |
| --- | --- | --- |
| `partial` | `LiveWord[]` | The current draft. Replace the previous draft. Can be empty. |
| `final` | `LiveWord[]` | Settled words. Append them. |
| `turnEnd` | `{ at, probability }` | The speaker seems to have finished. `at` is seconds since start. |
| `state` | string | The new state. |
| `upgrade` | `"full"` | With `instant`, the full model took over. |
| `error` | Error | Listening stopped, for example `microphone-lost`. Text already received stays valid. |

A `LiveWord` is `{ id, text, start, end }`. The `id` stays the same while the word settles, so use it as a list key.

## addMic(field, options): Mic

Adds a mic button to an `<input>` or `<textarea>` and types what is said at the cursor. Nothing downloads until the
first click.

| Option | Type | Notes |
| --- | --- | --- |
| `lang` | string | Default `"en"`. |
| `instant` | boolean | Default `true`. English starts on Spark. |
| `button` | HTMLButtonElement | Use this button instead of adding one. |
| `onProgress` | `({ phase, progress }) => void` | Download progress. |
| `onError` | `(error) => void` | Default: a console warning. |

| Member | Notes |
| --- | --- |
| `button` | The button. It has `data-state` and, once started, `data-model`. |
| `state` | `"idle"`, `"starting"`, `"listening"` or `"stopping"`. |
| `model` | `"spark"`, `"full"`, or `null` before the first start. |
| `start()`, `stop()` | Promises. The button calls them too. |
| `remove()` | Stops, takes the button away and lets go of the field. |

## useDictation(options): Dictation

From `tinyasr-web/react`. Needs React 18 or later.

| Option | Type | Notes |
| --- | --- | --- |
| `lang` | string | Default `"en"`. Changing it stops and starts fresh. |
| `instant` | boolean | Default `true`. |
| `onProgress` | `({ phase, progress }) => void` | Download progress. |

| Returns | Notes |
| --- | --- |
| `text` | Everything heard, with the draft at the end. |
| `final`, `interim` | The settled part and the draft. |
| `state`, `listening` | Recognizer state, and whether it is `"listening"`. |
| `model` | `"spark"`, `"full"`, or `null` before the first start. |
| `error` | The last error, or `null`. |
| `start(options?)`, `stop()`, `toggle()` | Same `start` options as a recognizer. Call from a click. |
| `reset()` | Clears the text. |

## caption(media, options): Captions

Adds automatic captions to a `<video>` or `<audio>` element. Returns at once; work starts when the track is turned on.

| Option | Type | Notes |
| --- | --- | --- |
| `lang` | string | Required. The spoken language. |
| `show` | boolean | Turn captions on now. This starts the download. |
| `label` | string | Name in the captions menu. Default like "English (auto)". |
| `audio` | URL string or Blob | Same sound as the video, read instead of it. No size limit. |
| `ahead` | number | Seconds prepared ahead of playback. 120 by default. `Infinity` captions the whole file. |
| `wordByWord` | boolean | Words appear as spoken. `false` shows whole phrases. |
| `loadingText` | `(progress) => string` | Text shown while getting ready. |
| `onWords` | `(words) => void` | Each new group of words. |
| `onProgress` | `({ phase, progress }) => void` | Download progress. |
| `onError` | `(error) => void` | Captions stopped. They are turned off first. |

`Captions` has `track` (a TextTrack: set `mode` to `"showing"`, `"hidden"` or `"disabled"`), `words`, `srt`, `vtt`
and `remove()`. To draw captions yourself, set the mode to `"hidden"` and listen for `cuechange` on the track. An
`<audio>` element needs that, since it has nowhere to show them.

Video files up to 30 minutes and 100 MB are read ahead, so words appear exactly as spoken, even muted or after a
seek. Longer videos, live streams, hls.js and calls are captioned while playing, about a second behind.

## SpeechRecognition

A class with the same interface as the browser's `SpeechRecognition`: `lang`, `continuous`, `interimResults`,
`maxAlternatives`, `start(track?)`, `stop()`, `abort()`, the `on*` handlers and `addEventListener`. Extra field:
`punctuation` (true by default) and `instant` (false by default, English only, same as the `createRecognizer` option). Static `SpeechRecognition.available({ langs })` returns `"available"`,
`"downloadable"` or `"unavailable"`, and `SpeechRecognition.install({ langs })` downloads them.

`processLocally` is true by default: recognition always runs on the device. Set it to false to use the browser's own
recognition when there is one and the page is online, and move to the device when the browser has none (Firefox), is
offline, or fails with `network`, `service-not-allowed` or `language-not-supported`. Results so far are kept, and the
`fallback` event fires when it moves. `engine` is `"browser"`, `"device"`, or null when not listening. Chrome and Safari
send audio to their servers while their own recognition is in use.

Error events use the standard codes: `not-allowed`, `audio-capture`, `language-not-supported`, `network`,
`service-not-allowed`.

## Models and setup

| Export | Notes |
| --- | --- |
| `preload(lang, { onProgress, signal })` | Downloads a language now. |
| `isDownloaded(lang)` | Promise<boolean>. Check on every visit; browsers can delete saved files. |
| `clearCache()` | Deletes all saved models. |
| `configure({ modelBase, wasmBase, threads })` | Call before anything else. `modelBase`: folder with self-hosted models. `wasmBase`: folder with the engine files. `threads`: cap on threads. |
| `dispose()` | Shuts the engine down. The next call starts a new one. |
| `languages()` | All supported language codes. |
| `wordsToText(words)`, `wordsToSrt(words)`, `wordsToVtt(words)` | Format a word list. Work with live words too. |
| `TinyAsrError` | Error class with a `code`. |
