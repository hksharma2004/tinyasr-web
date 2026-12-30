import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { wordErrorRate } from "../wer.mjs";
import { captions } from "./captions.mjs";
import { live, prepare } from "./live.mjs";
import { startModels, startPage } from "./server.mjs";
import { speech } from "./speech.mjs";

const args = process.argv.slice(2);
const pick = (all) => (args.some((a) => all.includes(a)) ? all.filter((a) => args.includes(a)) : all);
const browsers = pick(["chromium", "firefox", "webkit"]);
const suites = pick(["behaviour", "live", "speech", "captions", "accuracy"]);

const baseline = Object.fromEntries(
  ["hi", "en"].map((lang) => [
    lang,
    JSON.parse(readFileSync(new URL(`../baseline/${lang}.json`, import.meta.url), "utf8")),
  ]),
);
if (!existsSync(new URL("../../.cache/clips/en.json", import.meta.url))) {
  throw new Error("Run `npm run fixtures` first.");
}
const scratch = mkdtempSync(join(tmpdir(), "tinyasr-web-"));

function launchOptions(name) {
  if (name !== "firefox" || process.platform !== "darwin") return {};
  const home = fileURLToPath(new URL("../../.cache/firefox-home", import.meta.url));
  mkdirSync(join(home, "Library/Application Support"), { recursive: true });
  mkdirSync(join(home, "Library/Caches"), { recursive: true });
  return { env: { ...process.env, CFFIXED_USER_HOME: home } };
}

const clip = (lang, i = 0) => ({
  url: `/.cache/clips/${lang}/${baseline[lang].clips[i].file}`,
  transcript: baseline[lang].clips[i].transcript,
});

const spoken = (lang, count) =>
  baseline[lang].clips
    .slice(0, count)
    .map((c) => c.transcript)
    .join(" ");

async function openPage(context, origin, models, config = {}) {
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(
    async ([modelBase, config]) => {
      window.asr = await import("/dist/index.js");
      window.asr.configure({ modelBase, ...config });
      window.attempt = (promise) =>
        promise.then(
          (value) => ({ value }),
          (err) => ({ error: err.name, code: err.code, message: err.message }),
        );
    },
    [`${models.origin}/`, config],
  );
  return page;
}

