const plain = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replaceAll("\n", " ");

function current(cues, time) {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cues[middle].startTime <= time) low = middle + 1;
    else high = middle;
  }
  if (low && cues[low - 1].endTime > time) return low - 1;
  return cues[0]?.startTime <= time && cues[0].endTime > time ? 0 : -1;
}

export function lineAt(cues, time) {
  const at = cues ? current(cues, time) : -1;
  if (at < 0) return null;
  let last = at;
  while (
    cues[last + 1] &&
    Math.abs(cues[last + 1].startTime - cues[last].endTime) < 0.001 &&
    cues[last + 1].text.startsWith(cues[last].text)
  ) {
    last++;
  }
  return { shown: plain(cues[at].text), whole: plain(cues[last].text), rtl: cues[at].align === "right" };
}

function rows(ctx, text, limit) {
  const list = [];
  let from = 0;
  let to = 0;
  const add = (piece) => {
    if (to > from && ctx.measureText(text.slice(from, to + piece.length).trimEnd()).width > limit) {
      list.push([from, to]);
      from = to;
    }
    to += piece.length;
  };
  for (const word of text.split(/(?<=\s)/)) {
    if (ctx.measureText(word.trimEnd()).width <= limit) add(word);
    else for (const letter of word.match(/\P{M}\p{M}*|\p{M}+/gu) ?? []) add(letter);
  }
  list.push([from, to]);
  return list;
}

export function drawLine(ctx, line, width, height, smallest = 0) {
  if (!line) return;
  const size = Math.max(smallest, Math.min(width, height) * 0.052);
  const pad = Math.round(size * 0.4);
  const step = Math.round(size * 1.42);
  ctx.font = `550 ${size}px "Inter Variable", system-ui, sans-serif`;
  ctx.direction = line.rtl ? "rtl" : "ltr";
  ctx.textAlign = "start";
  ctx.textBaseline = "middle";

  const limit = Math.min(width * 0.92 - pad * 2, size * 24);
  const list = rows(ctx, line.whole, limit);
  const measure = (from, to) => ctx.measureText(line.whole.slice(from, to).trimEnd()).width;
  const widest = Math.max(...list.map(([from, to]) => measure(from, to)));
  const edge = Math.round((width + (line.rtl ? widest : -widest)) / 2);
  const top = Math.round(height * 0.94) - step * list.length;

  list.forEach(([from, to], i) => {
    const text = line.whole.slice(from, Math.min(to, line.shown.length)).trimEnd();
    if (!text) return;
    const wide = Math.ceil(ctx.measureText(text).width) + pad * 2;
    ctx.fillStyle = "rgb(12 14 18 / 0.78)";
    ctx.beginPath();
    ctx.roundRect(line.rtl ? edge + pad - wide : edge - pad, top + i * step, wide, step, size * 0.18);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(text, edge, top + (i + 0.52) * step);
  });
}
