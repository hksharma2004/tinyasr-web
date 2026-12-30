import assert from "node:assert/strict";
import { wordErrorRate } from "../wer.mjs";

async function player(page) {
  await page.evaluate(() => {
    window.until = async (check, seconds = 40) => {
      const end = performance.now() + seconds * 1000;
      for (;;) {
        const value = check();
        if (value) return value;
        if (performance.now() > end) throw new Error(`waited too long for ${check}`);
        await wait(0.05);
      }
    };
    window.player = async (src, set = {}) => {
      const video = Object.assign(document.createElement("video"), { controls: true, muted: true }, set);
      if (src) video.src = src;
      document.body.append(video);
      if (src) await until(() => video.readyState >= 2);
      return video;
    };
    window.said = (captions) => asr.wordsToText(captions.words);
    window.cuesOf = (track) => [...(track.cues ?? [])].map((c) => ({ start: c.startTime, end: c.endTime, text: c.text }));
    window.record = (video, track) => {
      const seen = [];
      const look = () => {
        const text = [...(track.activeCues ?? [])].map((c) => c.text).join("|");
        if (text !== seen.at(-1)?.text) seen.push({ at: video.currentTime, text });
      };
      const timer = setInterval(look, 50);
      return { seen, stop: () => clearInterval(timer) };
    };
  });
}

const packs = (models) => models.requests.filter((r) => r.file.endsWith(".tzf.gz")).length;