const behaviour = {
  async "uses several threads on an isolated page"({ open }) {
    const page = await open({ isolated: true });
    const { url, transcript } = clip("en");
    const r = await page.evaluate(async (url) => {
      const progress = [];
      const pieces = [];
      const result = await asr.transcribe(url, {
        lang: "en-IN",
        onProgress: (p) => progress.push(p),
        onWords: (w) => pieces.push(...w),
      });
      return { result, progress, pieces };
    }, url);
    assert.equal(r.result.text, transcript);
    assert.equal(r.result.threads, 4);
    assert.equal(r.result.lang, "en");
    assert.deepEqual(r.pieces, r.result.words);
    assert.match(r.result.srt, /^1\n00:00:0\d,\d{3} --> /);
    for (const phase of ["download", "transcribe"]) {
      const steps = r.progress.filter((p) => p.phase === phase).map((p) => p.progress);
      assert.deepEqual(steps, steps.toSorted((a, b) => a - b), `${phase} went backwards`);
      assert.equal(steps.at(-1), 1);
    }
  },

  async "falls back to one thread and says why"({ open }) {
    const page = await open({ isolated: false });
    const messages = [];
    page.on("console", (m) => messages.push(m.text()));
    const { url, transcript } = clip("en");
    const r = await page.evaluate((url) => asr.transcribe(url, { lang: "en" }), url);
    assert.equal(r.text, transcript);
    assert.equal(r.threads, 1);
    assert(messages.some((m) => m.includes("Cross-Origin-Opener-Policy")));
  },

  async "downloads a model once"({ open, models }) {
    const first = await open();
    assert.equal(await first.evaluate(() => asr.isDownloaded("en")), false);
    await first.evaluate(() => Promise.all([asr.preload("en"), asr.preload("en")]));
    const packs = models.requests.filter((r) => r.file === "en-ru-uk.tzf.gz").map((r) => r.from);
    assert.deepEqual(packs, [0]);
    const before = models.requests.length;
    const second = await open();
    assert.equal(await second.evaluate(() => asr.isDownloaded("en-GB")), true);
    await second.evaluate((url) => asr.transcribe(url, { lang: "en" }), clip("en").url);
    assert.equal(models.requests.length, before);
    await second.evaluate(() => asr.clearCache());
    assert.equal(await second.evaluate(() => asr.isDownloaded("en")), false);
  },

  async "resumes a download that was cut off"({ open, models }) {
    models.faults.cutAt = 10_000_000;
    const page = await open();
    await page.evaluate(() => asr.preload("en"));
    const from = models.requests.filter((r) => r.file === "en-ru-uk.tzf.gz").map((r) => r.from);
    assert.equal(from.length, 2);
    assert(from[1] > 1_000_000, `restarted from byte ${from[1]}`);
  },

  async "continues a download after the page is closed"({ openSaved, models }) {
    models.faults.cutAt = 10_000_000;
    const first = await openSaved();
    await first.evaluate(
      () =>
        new Promise((resolve) => {
          asr.preload("en", { onProgress: (p) => p.progress > 0.28 && setTimeout(resolve, 100) }).catch(() => {});
        }),
    );
    await first.close();
    const second = await openSaved();
    await second.evaluate(() => asr.preload("en"));
    assert.equal(models.requests.findLast((r) => r.file === "en-ru-uk.tzf.gz").from, 8 * 1024 * 1024);
  },

  async "says when a download needs a connection"({ open, models }) {
    const page = await open();
    await page.context().setOffline(true);
    const r = await page.evaluate(async () => {
      const started = performance.now();
      const result = await attempt(asr.preload("en"));
      return { ...result, waited: performance.now() - started };
    });
    assert.equal(r.code, "offline");
    assert(r.waited < 2000, `waited ${r.waited} ms`);
    await page.context().setOffline(false);
    await page.evaluate(() => asr.preload("en"));

    models.faults.cutAt = 10_000_000;
    const cut = page.evaluate(() => attempt(asr.preload("hi", { onProgress: (p) => (window.at = p.progress) })));
    await page.waitForFunction(() => window.at > 0.28);
    await page.context().setOffline(true);
    assert.equal((await cut).code, "offline");
    await page.context().setOffline(false);
    await page.evaluate(() => asr.preload("hi"));
    assert(models.requests.findLast((r) => r.file === "hi-mr-ur.tzf.gz").from > 1_000_000);
  },

  async "starts again without a connection"({ open }) {
    const page = await open({ isolated: true });
    const { url, transcript } = clip("en");
    await page.evaluate(async (url) => {
      window.sound = await (await fetch(url)).blob();
      await asr.preload("en");
      asr.dispose();
    }, url);
    await page.context().setOffline(true);
    const r = await page.evaluate(async () => ({
      saved: await asr.isDownloaded("en"),
      other: await asr.isDownloaded("hi"),
      result: await attempt(asr.transcribe(sound, { lang: "en" })),
    }));
    assert.equal(r.saved, true);
    assert.equal(r.other, false);
    assert.equal(r.result.value?.text, transcript, r.result.message);
    assert.equal(r.result.value.threads, 4);
  },

  async "rejects damaged and wrongly served models"({ open, models }) {
    const page = await open();
    models.faults.corrupt = true;
    const damaged = await page.evaluate(() => attempt(asr.preload("en")));
    assert.equal(damaged.code, "checksum-mismatch");
    models.faults.corrupt = false;
    models.faults.encoding = true;
    const encoded = await page.evaluate(() => attempt(asr.preload("en")));
    assert.equal(encoded.code, "download-failed");
    assert.match(encoded.message, /Content-Encoding/);
    models.faults.encoding = false;
    await page.evaluate(() => asr.preload("en"));
  },

  async "can be cancelled while downloading and while transcribing"({ open, models }) {
    const page = await open();
    models.faults.hold = true;
    const downloading = await page.evaluate((url) => {
      const c = new AbortController();
      return attempt(
        asr.transcribe(url, { lang: "en", signal: c.signal, onProgress: (p) => p.phase === "download" && c.abort() }),
      );
    }, clip("en").url);
    assert.equal(downloading.error, "AbortError");
    models.faults.hold = false;

    const { url, transcript } = clip("en");
    const r = await page.evaluate(async (url) => {
      const c = new AbortController();
      const minutes = new Float32Array(16000 * 120);
      const wav = new Float32Array((await (await fetch(url)).arrayBuffer()).slice(-16000 * 4 * 5));
      for (let at = 0; at + wav.length <= minutes.length; at += wav.length) minutes.set(wav, at);
      let words = 0;
      const long = attempt(
        asr.transcribe(minutes, {
          lang: "en",
          signal: c.signal,
          onWords() {
            words++;
            c.abort();
          },
        }),
      );
      const next = asr.transcribe(url, { lang: "en" });
      return { long: await long, next: (await next).text, words };
    }, url);
    assert.equal(r.long.error, "AbortError");
    assert.equal(r.words, 1);
    assert.equal(r.next, transcript);
  },

  async "reports unusable input"({ open }) {
    const page = await open();
    const r = await page.evaluate(async () => ({
      noise: await attempt(asr.transcribe(new Blob([new Uint8Array(5000)]), { lang: "en" })),
      missing: await attempt(asr.transcribe("/nothing.wav", { lang: "en" })),
      language: await attempt(asr.transcribe(new Float32Array(16000), { lang: "tlh" })),
      silence: await attempt(asr.transcribe(new Float32Array(16000 * 3), { lang: "en" })),
      empty: await attempt(asr.transcribe(new Float32Array(0), { lang: "en" })),
    }));
    assert.equal(r.noise.code, "decode-failed");
    assert.equal(r.missing.code, "download-failed");
    assert.equal(r.language.code, "unsupported-language");
    assert.equal(r.silence.value.text, "");
    assert.equal(r.empty.value.text, "");
  },

  async "switches languages and accepts every kind of source"({ open }) {
    const page = await open({ isolated: true });
    const en = clip("en");
    const hi = clip("hi");
    const r = await page.evaluate(
      async ([en, hi]) => {
        const bytes = await (await fetch(en)).arrayBuffer();
        const stereo = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes.slice(0));
        const [a, b, c, d] = await Promise.all([
          asr.transcribe(new Blob([bytes]), { lang: "en" }),
          asr.transcribe(hi, { lang: "hi" }),
          asr.transcribe(bytes, { lang: "en" }),
          asr.transcribe(stereo, { lang: "en" }),
        ]);
        return { texts: [a.text, b.text, c.text], resampled: d.text, intact: bytes.byteLength > 0 };
      },
      [en.url, hi.url],
    );
    assert.deepEqual(r.texts, [en.transcript, hi.transcript, en.transcript]);
    assert(wordErrorRate([en.transcript], [r.resampled]) < 10, r.resampled);
    assert(r.intact);
  },

  async "recovers after dispose"({ open }) {
    const page = await open();
    const { url, transcript } = clip("en");
    const r = await page.evaluate(async (url) => {
      await asr.preload("en");
      const running = attempt(asr.transcribe(new Float32Array(16000 * 60).fill(0.01), { lang: "en" }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      asr.dispose();
      const starting = attempt(asr.transcribe(url, { lang: "en" }));
      asr.dispose();
      return {
        running: await running,
        starting: await starting,
        after: (await asr.transcribe(url, { lang: "en" })).text,
      };
    }, url);
    assert.equal(r.running.code, "engine-failed");
    assert.equal(r.starting.code, "engine-failed");
    assert.equal(r.after, transcript);
  },

  async "splits long text into paragraphs"({ open }) {
    const page = await open({ isolated: true });
    const urls = [0, 1, 2, 3, 4, 5].map((i) => clip("en", i).url);
    const r = await page.evaluate(async (urls) => {
      const parts = await Promise.all(
        urls.map(async (u) => {
          const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await (await fetch(u)).arrayBuffer());
          return audio.getChannelData(0);
        }),
      );
      const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        pcm.set(p, at);
        at += p.length;
      }
      const split = await asr.transcribe(pcm, { lang: "en", paragraphs: true });
      const plain = await asr.transcribe(pcm, { lang: "en" });
      return { split: split.text, plain: plain.text };
    }, urls);
    assert.match(r.split, /\S\n+\S/);
    assert.doesNotMatch(r.plain, /\n/);
    assert.equal(r.split.replace(/\s+/g, " "), r.plain);
  },
};

