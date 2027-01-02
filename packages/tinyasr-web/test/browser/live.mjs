import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import * as playwright from "playwright";
import { wordErrorRate } from "../wer.mjs";

export async function prepare(page) {
  await page.exposeFunction("click", () => page.mouse.click(10, 10));
  await page.evaluate(() => {
    window.wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    window.watch = (recognizer) => {
      const log = { partial: 0, partialBeforeFinal: 0, turns: 0, words: [], states: [], errors: [] };
      recognizer.on("partial", (words) => {
        if (words.length) log.partial++;
        if (words.length && !log.words.length) log.partialBeforeFinal++;
      });
      recognizer.on("final", (words) => log.words.push(...words));
      recognizer.on("turnEnd", () => log.turns++);
      recognizer.on("state", (state) => log.states.push(state));
      recognizer.on("error", (err) => log.errors.push(err.code ?? String(err)));
      return log;
    };
    window.text = (log) => asr.wordsToText(log.words);
    window.speaker = async () => {
      await click();
      const context = new AudioContext();
      await context.resume();
      const output = context.createMediaStreamDestination();
      return {
        stream: output.stream,
        async play(url) {
          const source = context.createBufferSource();
          source.buffer = await context.decodeAudioData(await (await fetch(url)).arrayBuffer());
          source.connect(output);
          source.start();
          await new Promise((resolve) => (source.onended = resolve));
        },
      };
    };
    window.phoneCall = async (stream) => {
      const [here, there] = [new RTCPeerConnection(), new RTCPeerConnection()];
      here.onicecandidate = (e) => there.addIceCandidate(e.candidate);
      there.onicecandidate = (e) => here.addIceCandidate(e.candidate);
      const answered = new Promise((resolve) => (there.ontrack = (e) => resolve(e.streams[0])));
      here.addTrack(stream.getAudioTracks()[0], stream);
      await here.setLocalDescription();
      await there.setRemoteDescription(here.localDescription);
      await there.setLocalDescription();
      await here.setRemoteDescription(there.localDescription);
      return { stream: await answered, hangUp: () => there.getTransceivers()[0].stop() };
    };
  });
}

