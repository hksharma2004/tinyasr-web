export interface Word {
  text: string;
  start: number;
  end: number;
  join?: boolean;
}

export function wordsToText(words: readonly Word[]): string {
  let s = "";
  for (const w of words) s += (s && !w.join && !s.endsWith("\n") ? " " : "") + w.text;
  return s.trim();
}

export interface Cue {
  start: number;
  end: number;
  text: string;
}

const LINE = 42;
const MAX_CHARS = LINE * 2;
const MAX_SECONDS = 6;
const PAUSE = 0.8;
const SHORTEST_STEP = 0.08;
const SENTENCE_END = /[.?!…。？！।۔؟]["'”’»)]*$/;

export function group(words: readonly Word[]): Word[][] {
  const groups: Word[][] = [];
  let g: Word[] = [];
  const close = () => {
    if (g.length) groups.push(g);
    g = [];
  };
  for (const w of words) {
    if (!w.text.trim()) {
      close();
      continue;
    }
    const first = g[0];
    const prev = g.at(-1);
    if (first && prev) {
      const long = wordsToText([...g, w]).length > MAX_CHARS || w.end - first.start > MAX_SECONDS;
      if (long || w.start - prev.end > PAUSE || (SENTENCE_END.test(prev.text) && !w.join)) close();
    }
    g.push(w);
  }
  close();
  return groups;
}

export function cues(groups: readonly Word[][]): Cue[] {
  return groups.map((g, i) => {
    const start = g[0]!.start;
    const next = groups[i + 1]?.[0]?.start ?? Infinity;
    const end = Math.max(start + 0.1, Math.min(next, Math.max(g.at(-1)!.end + 0.4, start + 1)));
    return { start, end, text: wrap(wordsToText(g)) };
  });
}

export function fill(text: string): string {
  if (text.length <= LINE) return text;
  const at = text.lastIndexOf(" ", LINE);
  return at < 0 ? text : `${text.slice(0, at)}\n${text.slice(at + 1)}`;
}

export function steps(words: readonly Word[], { start, end }: Cue): Cue[] {
  const text = fill(wordsToText(words));
  const list: Cue[] = [];
  words.forEach((word, i) => {
    const shown = text.slice(0, wordsToText(words.slice(0, i + 1)).length);
    const last = list.at(-1);
    if (last && word.start - last.start < SHORTEST_STEP) {
      last.text = shown;
      return;
    }
    if (last) last.end = word.start;
    list.push({ start: last ? word.start : start, end, text: shown });
  });
  return list.filter((step) => step.start < end);
}

function wrap(text: string): string {
  if (text.length <= LINE) return text;
  let best = -1;
  for (let i = text.indexOf(" "); i >= 0; i = text.indexOf(" ", i + 1)) {
    if (best < 0 || Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2)) best = i;
  }
  return best < 0 ? text : text.slice(0, best) + "\n" + text.slice(best + 1);
}

function clock(t: number, decimal: string): string {
  const ms = Math.round(t * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${decimal}${p(ms % 1000, 3)}`;
}

export function wordsToSrt(words: readonly Word[]): string {
  return cues(group(words))
    .map((c, i) => `${i + 1}\n${clock(c.start, ",")} --> ${clock(c.end, ",")}\n${c.text}\n`)
    .join("\n");
}

export const escapeVtt = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function wordsToVtt(words: readonly Word[]): string {
  return (
    "WEBVTT\n\n" +
    cues(group(words))
      .map((c) => `${clock(c.start, ".")} --> ${clock(c.end, ".")}\n${escapeVtt(c.text)}\n`)
      .join("\n")
  );
}