async function checkBehaviour(name, browser, sites, tests, atOnce = 1) {
  let failed = 0;
  const queue = Object.entries(tests);
  const work = async () => {
    for (let next; (next = queue.shift()); ) await runTest(...next);
  };
  const runTest = async (title, test) => {
    const context = await browser.newContext();
    const models = await startModels();
    let saved;
    const openSaved = async () => {
      saved ??= await playwright[name].launchPersistentContext(join(scratch, name), launchOptions(name));
      return openPage(saved, sites.plain.origin, models);
    };
    const open = async ({ isolated = false, ...config } = {}) => {
      const page = await openPage(context, isolated ? sites.isolated.origin : sites.plain.origin, models, config);
      if (tests !== behaviour) await prepare(page);
      return page;
    };
    const started = performance.now();
    let timer;
    const limit = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), 120_000)));
    try {
      const kit = { name, open, openSaved, openPage, models, clip, spoken, origin: sites.isolated.origin };
      const result = await Promise.race([test(kit), limit]);
      console.log(`${result ?? "ok"}    ${name}: ${title} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${name}: ${title}\n${err.stack}`);
    }
    clearTimeout(timer);
    await saved?.close();
    await context.close();
    models.server.closeAllConnections();
    models.server.close();
  };
  await Promise.all(Array.from({ length: atOnce }, work));
  return failed;
}

