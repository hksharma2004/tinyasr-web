const REPO = "hksharma2004/tinyasr-web";
const KEY = "stars";
const FRESH = 60 * 60 * 1000;

function show(count) {
  const label = document.querySelector(".star .count");
  if (!label || !(count >= 10)) return;
  label.textContent = count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count);
  label.hidden = false;
}

export async function showStars() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY));
  } catch {}
  if (saved) show(saved.count);
  if (saved && Date.now() - saved.at < FRESH) return;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}`);
    if (!res.ok) return;
    const { stargazers_count: count } = await res.json();
    localStorage.setItem(KEY, JSON.stringify({ count, at: Date.now() }));
    show(count);
  } catch {}
}
