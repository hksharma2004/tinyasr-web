import { describe, expect, it } from "vitest";
import { languages, resolveLanguage } from "../../src/languages.js";

const resolved = (tag: string) => {
  const { code, pack } = resolveLanguage(tag);
  return `${code} ${pack.file}`;
};

describe("resolveLanguage", () => {
  it.each([
    ["hi", "hi hi-mr-ur.tzf.gz"],
    ["hi-IN", "hi hi-mr-ur.tzf.gz"],
    ["HI-deva", "hi-Deva hi-mr-ur.tzf.gz"],
    ["en-US", "en en-ru-uk.tzf.gz"],
    ["bn-BD", "bn bn.tzf.gz"],
    ["zh", "zh-Hans zh.tzf.gz"],
    ["zh-TW", "zh-Hant zh.tzf.gz"],
    ["zh-Hant-HK", "zh-Hant zh.tzf.gz"],
    ["nb-NO", "no-Bokmål nl-sv-no-da-is-af.tzf.gz"],
    ["ar-eg", "ar-EG ar.tzf.gz"],
    ["sr-Latn-RS", "sr_latn bg-sr-hr-bs-sl-mk.tzf.gz"],
  ])("%s", (tag, expected) => expect(resolved(tag)).toBe(expected));

  it.each(["", "xx", "tlh-Latn"])("rejects %j", (tag) => {
    expect(() => resolveLanguage(tag)).toThrow(expect.objectContaining({ code: "unsupported-language" }));
  });
});

it("lists each language once, and every one resolves to itself", () => {
  const all = languages();
  expect(new Set(all).size).toBe(all.length);
  for (const code of all) expect(resolveLanguage(code).code).toBe(code);
});
