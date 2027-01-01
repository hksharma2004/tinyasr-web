import { inject } from "@vercel/analytics";
import { all } from "./names.js";
import { workOffline } from "./offline.js";
import { showStars } from "./stars.js";
import { goal, sponsors } from "./sponsors.json";

inject();

const $ = (id) => document.getElementById(id);

const label = (l) => (l.english === l.own ? l.english : `${l.english} (${l.own})`);

function showGoal(code) {
  const raised = goal.raised[code] ?? 0;
  $("goal-bar").max = goal.target;
  $("goal-bar").value = Math.min(raised, goal.target);
  $("goal-text").textContent = `$${raised} of $${goal.target}`;
  $("chip").ariaLabel = `Chip in for ${label(all.find((l) => l.code === code))} Spark`;
}

for (const l of all.filter((l) => !l.variant && l.code !== "en")) {
  $("goal-language").append(new Option(label(l), l.code, false, l.code === goal.language));
}
$("goal-language").onchange = () => showGoal($("goal-language").value);
showGoal($("goal-language").value);

if (sponsors.length) {
  for (const sponsor of sponsors) {
    const item = document.createElement("li");
    if (sponsor.url) {
      const link = document.createElement("a");
      link.href = sponsor.url;
      link.rel = "noopener";
      link.textContent = sponsor.name;
      item.append(link);
    } else {
      item.textContent = sponsor.name;
    }
    $("names").append(item);
  }
  $("names").hidden = false;
  $("nobody").hidden = true;
}

workOffline();
showStars();
