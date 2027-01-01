import assert from "node:assert/strict";
import { wordErrorRate } from "../wer.mjs";

const EVENTS = "start audiostart soundstart speechstart speechend soundend audioend result error end".split(" ");

export async function follow(page) {
  await page.evaluate((events) => {
    window.follow = (recognition) => {
      const log = { events: [], finals: [], shown: [], errors: [], unannounced: 0, badIndex: 0 };
      let interim = false;
      for (const type of events) recognition.addEventListener(type, () => type !== "result" && log.events.push(type));
      recognition.addEventListener("error", (e) => log.errors.push(e.error));
      recognition.addEventListener("result", ({ resultIndex, results }) => {
        const changed = results.item(resultIndex);
        if (!changed) return log.badIndex++;
        if (!changed.isFinal) {
          interim = true;
          log.shown.push(changed[0].transcript);
          return;
        }
        if (!interim) log.unannounced++;
        interim = false;
        if (resultIndex !== log.finals.length || results.length !== resultIndex + 1) log.badIndex++;
        log.finals.push(changed.item(0).transcript);
      });
      log.ended = () => new Promise((resolve) => recognition.addEventListener("end", resolve, { once: true }));
      return log;
    };
    window.recognition = (options) => Object.assign(new asr.SpeechRecognition(), { interimResults: true }, options);
  }, EVENTS);
}

export const speech = {
  async "SpeechRecognition gives results that join into the transcript"({ open, clip }) {
    const page = await open({ isolated: true });
    await follow(page);
    const clips = [clip("en", 0), clip("en", 1)];
    const r = await page.evaluate(
      async (urls) => {
        await asr.SpeechRecognition.install({ langs: ["en-US"] });
        const mic = recognition({ lang: "en-US", continuous: true });
        const log = follow(mic);
        const { stream, play } = await speaker();
        const started = new Promise((resolve) => (mic.onstart = resolve));
        mic.start(stream.getAudioTracks()[0]);
        const twice = await attempt((async () => mic.start())());
        await started;
        for (const url of urls) {
          await play(url);
          await wait(1);
        }
        const ended = log.ended();
        mic.stop();
        await ended;
        return { ...log, twice, live: stream.getAudioTracks()[0].readyState };
      },
      clips.map((c) => c.url),
    );
    const wer = wordErrorRate([clips.map((c) => c.transcript).join(" ")], [r.finals.join("")]);
    assert(wer < 15, `${wer.toFixed(0)}% wrong: ${r.finals.join("")}`);
    assert(r.finals.length > 1);
    assert.doesNotMatch(r.finals[0], /^\s/);
    assert(r.finals.slice(1).every((text) => /^ \S/.test(text)));
    assert.equal(r.unannounced, 0, "a final result came without an interim one before it");
    assert.equal(r.badIndex, 0);
    assert.equal(r.twice.error, "InvalidStateError");
    assert.deepEqual(r.events, EVENTS.filter((e) => e !== "result" && e !== "error"));
    assert.equal(r.live, "live");
  },

  async "SpeechRecognition can start on Spark"({ open, clip, models }) {
    models.faults.delay = 60_000;
    const page = await open({ isolated: true });
    await follow(page);
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      const mic = recognition({ lang: "en-US", continuous: true, instant: true });
      const log = follow(mic);
      const { stream, play } = await speaker();
      const started = new Promise((resolve) => (mic.onstart = resolve));
      mic.start(stream.getAudioTracks()[0]);
      await started;
      await play(url);
      await wait(1);
      const ended = log.ended();
      mic.stop();
      await ended;
      return log;
    }, url);
    const wer = wordErrorRate([transcript], [r.finals.join("")]);
    assert(wer < 25, `${wer.toFixed(0)}% wrong: ${r.finals.join("")}`);
    assert.deepEqual(r.errors, []);
    return `ok (${wer.toFixed(0)}% wrong on Spark)`;
  },

  async "SpeechRecognition ends after one phrase, and can start again"({ open, clip }) {
    const page = await open({ isolated: true });
    await follow(page);
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      await asr.preload("en");
      const mic = recognition({ lang: "en", punctuation: false });
      const log = follow(mic);
      const { stream, play } = await speaker();
      const track = stream.getAudioTracks()[0];
      let ended = log.ended();
      mic.start(track);
      await play(url);
      await ended;
      const first = [...log.finals];
      log.finals.length = 0;

      const quiet = new Promise((resolve) => {
        mic.onend = () => {
          mic.onend = resolve;
          mic.start(track);
        };
      });
      mic.start(track);
      mic.abort();
      await quiet;
      return { first, later: log.finals, errors: log.errors };
    }, url);
    assert.equal(r.first.length, 1);
    assert.doesNotMatch(r.first[0], /[.,!?]( |$)/);
    assert(wordErrorRate([transcript], [r.first[0]]) < 20, r.first[0]);
    assert.deepEqual(r.later, []);
    assert.deepEqual(r.errors, ["aborted", "no-speech"]);
  },

  async "SpeechRecognition reports problems with the standard codes"({ open }) {
    const page = await open();
    await follow(page);
    const r = await page.evaluate(async () => {
      const { SpeechRecognition } = asr;
      const before = await SpeechRecognition.available({ langs: ["en"] });
      const unknown = await SpeechRecognition.available({ langs: ["en", "tlh"] });
      const attemptWith = async (options, act = () => {}) => {
        const mic = recognition(options);
        const log = follow(mic);
        const ended = log.ended();
        mic.start();
        act(mic);
        await ended;
        return [...log.errors, ...log.events];
      };
      const language = await attemptWith({ lang: "tlh" });
      const stopped = await attemptWith({ lang: "en" }, (mic) => mic.stop());
      const installed = await SpeechRecognition.install({ langs: ["en"] });
      const after = await SpeechRecognition.available({ langs: ["en"] });
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("no", "NotAllowedError");
      };
      const denied = await attemptWith({ lang: "en" });
      document.documentElement.lang = "tlh";
      const pageLanguage = await attemptWith({});
      return { before, unknown, language, stopped, installed, after, denied, pageLanguage };
    });
    assert.deepEqual([r.before, r.unknown, r.installed, r.after], ["downloadable", "unavailable", true, "available"]);
    assert.deepEqual(r.language, ["language-not-supported", "error", "end"]);
    assert.deepEqual(r.pageLanguage, ["language-not-supported", "error", "end"]);
    assert.deepEqual(r.stopped, ["end"]);
    assert.deepEqual(r.denied, ["not-allowed", "error", "end"]);
  },
};
