import { isDownloaded } from "tinyasr-web";
import { all, find } from "./names.js";

const title = (l) => (l.english === l.own ? l.english : `${l.english} (${l.own})`);

export function fillPicker(select) {
  for (const l of all) select.append(new Option(title(l), l.code));
}

export async function markSaved(select, wall) {
  const packs = new Map();
  for (const { file, code } of all) {
    if (!packs.has(file)) packs.set(file, isDownloaded(code).catch(() => false));
  }
  const saved = new Map(await Promise.all([...packs].map(async ([file, check]) => [file, await check])));
  for (const option of select.options) {
    const l = find(option.value);
    const text = saved.get(l.file) ? `${title(l)} ✓` : title(l);
    if (option.text !== text) option.text = text;
  }
  for (const button of wall?.querySelectorAll("button") ?? []) {
    const l = find(button.value);
    button.classList.toggle("saved", saved.get(l.file));
    button.title = saved.get(l.file) ? `${l.english}, on this device` : l.english;
  }
}

export function downloadNote(code) {
  const { english, megabytes, file } = find(code);
  const others = all.filter((l) => l.file === file && l.code !== code && !l.variant).map((l) => l.english);
  const names = others.length > 3 ? [...others.slice(0, 2), `${others.length - 2} more`] : others;
  const covers = names.length ? ` It also covers ${new Intl.ListFormat("en").format(names)}.` : "";
  return `${english} needs a ${megabytes} MB download, the first time only.${covers}`;
}
