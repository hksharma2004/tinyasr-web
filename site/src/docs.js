import { all } from "./names.js";
import { workOffline } from "./offline.js";
import "./style.css";

const $ = (id) => document.getElementById(id);

for (const sample of document.querySelectorAll(".sample")) {
  const button = document.createElement("button");
  button.textContent = "Copy";
  button.onclick = async () => {
    await navigator.clipboard.writeText(sample.querySelector("code").textContent);
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = "Copy"), 1500);
  };
  sample.append(button);
}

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
  row.insertCell().textContent = `${l.megabytes} MB`;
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
const sections = [...document.querySelectorAll(".docs section")];
function mark() {
  const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const current = atEnd ? sections.at(-1) : (sections.findLast((s) => s.getBoundingClientRect().top < 120) ?? sections[0]);
  for (const [id, link] of links) link.toggleAttribute("aria-current", id === current.id);
}
addEventListener("scroll", mark, { passive: true });
mark();
workOffline();
