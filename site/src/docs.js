import { inject } from "@vercel/analytics";
import { addCopyButtons } from "./copy.js";
import { all } from "./names.js";
import { workOffline } from "./offline.js";
import { showStars } from "./stars.js";

inject();

const $ = (id) => document.getElementById(id);

addCopyButtons();

$("onboard").onclick = async () => {
  const label = $("onboard").querySelector("span");
  await navigator.clipboard.writeText($("onboard-prompt").content.textContent);
  label.textContent = "Copied";
  setTimeout(() => (label.textContent = "Copy prompt"), 1500);
};

for (const l of all) {
  const row = $("languages-list").insertRow();
  const name = document.createElement("th");
  name.scope = "row";
  name.textContent = l.english === l.own ? l.english : `${l.english} (${l.own})`;
  row.append(name);
  for (const text of [l.code, l.file]) {
    const code = document.createElement("code");
    code.textContent = text;
    row.insertCell().append(code);
  }
  row.insertCell().textContent = l.code === "en" ? `2.5 MB to start, ${l.megabytes} MB full` : `${l.megabytes} MB`;
}

$("search").oninput = () => {
  const wanted = $("search").value.trim().toLowerCase();
  let found = 0;
  for (const row of $("languages-list").rows) {
    row.hidden = !row.textContent.toLowerCase().includes(wanted);
    if (!row.hidden) found++;
  }
  $("none").hidden = found > 0;
};

const narrow = matchMedia("(max-width: 52rem)");
const fold = () => ($("contents").open = !narrow.matches);
narrow.onchange = fold;
fold();
$("contents").onclick = ({ target }) => {
  if (narrow.matches && target.closest("a")) $("contents").open = false;
};

const links = new Map([...document.querySelectorAll(".contents a")].map((a) => [a.hash.slice(1), a]));
const marker = document.createElement("li");
marker.className = "marker";
marker.role = "presentation";
$("contents").querySelector("ul").append(marker);
let selected = null;

function place() {
  if (!selected?.offsetWidth) return marker.classList.remove("moving");
  const bottom = selected.offsetTop + selected.offsetHeight - parseFloat(getComputedStyle(selected).paddingBottom);
  marker.style.width = `${selected.offsetWidth}px`;
  marker.style.transform = `translateY(${bottom}px)`;
  requestAnimationFrame(() => marker.classList.add("moving"));
}
new ResizeObserver(place).observe(marker.parentElement);
document.fonts.ready.then(place);

const sections = [...document.querySelectorAll(".docs section")];
function mark() {
  const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const current = atEnd ? sections.at(-1) : (sections.findLast((s) => s.getBoundingClientRect().top < 120) ?? sections[0]);
  if (links.get(current.id) === selected) return;
  selected?.removeAttribute("aria-current");
  selected = links.get(current.id);
  selected.ariaCurrent = "location";
  place();
}
addEventListener("scroll", mark, { passive: true });
mark();
workOffline();
showStars();
