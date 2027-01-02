import { wordsToText, type Word } from "./format.js";

const glue = (text: string, words: readonly Word[]) => (text && words.length && !words[0]!.join ? " " : "");

export class Heard {
  final = "";
  draft = "";
  private draftGlue = "";

  addFinal(words: readonly Word[]): void {
    const piece = wordsToText(words);
    this.draft = "";
    this.draftGlue = "";
    if (piece) this.final += glue(this.final, words) + piece;
  }

  setDraft(words: readonly Word[]): void {
    this.draft = wordsToText(words);
    this.draftGlue = this.draft ? glue(this.final, words) : "";
  }

  get text(): string {
    return this.final + this.draftGlue + this.draft;
  }

  clear(): void {
    this.final = "";
    this.draft = "";
    this.draftGlue = "";
  }
}
