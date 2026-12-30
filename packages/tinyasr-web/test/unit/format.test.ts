import { expect, it } from "vitest";
import { cues, group, steps, wordsToSrt, wordsToText, wordsToVtt, type Word } from "../../src/format.js";

const say = (text: string, from = 0, step = 0.4): Word[] =>
  text.split(" ").map((t, i) => ({ text: t, start: from + i * step, end: from + i * step + 0.2 }));

it("joins words with spaces, except where the model says not to", () => {
  expect(wordsToText(say("hello there"))).toBe("hello there");
  const joined = [...say("你"), { text: "好", start: 1, end: 1.2, join: true }];
  expect(wordsToText(joined)).toBe("你好");
  const paragraphs = [...say("One."), { text: "\n\n", start: 1, end: 1, join: true }, ...say("Two.", 1)];
  expect(wordsToText(paragraphs)).toBe("One.\n\nTwo.");
  expect(wordsToText([])).toBe("");
});

it("starts a new subtitle at sentence ends and pauses", () => {
  const srt = wordsToSrt([...say("First one. Second"), ...say("later", 5)]);
  expect(srt).toBe(
    [
      "1\n00:00:00,000 --> 00:00:00,800\nFirst one.\n",
      "2\n00:00:00,800 --> 00:00:01,800\nSecond\n",
      "3\n00:00:05,000 --> 00:00:06,000\nlater\n",
    ].join("\n"),
  );
});

it("keeps subtitles short and never overlapping", () => {
  const words = say(Array.from({ length: 200 }, (_, i) => `word${i}`).join(" "), 3599);
  const blocks = wordsToSrt(words).trim().split("\n\n");
  let last = "";
  for (const block of blocks) {
    const [, times, ...lines] = block.split("\n");
    const [start, end] = times!.split(" --> ") as [string, string];
    expect(start >= last).toBe(true);
    expect(end > start).toBe(true);
    last = end;
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.join(" ").length).toBeLessThanOrEqual(84);
  }
  expect(blocks.map((b) => b.split("\n").slice(2).join(" ")).join(" ")).toBe(wordsToText(words));
  expect(last > "01:00:00").toBe(true);
});

it("escapes markup in WebVTT", () => {
  expect(wordsToVtt(say("a<b> & c"))).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:01.400\na&lt;b&gt; &amp; c\n");
});

it("adds words to a caption when they are spoken, without moving the others", () => {
  const words = say("one two three four five six seven eight nine ten eleven", 10);
  const groups = group(words);
  const list = cues(groups).flatMap((cue, i) => steps(groups[i]!, cue));
  expect(list[0]).toMatchObject({ start: 10, text: "one" });
  expect(list[2]!.start).toBe(words[2]!.start);
  list.slice(1).forEach((c, i) => {
    expect(c.start).toBe(list[i]!.end);
    expect(c.text.startsWith(list[i]!.text)).toBe(true);
  });
  expect(list.at(-1)!.text.replace("\n", " ")).toBe(wordsToText(words));
  const joined = [...say("你", 1), { text: "好", start: 1.4, end: 1.6, join: true }, { text: "吗", start: 1.42, end: 1.7, join: true }];
  expect(steps(joined, { start: 1, end: 3, text: "" })).toEqual([
    { start: 1, end: 1.4, text: "你" },
    { start: 1.4, end: 3, text: "你好吗" },
  ]);
});
