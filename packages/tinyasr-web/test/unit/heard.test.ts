import { describe, expect, it } from "vitest";
import { Heard } from "../../src/heard.js";

const w = (text: string, join = false) => ({ text, start: 0, end: 0, ...(join && { join: true }) });

describe("Heard", () => {
  it("adds final words and shows the draft after them", () => {
    const heard = new Heard();
    heard.setDraft([w("hello")]);
    expect(heard.text).toBe("hello");
    heard.addFinal([w("hello"), w("there")]);
    expect(heard.draft).toBe("");
    heard.setDraft([w("how"), w("are")]);
    expect(heard.text).toBe("hello there how are");
    expect(heard.final).toBe("hello there");
  });

  it("sticks joined pieces on without a space", () => {
    const heard = new Heard();
    heard.addFinal([w("Hello")]);
    heard.addFinal([w(",", true), w("world")]);
    expect(heard.text).toBe("Hello, world");
    heard.setDraft([w(".", true)]);
    expect(heard.text).toBe("Hello, world.");
  });

  it("clears everything", () => {
    const heard = new Heard();
    heard.addFinal([w("one")]);
    heard.setDraft([w("two")]);
    heard.clear();
    expect(heard.text).toBe("");
  });
});