export const live = {
  async "transcribes a stream while it plays"({ open, clip }) {
    const page = await open({ isolated: true });
    const clips = [clip("en", 0), clip("en", 1)];
    const r = await page.evaluate(
      async (urls) => {
        const recognizer = await asr.createRecognizer({ lang: "en" });
        const log = watch(recognizer);
        const { stream, play } = await speaker();
        await recognizer.start({ stream });
        for (const url of urls) {
          await play(url);
          await wait(1);
        }
        await recognizer.stop();
        return { ...log, text: text(log), live: stream.getAudioTracks()[0].readyState };
      },
      clips.map((c) => c.url),
    );
    const wer = wordErrorRate([clips.map((c) => c.transcript).join(" ")], [r.text]);
    assert(wer < 15, `${wer.toFixed(0)}% wrong: ${r.text}`);
    assert(r.partialBeforeFinal > 0, "no partial words before the first final");
    assert(r.turns >= 1, "no turn end");
    assert.equal(new Set(r.words.map((w) => w.id)).size, r.words.length);
    assert.deepEqual(r.states, ["starting", "listening", "stopping", "idle"]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.live, "live");
  },

  async "starts on Spark and moves to the full model while listening"({ open, clip, models }) {
    models.faults.delay = 4000;
    const page = await open({ isolated: true });
    const clips = [0, 1, 2, 3].map((i) => clip("en", i));
    const r = await page.evaluate(
      async (urls) => {
        const progress = [];
        const t = performance.now();
        const recognizer = await asr.createRecognizer({ lang: "en", instant: true, onProgress: (p) => progress.push(p) });
        const ready = performance.now() - t;
        const first = recognizer.model;
        const log = watch(recognizer);
        const upgrades = [];
        recognizer.on("upgrade", (model) => upgrades.push({ model, words: log.words.length }));
        const { stream, play } = await speaker();
        await recognizer.start({ stream });
        for (const url of urls) {
          await play(url);
          await wait(1);
        }
        await recognizer.stop();
        const again = await asr.createRecognizer({ lang: "en", instant: true });
        return { ...log, text: text(log), ready, first, upgrades, last: recognizer.model, again: again.model, progress };
      },
      clips.map((c) => c.url),
    );
    const wer = wordErrorRate([clips.map((c) => c.transcript).join(" ")], [r.text]);
    assert.equal(r.first, "spark");
    assert.equal(r.last, "full");
    assert.equal(r.again, "full");
    assert.equal(r.upgrades.length, 1);
    assert(r.upgrades[0].words > 0 && r.upgrades[0].words < r.words.length, `switched after ${r.upgrades[0].words} words`);
    assert(wer < 15, `${wer.toFixed(0)}% wrong: ${r.text}`);
    assert.equal(new Set(r.words.map((w) => w.id)).size, r.words.length);
    assert.deepEqual(r.errors, []);
    for (const phase of ["download", "upgrade"]) {
      const steps = r.progress.filter((p) => p.phase === phase).map((p) => p.progress);
      assert.deepEqual(steps, steps.toSorted((a, b) => a - b), `${phase} went backwards`);
      assert.equal(steps.at(-1), 1, `${phase} did not finish`);
    }
    const packs = models.requests.filter((q) => q.file.endsWith(".tzf.gz")).map((q) => q.file);
    assert.deepEqual(packs, ["en-ru-uk.tzf.gz"]);
    return `ok (ready in ${(r.ready / 1000).toFixed(1)}s, switched after ${r.upgrades[0].words} of ${r.words.length} words)`;
  },

  async "types into a text box from a mic button"({ open, clip, models }) {
    models.faults.delay = 4000;
    const page = await open({ isolated: true });
    const clips = [clip("en", 0), clip("en", 1)];
    await page.evaluate(async () => {
      const box = document.createElement("textarea");
      box.value = "Dear team, thanks.";
      document.body.append(box);
      const { stream, play } = await speaker();
      box.focus();
      box.setSelectionRange(10, 10);
      MediaDevices.prototype.getUserMedia = async () => stream;
      window.play = play;
      window.seen = { inputs: 0, states: [] };
      box.addEventListener("input", () => seen.inputs++);
      window.mic = asr.addMic(box);
      new MutationObserver(() => seen.states.push(mic.button.dataset.state)).observe(mic.button, {
        attributeFilter: ["data-state"],
      });
    });
    await page.click(".tinyasr-mic");
    const r0 = await page.evaluate(async (urls) => {
      while (mic.state !== "listening") await wait(0.05);
      const model = mic.model;
      for (const url of urls) {
        await play(url);
        await wait(1);
      }
      return { model, pressed: mic.button.ariaPressed };
    }, clips.map((c) => c.url));
    await page.click(".tinyasr-mic");
    const r = await page.evaluate(async () => {
      while (mic.state !== "idle") await wait(0.05);
      const value = document.querySelector("textarea").value;
      mic.remove();
      return { value, ...seen, left: document.querySelectorAll(".tinyasr-mic").length, label: mic.button.ariaLabel };
    });
    assert.equal(r0.model, "spark");
    assert.equal(r0.pressed, "true");
    assert(r.value.startsWith("Dear team, "), r.value);
    assert(r.value.endsWith(" thanks."), r.value);
    const spoken = r.value.slice("Dear team, ".length, -" thanks.".length);
    const wer = wordErrorRate([clips.map((c) => c.transcript).join(" ")], [spoken]);
    assert(wer < 20, `${wer.toFixed(0)}% wrong: ${spoken}`);
    assert(r.inputs > 2, `${r.inputs} input events`);
    assert.deepEqual(r.states.filter((s, i) => s !== r.states[i - 1]), ["starting", "listening", "stopping", "idle"]);
    assert.equal(r.left, 0);
    return `ok (${spoken.split(" ").length} words typed)`;
  },

  async "dictates in React, into state and into a controlled text box"({ open, clip, models }) {
    models.faults.delay = 4000;
    await build({
      entryPoints: [fileURLToPath(new URL("react-app.mjs", import.meta.url))],
      bundle: true,
      format: "esm",
      outfile: fileURLToPath(new URL("../../.cache/react-app.js", import.meta.url)),
      external: ["/dist/*"],
      plugins: [
        {
          name: "engine",
          setup(b) {
            b.onResolve({ filter: /^\.\/index\.js$/ }, () => ({ path: "/dist/index.js", external: true }));
          },
        },
      ],
      define: { "process.env.NODE_ENV": '"development"' },
      logLevel: "error",
    });
    const page = await open({ isolated: true });
    const clips = [clip("en", 0), clip("en", 1)];
    await page.evaluate(async () => {
      const speakers = [await speaker(), await speaker()];
      MediaDevices.prototype.getUserMedia = async () => speakers[0].stream;
      window.play = (url) => speakers[0].play(url);
      window.nextSpeaker = () => speakers.shift();
      await import("/.cache/react-app.js");
      mountApp();
      while (!window.mic) await wait(0.05);
    });
    const say = (urls) =>
      page.evaluate(async (urls) => {
        for (const url of urls) {
          await play(url);
          await wait(1);
        }
      }, urls);
    const until = (check) => page.waitForFunction(check, null, { timeout: 60000 });

    await page.click("#toggle");
    await until(() => dictation.listening);
    const first = await page.evaluate(() => dictation.model);
    await say(clips.map((c) => c.url));
    await page.click("#toggle");
    await until(() => dictation.state === "idle");
    const hook = await page.evaluate(() => {
      nextSpeaker();
      return { text: dictation.text, shown: document.querySelector("#said").textContent };
    });

    await page.click(".tinyasr-mic");
    await until(() => mic.state === "listening");
    await say([clips[0].url]);
    await page.click(".tinyasr-mic");
    await until(() => mic.state === "idle");
    const box = await page.evaluate(() => ({ value: document.querySelector("textarea").value, state: note }));

    assert.equal(first, "spark");
    assert.equal(hook.shown, hook.text);
    const wer = wordErrorRate([clips.map((c) => c.transcript).join(" ")], [hook.text]);
    assert(wer < 20, `${wer.toFixed(0)}% wrong: ${hook.text}`);
    assert.equal(box.state, box.value, "React state did not follow the text box");
    assert(box.value.startsWith("Hello "), box.value);
    const typed = wordErrorRate([clips[0].transcript], [box.value.slice("Hello ".length)]);
    assert(typed < 25, `${typed.toFixed(0)}% wrong: ${box.value}`);
    return `ok (${hook.text.split(" ").length} words in state)`;
  },

  async "uses the full model straight away once it is downloaded"({ open }) {
    const page = await open();
    const r = await page.evaluate(async () => {
      await asr.preload("en");
      const instant = await asr.createRecognizer({ lang: "en", instant: true });
      const hindi = await asr.createRecognizer({ lang: "hi", instant: true });
      return { instant: instant.model, hindi: hindi.model };
    });
    assert.deepEqual(r, { instant: "full", hindi: "full" });
  },

  async "keeps the last words when stopped, and starts again"({ open, clip }) {
    const page = await open({ isolated: true });
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      const recognizer = await asr.createRecognizer({ lang: "en" });
      const early = recognizer.start({ stream: (await speaker()).stream });
      await recognizer.stop();
      await early;
      const afterEarly = recognizer.state;
      const log = watch(recognizer);
      const first = await speaker();
      await recognizer.start({ stream: first.stream });
      const twice = await attempt(recognizer.start({ stream: first.stream }));
      await first.play(url);
      await Promise.all([recognizer.stop(), recognizer.stop()]);
      const atStop = text(log);
      await wait(0.5);
      const later = text(log);

      log.words.length = 0;
      const second = await speaker();
      await recognizer.start({ stream: second.stream });
      await second.play(url);
      await recognizer.stop();
      return { afterEarly, twice, atStop, later, again: text(log) };
    }, url);
    assert.equal(r.afterEarly, "idle");
    assert.match(r.twice.message, /start\(\) was called while listening/);
    assert(wordErrorRate([transcript], [r.atStop]) < 20, r.atStop);
    assert.equal(r.later, r.atStop);
    assert(wordErrorRate([transcript], [r.again]) < 20, r.again);
  },

  async "listens while a file in another language is transcribed"({ open, clip }) {
    const page = await open({ isolated: true });
    const en = clip("en", 0);
    const hi = clip("hi", 0);
    const r = await page.evaluate(
      async ([en, hi]) => {
        const recognizer = await asr.createRecognizer({ lang: "en" });
        const log = watch(recognizer);
        const { stream, play } = await speaker();
        await recognizer.start({ stream });
        const [, file] = await Promise.all([play(en), asr.transcribe(hi, { lang: "hi" })]);
        await recognizer.stop();
        return { live: text(log), file: file.text, errors: log.errors };
      },
      [en.url, hi.url],
    );
    assert.equal(r.file, hi.transcript);
    assert(wordErrorRate([en.transcript], [r.live]) < 20, r.live);
    assert.deepEqual(r.errors, []);
  },

  async "reports microphone and engine problems"({ open, clip }) {
    const page = await open({ isolated: true });
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      const recognizer = await asr.createRecognizer({ lang: "en" });
      const log = watch(recognizer);
      const refuse = (name) => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", name));
        return attempt(recognizer.start());
      };
      const denied = await refuse("NotAllowedError");
      const missing = await refuse("NotFoundError");
      const silent = await attempt(recognizer.start({ stream: new MediaStream() }));

      const { stream, play } = await speaker();
      const call = await phoneCall(stream);
      await recognizer.start({ stream: call.stream });
      await play(url);
      call.hangUp();
      while (recognizer.state !== "idle") await wait(0.05);
      const lost = { errors: log.errors.splice(0), text: text(log) };

      const microphone = (await speaker()).stream;
      navigator.mediaDevices.getUserMedia = async () => microphone;
      await recognizer.start();
      asr.dispose();
      await wait(0.1);
      const disposed = {
        errors: log.errors.splice(0),
        state: recognizer.state,
        microphone: microphone.getAudioTracks()[0].readyState,
      };

      const last = await speaker();
      log.words.length = 0;
      await recognizer.start({ stream: last.stream });
      await last.play(url);
      await recognizer.stop();
      return { denied, missing, silent, lost, disposed, after: text(log) };
    }, url);
    assert.equal(r.denied.code, "microphone-denied");
    assert.equal(r.missing.code, "microphone-unavailable");
    assert.equal(r.silent.code, "microphone-unavailable");
    assert.deepEqual(r.lost.errors, ["microphone-lost"]);
    assert(wordErrorRate([transcript], [r.lost.text]) < 20, r.lost.text);
    assert.deepEqual(r.disposed, { errors: ["engine-failed"], state: "idle", microphone: "ended" });
    assert(wordErrorRate([transcript], [r.after]) < 20, r.after);
  },

  async "opens a real microphone"({ name, models, openPage, clip, origin }) {
    if (name !== "chromium") return "skip";
    const { url, transcript } = clip("en", 0);
    const file = fileURLToPath(new URL(`../..${url}`, import.meta.url));
    const browser = await playwright.chromium.launch({
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-audio-capture=${file}%noloop`,
      ],
    });
    try {
      const page = await openPage(await browser.newContext(), origin, models);
      await prepare(page);
      const r = await page.evaluate(async (url) => {
        const bytes = await (await fetch(url)).arrayBuffer();
        const { duration } = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
        const recognizer = await asr.createRecognizer({ lang: "en" });
        const log = watch(recognizer);
        await recognizer.start();
        await wait(duration + 1);
        await recognizer.stop();
        return { text: text(log), errors: log.errors };
      }, url);
      assert(wordErrorRate([transcript], [r.text]) < 25, r.text);
      assert.deepEqual(r.errors, []);
    } finally {
      await browser.close();
    }
  },
};