async function checkAccuracy(name, browser, sites) {
  const context = await browser.newContext();
  const models = await startModels();
  const page = await openPage(context, sites.isolated.origin, models, { threads: 2 });
  let failed = 0;
  for (const [lang, { wer: expected, clips }] of Object.entries(baseline)) {
    const r = await page.evaluate(
      async ([lang, urls]) => {
        const texts = [];
        let duration = 0;
        let elapsed = 0;
        for (const url of urls) {
          const t = await asr.transcribe(url, { lang });
          texts.push(t.text);
          duration += t.duration;
          elapsed += t.elapsed;
        }
        return { texts, speed: duration / elapsed };
      },
      [lang, clips.map((_, i) => clip(lang, i).url)],
    );
    const wer = wordErrorRate(
      clips.map((c) => c.reference),
      r.texts,
    );
    const same = r.texts.filter((text, i) => text === clips[i].transcript).length;
    const ok = Math.abs(wer - expected) <= 1;
    if (!ok) failed++;
    console.log(
      `${ok ? "ok   " : "FAIL "} ${name}: ${lang} word error rate ${wer.toFixed(2)}% (Node ${expected}%), ` +
        `${same}/${clips.length} transcripts identical, ${r.speed.toFixed(0)}x real time`,
    );
  }
  await context.close();
  models.server.closeAllConnections();
  models.server.close();
  return failed;
}

const sites = { isolated: await startPage({ isolated: true }), plain: await startPage({ isolated: false }) };
const failures = await Promise.all(
  browsers.map(async (name) => {
    const browser = await playwright[name].launch(launchOptions(name));
    let failed = 0;
    if (suites.includes("behaviour")) failed += await checkBehaviour(name, browser, sites, behaviour);
    if (suites.includes("live")) failed += await checkBehaviour(name, browser, sites, live, 2);
    if (suites.includes("speech")) failed += await checkBehaviour(name, browser, sites, speech, 2);
    if (suites.includes("captions")) failed += await checkBehaviour(name, browser, sites, captions, 2);
    if (suites.includes("accuracy")) failed += await checkAccuracy(name, browser, sites);
    await browser.close();
    return failed;
  }),
);
rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
const total = failures.reduce((a, b) => a + b, 0);
console.log(total ? `${total} failed` : "all passed");
process.exit(total ? 1 : 0);
