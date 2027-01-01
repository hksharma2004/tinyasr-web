import { inject } from "@vercel/analytics";
import { workOffline } from "./offline.js";
import { showStars } from "./stars.js";
import { goal, sponsors } from "./sponsors.json";

inject();

const $ = (id) => document.getElementById(id);

$("goal-language").textContent = goal.language;
$("goal-bar").max = goal.target;
$("goal-bar").value = Math.min(goal.raised, goal.target);
$("goal-text").textContent = `$${goal.raised} of $${goal.target} raised`;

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
