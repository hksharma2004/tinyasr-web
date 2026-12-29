const tokens = (text) =>
  text.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

function editDistance(a, b) {
  let row = [0, ...b.map((_, j) => j + 1)];
  a.forEach((word, i) => {
    const next = [i + 1];
    b.forEach((other, j) => {
      next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + (word === other ? 0 : 1)));
    });
    row = next;
  });
  return row[b.length];
}

export function wordErrorRate(references, transcripts) {
  let errors = 0;
  let total = 0;
  references.forEach((reference, i) => {
    const expected = tokens(reference);
    errors += editDistance(expected, tokens(transcripts[i]));
    total += expected.length;
  });
  return (100 * errors) / total;
}
