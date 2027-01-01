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
    window.browserSpeech = (script) => {
      const calls = { started: 0, aborted: 0, options: null };
      class Browser extends EventTarget {
        lang = "";
        continuous = false;
        interimResults = false;
        maxAlternatives = 1;
        start() {
          calls.started++;
          calls.options = { lang: this.lang, continuous: this.continuous, interimResults: this.interimResults };
          setTimeout(() => script(this));
        }
        stop() {
          setTimeout(() => this.say("audioend", "end"));
        }
        abort() {
          calls.aborted++;
          setTimeout(() => {
            this.dispatchEvent(Object.assign(new Event("error"), { error: "aborted", message: "" }));
            this.say("end");
          });
        }
        say(...types) {
          for (const type of types) this.dispatchEvent(new Event(type));
        }
        hear(transcript, isFinal, index = 0, before = []) {
          const results = [...before, Object.assign([{ transcript, confidence: 0.9 }], { isFinal })];
          this.dispatchEvent(Object.assign(new Event("result"), { resultIndex: index, results }));
          return results;
        }
        fail(error) {
          this.dispatchEvent(Object.assign(new Event("error"), { error, message: "" }));
        }
      }
      window.SpeechRecognition = Browser;
      window.webkitSpeechRecognition = Browser;
      return calls;
    };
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

  async "SpeechRecognition uses the browser's own recognition when asked, and stays on the device by default"({ open }) {
    const page = await open();
    await follow(page);
    const r = await page.evaluate(async () => {
      const calls = browserSpeech((browser) => {
        browser.say("start", "audiostart", "speechstart");
        browser.hear("hello", false);
        browser.hear("Hello there.", true);
      });
      const mic = recognition({ lang: "en-US", continuous: true, processLocally: false });
      const log = follow(mic);
      let fellBack = 0;
      mic.onfallback = () => fellBack++;
      const before = mic.engine;
      const started = new Promise((resolve) => (mic.onstart = resolve));
      mic.start();
      await started;
      const during = mic.engine;
      await new Promise((resolve) => setTimeout(resolve, 50));
      const ended = log.ended();
      mic.stop();
      await ended;

      const quiet = browserSpeech((browser) => {
        browser.say("start", "audiostart");
        browser.fail("no-speech");
        browser.say("audioend", "end");
      });
      const other = recognition({ lang: "en-US", processLocally: false });
      const otherLog = follow(other);
      const otherEnded = otherLog.ended();
      other.start();
      await otherEnded;

      const ignored = browserSpeech(() => {});
      await asr.preload("en");
      const local = recognition({ lang: "en" });
      const localStarted = new Promise((resolve) => (local.onstart = resolve));
      local.start((await speaker()).stream.getAudioTracks()[0]);
      await localStarted;
      const localEngine = local.engine;
      const localEnded = new Promise((resolve) => (local.onend = resolve));
      local.stop();
      await localEnded;

      return {
        before,
        during,
        after: mic.engine,
        log,
        calls,
        fellBack,
        quiet: { ...otherLog, calls: quiet },
        localEngine,
        ignored: ignored.started,
      };
    });
    assert.equal(r.before, null);
    assert.equal(r.during, "browser");
    assert.equal(r.after, null);
    assert.deepEqual(r.calls.options, { lang: "en-US", continuous: true, interimResults: true });
    assert.deepEqual(r.log.finals, ["Hello there."]);
    assert.deepEqual(r.log.shown, ["hello"]);
    assert.deepEqual(r.log.events, ["start", "audiostart", "speechstart", "audioend", "end"]);
    assert.equal(r.fellBack, 0);
    assert.deepEqual(r.quiet.errors, ["no-speech"]);
    assert.equal(r.quiet.calls.aborted, 0);
    assert.equal(r.localEngine, "device");
    assert.equal(r.ignored, 0);
  },

  async "SpeechRecognition moves to the device when the browser's recognition fails"({ open, clip }) {
    const page = await open({ isolated: true });
    await follow(page);
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      await asr.preload("en");
      const calls = browserSpeech((browser) => {
        browser.say("start", "audiostart", "speechstart");
        browser.hear("the browser", false);
        browser.hear("The browser heard this.", true);
        setTimeout(() => browser.fail("network"), 20);
      });
      const mic = recognition({ lang: "en-US", continuous: true, processLocally: false });
      const log = follow(mic);
      const engines = [];
      mic.onfallback = () => engines.push(mic.engine);
      const { stream, play } = await speaker();
      const moved = new Promise((resolve) => mic.addEventListener("fallback", resolve, { once: true }));
      mic.start(stream.getAudioTracks()[0]);
      await moved;
      await new Promise((resolve) => setTimeout(resolve, 500));
      await play(url);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const ended = log.ended();
      mic.stop();
      await ended;

      const silent = browserSpeech((browser) => browser.say("end"));
      const quiet = recognition({ lang: "en", processLocally: false });
      const quietMoved = new Promise((resolve) => quiet.addEventListener("fallback", resolve, { once: true }));
      const quietStarted = new Promise((resolve) => (quiet.onstart = resolve));
      quiet.start(stream.getAudioTracks()[0]);
      await quietMoved;
      await quietStarted;
      const silentEngine = quiet.engine;
      const quietEnded = new Promise((resolve) => (quiet.onend = resolve));
      quiet.stop();
      await quietEnded;

      browserSpeech(() => {});
      const stuck = recognition({ lang: "en", processLocally: false });
      const stuckAt = performance.now();
      const stuckMoved = new Promise((resolve) => stuck.addEventListener("fallback", resolve, { once: true }));
      const stuckStarted = new Promise((resolve) => (stuck.onstart = resolve));
      stuck.start(stream.getAudioTracks()[0]);
      await stuckMoved;
      const stuckAfter = performance.now() - stuckAt;
      await stuckStarted;
      const stuckEnded = new Promise((resolve) => (stuck.onend = resolve));
      stuck.stop();
      await stuckEnded;

      const missing = [];
      delete window.SpeechRecognition;
      delete window.webkitSpeechRecognition;
      const bare = recognition({ lang: "en", processLocally: false });
      const bareStarted = new Promise((resolve) => (bare.onstart = resolve));
      bare.start(stream.getAudioTracks()[0]);
      await bareStarted;
      missing.push(bare.engine);
      const bareEnded = new Promise((resolve) => (bare.onend = resolve));
      bare.stop();
      await bareEnded;
      return { log, calls, engines, missing, silentEngine, silentStarts: silent.started, stuckAfter };
    }, url);
    assert.deepEqual(r.engines, ["device"]);
    assert.equal(r.calls.aborted, 1);
    assert.equal(r.log.finals[0], "The browser heard this.");
    assert(r.log.finals.length > 1, r.log.finals.join("|"));
    assert(r.log.finals.slice(1).every((text) => /^ \S/.test(text)));
    const later = r.log.finals.slice(1).join("").trim();
    assert(wordErrorRate([transcript], [later]) < 20, later);
    assert.deepEqual(r.log.errors, []);
    assert.equal(r.log.badIndex, 0);
    assert.equal(r.log.events.filter((e) => e === "start").length, 1);
    assert.equal(r.log.events.filter((e) => e === "end").length, 1);
    assert.equal(r.log.events.at(-1), "end");
    assert.deepEqual(r.missing, ["device"]);
    assert.equal(r.silentEngine, "device");
    assert.equal(r.silentStarts, 1);
    assert(r.stuckAfter > 3500 && r.stuckAfter < 9000, `moved after ${r.stuckAfter.toFixed(0)} ms`);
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