export const captions = {
  async "captions a muted file once the viewer turns them on"({ open, models, spoken }) {
    const page = await open({ isolated: true });
    await player(page);
    await page.evaluate(async () => {
      window.video = await player("/talk.wav?clips=5");
      window.done = [];
      window.captions = asr.caption(video, { lang: "en", onWords: (w) => done.push(...w) });
      await wait(0.5);
    });
    assert.equal(models.requests.length, 0, "downloaded before captions were turned on");
    const r = await page.evaluate(async () => {
      const { track } = captions;
      const before = { mode: track.mode, label: track.label, kind: track.kind, language: track.language };
      const notices = [];
      track.mode = "showing";
      const watcher = setInterval(() => notices.push(...cuesOf(track).map((c) => c.text)), 20);
      await until(() => captions.words.length && done.length === captions.words.length && captions.words.at(-1).end > video.duration - 3);
      clearInterval(watcher);
      const whole = await asr.transcribe("/talk.wav?clips=5", { lang: "en" });
      return {
        before,
        notices,
        at: video.currentTime,
        duration: video.duration,
        text: said(captions),
        words: captions.words,
        whole: whole.words,
        cues: cuesOf(track),
        vtt: captions.vtt,
        srt: captions.srt,
        phrases: await (async () => {
          captions.remove();
          const plain = asr.caption(video, { lang: "en", label: "Phrases", show: true, wordByWord: false });
          await until(() => plain.words.at(-1)?.end > video.duration - 3);
          return cuesOf(plain.track);
        })(),
      };
    });
    assert.deepEqual(r.before, { mode: "disabled", label: "English (auto)", kind: "captions", language: "en" });
    assert.equal(r.at, 0, "the video should not have moved");
    assert(wordErrorRate([spoken("en", 5)], [r.text]) < 8, r.text);
    assert(r.cues.length > 5);
    r.cues.slice(1).forEach((c, i) => assert(c.start >= r.cues[i].end - 0.001, `${JSON.stringify(r.cues[i])} overlaps`));
    assert(!r.cues.some((c) => c.text.startsWith("Getting")), "the notice stayed");
    const starts = r.whole.map((w) => w.start);
    const off = r.words.filter((w) => Math.min(...starts.map((s) => Math.abs(s - w.start))) > 0.3).length;
    assert(off <= r.words.length * 0.05, `${off} of ${r.words.length} words are at the wrong time`);
    const late = r.words.filter((w) => !r.cues.some((c) => c.start <= w.start + 0.09 && c.end > w.start && c.text.includes(w.text)));
    assert.deepEqual(late.map((w) => w.text), [], "words that were not on screen when spoken");
    assert(r.phrases.length < r.cues.length / 3, `${r.phrases.length} phrases, ${r.cues.length} steps`);
    assert.match(r.vtt, /^WEBVTT\n\n00:00/);
    assert.match(r.srt, /^1\n00:00/);
  },

  async "starts where the viewer is, and only works a little ahead"({ open }) {
    const page = await open({ isolated: true });
    await player(page);
    const r = await page.evaluate(async () => {
      await asr.preload("en");
      const video = await player("/talk.wav?clips=20");
      video.currentTime = 100;
      await until(() => !video.seeking);
      const first = [];
      const captions = asr.caption(video, { lang: "en", show: true, ahead: 30, onWords: (w) => first.push(w[0].start) });
      await until(() => first.length >= 2);
      await wait(1.5);
      const started = first.slice();
      video.currentTime = 5;
      await until(() => first.some((s) => s < 5));
      await wait(1.5);
      const range = captions.words.map((w) => w.start);
      captions.track.mode = "disabled";
      const count = captions.words.length;
      video.currentTime = 60;
      await wait(1.5);
      const off = captions.words.length;
      captions.track.mode = "showing";
      await until(() => captions.words.some((w) => w.start > 60 && w.start < 75));
      return { duration: video.duration, started, range, count, off };
    });
    assert(r.duration > 140, `the test sound is only ${r.duration} s`);
    assert(r.started[0] > 74 && r.started[0] < 101, `started at ${r.started[0]}`);
    assert(r.started.every((s) => s < 156), `went too far: ${r.started}`);
    assert(!r.range.some((s) => s > 62 && s < 74), "worked on parts nobody is near");
    assert.equal(r.off, r.count, "kept working while turned off");
  },

  async "captions sound it can only hear while it plays"({ open, name, spoken }) {
    const page = await open({ isolated: true });
    await player(page);
    const r = await page.evaluate(
      async (muted) => {
        await asr.preload("en");
        await click();
        const video = await player("/talk.wav?clips=3&playonly", { muted });
        const failures = [];
        const captions = asr.caption(video, { lang: "en", show: true, onError: (e) => failures.push(e.code + e.message) });
        const screen = record(video, captions.track);
        await wait(0.5);
        await video.play();
        await until(() => video.ended || failures.length);
        await wait(2);
        screen.stop();
        const first = { text: said(captions), words: captions.words, cues: cuesOf(captions.track) };
        const whole = await asr.transcribe("/talk.wav?clips=3", { lang: "en" });
        video.currentTime = 1;
        await video.play();
        await wait(4);
        video.pause();
        await wait(1);
        return { ...first, failures, seen: screen.seen, whole: whole.words, again: cuesOf(captions.track), text2: said(captions) };
      },
      name !== "webkit",
    );
    assert.deepEqual(r.failures, []);
    assert(wordErrorRate([spoken("en", 3)], [r.text]) < 15, r.text);
    const starts = r.whole.map((w) => w.start);
    const gaps = r.words.map((w) => Math.min(...starts.map((s) => Math.abs(s - w.start)))).sort((a, b) => a - b);
    const typical = gaps[Math.floor(gaps.length / 2)];
    assert(typical < 0.2, `words are typically ${typical.toFixed(2)} s off`);
    r.cues.slice(1).forEach((c, i) => assert(c.start >= r.cues[i].end - 0.001, `${JSON.stringify(r.cues[i])} overlaps`));
    assert(r.seen.some((s) => s.text && s.at < r.whole[0].start + 3), `first caption came at ${r.seen.find((s) => s.text)?.at}`);
    assert.equal(r.text2, r.text, "watching again changed the captions");
    assert.deepEqual(r.again, r.cues);
  },

  async "keeps its place after jumping around in a stream"({ open, name }) {
    const page = await open({ isolated: true });
    await player(page);
    const r = await page.evaluate(
      async (muted) => {
        await asr.preload("en");
        await click();
        const video = await player("/talk.wav?clips=8&playonly", { muted });
        const captions = asr.caption(video, { lang: "en", show: true });
        const whole = await asr.transcribe("/talk.wav?clips=8", { lang: "en" });
        video.currentTime = 30;
        await until(() => !video.seeking);
        await video.play();
        await wait(8);
        video.currentTime = 10;
        await wait(8);
        video.pause();
        const paused = performance.now();
        await until(() => captions.words.some((w) => w.start > 9 && w.start < 18), 15).catch(() => {});
        return { words: captions.words, whole: whole.words, late: performance.now() - paused };
      },
      name !== "webkit",
    );
    const near = name === "webkit" ? 1 : 0.5;
    const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    for (const [from, to] of [[11, 16], [31, 36]]) {
      const expected = r.whole.filter((w) => w.start > from && w.start < to);
      const found = expected.filter((e) => r.words.some((w) => plain(w.text) === plain(e.text) && Math.abs(w.start - e.start) < near));
      assert(found.length >= expected.length * 0.7, `${from}-${to} s: ${found.length} of ${expected.length} words in place`);
    }
    assert(!r.words.some((w) => w.start > 20 && w.start < 29.5), "words where nothing played");
    assert(r.late < 8000, `the last words came ${(r.late / 1000).toFixed(1)} s after the pause`);
  },

  async "captions a call"({ open, clip }) {
    const page = await open({ isolated: true });
    await player(page);
    const { url, transcript } = clip("en", 0);
    const r = await page.evaluate(async (url) => {
      await asr.preload("en");
      const { stream, play } = await speaker();
      const video = await player(null);
      video.srcObject = stream;
      const captions = asr.caption(video, { lang: "en", show: true });
      const screen = record(video, captions.track);
      await video.play();
      await wait(0.7);
      await play(url);
      await wait(2);
      video.pause();
      await wait(0.7);
      screen.stop();
      return { text: said(captions), seen: screen.seen, live: stream.getAudioTracks()[0].readyState };
    }, url);
    assert(wordErrorRate([transcript], [r.text]) < 20, r.text);
    assert(r.seen.filter((s) => s.text).length > 3, "the caption did not grow while they spoke");
    assert.equal(r.live, "live", "the caller's track was stopped");
  },

  async "follows a new source, and can be removed and added again"({ open, clip }) {
    const page = await open({ isolated: true });
    await player(page);
    const r = await page.evaluate(async () => {
      const video = await player("/talk.wav?clips=1");
      const captions = asr.caption(video, { lang: "en", show: true });
      await until(() => captions.words.at(-1)?.end > video.duration - 3);
      video.src = "/talk.wav?clips=1&lang=hi";
      await until(() => !captions.words.length);
      const emptied = cuesOf(captions.track).length;
      captions.remove();
      const hindi = asr.caption(video, { lang: "hi", label: "हिन्दी", show: true });
      await until(() => hindi.words.at(-1)?.end > video.duration - 3);
      const text = said(hindi);
      hindi.remove();
      hindi.track.mode = "showing";
      await wait(0.5);
      const afterRemove = cuesOf(hindi.track).length;
      const again = asr.caption(video, { lang: "hi", label: "हिन्दी", show: true });
      await until(() => again.words.at(-1)?.end > video.duration - 3);
      return { emptied, text, afterRemove, again: said(again), tracks: [...video.textTracks].map((t) => t.label) };
    });
    assert.equal(r.emptied, 0);
    assert.equal(r.text, clip("hi", 0).transcript);
    assert.equal(r.afterRemove, 0);
    assert.equal(r.again, r.text);
    assert.deepEqual(r.tracks, ["English (auto)", "हिन्दी"]);
  },

  async "does not touch a stream's sound where it cannot hear it"({ open, name }) {
    if (name !== "webkit") return "skip";
    const page = await open({ isolated: true });
    await player(page);
    const r = await page.evaluate(async () => {
      await asr.preload("en");
      await click();
      let taken = 0;
      const original = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function (media) {
        taken++;
        return original.call(this, media);
      };
      const video = await player(null);
      const source = new MediaSource();
      video.src = URL.createObjectURL(source);
      await new Promise((resolve) => (source.onsourceopen = resolve));
      Object.defineProperty(video, "readyState", { value: 4 });
      Object.defineProperty(video, "paused", { value: false });
      const code = await new Promise((resolve) => {
        asr.caption(video, { lang: "en", show: true, onError: (e) => resolve(e.code) });
      });
      return { code, taken };
    });
    assert.deepEqual(r, { code: "audio-unavailable", taken: 0 });
  },

  async "says why when it cannot hear"({ open, origin }) {
    const page = await open();
    await player(page);
    const r = await page.evaluate(async (elsewhere) => {
      const language = await attempt((async () => asr.caption(document.createElement("video"), { lang: "tlh" }))());
      await asr.preload("en");
      const failed = (video) =>
        new Promise((resolve) => {
          const captions = asr.caption(video, { lang: "en", show: true, onError: (e) => resolve({ code: e.code, message: e.message, mode: captions.track.mode, cues: cuesOf(captions.track).length }) });
          video.play();
        });
      const blocked = await failed(await player(`${elsewhere}/talk.wav?clips=1`));
      const video = await player(null);
      const canvas = document.createElement("canvas");
      canvas.getContext("2d");
      video.srcObject = canvas.captureStream();
      const silent = await failed(video);
      return { language, blocked, silent };
    }, origin);
    assert.equal(r.language.code, "unsupported-language");
    assert.equal(r.blocked.code, "audio-unavailable");
    assert.match(r.blocked.message, /crossorigin/);
    assert.equal(r.blocked.mode, "disabled");
    assert.equal(r.blocked.cues, 0);
    assert.equal(r.silent.code, "audio-unavailable", r.silent.message);
  },
};
