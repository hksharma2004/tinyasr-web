import { inject } from "@vercel/analytics";
import projects from "./showcase.json";
import { workOffline } from "./offline.js";
import { showStars } from "./stars.js";

inject();

const $ = (id) => document.getElementById(id);

const USES = {
  live: "Live dictation",
  files: "Audio and video files",
  captions: "Video captions",
  speech: "SpeechRecognition",
  spark: "Spark",
};

function card(project) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.className = "project";
  link.href = project.url;
  link.rel = "noopener";
  if (project.image) {
    const image = document.createElement("img");
    image.src = `/showcase/${project.image}`;
    image.alt = "";
    image.loading = "lazy";
    image.width = 1600;
    image.height = 1000;
    link.append(image);
  }
  const name = document.createElement("h2");
  name.textContent = project.name;
  const about = document.createElement("p");
  about.textContent = project.description;
  link.append(name, about);
  if (project.uses?.length) {
    const tags = document.createElement("p");
    tags.className = "uses";
    tags.textContent = project.uses.map((use) => USES[use] ?? use).join(", ");
    link.append(tags);
  }
  item.append(link);
  if (project.x) {
    const by = document.createElement("a");
    by.className = "by";
    by.href = `https://x.com/${project.x}`;
    by.rel = "noopener";
    by.textContent = `by @${project.x}`;
    item.append(by);
  }
  return item;
}

const text = "I built something with tinyasr-web, speech to text that runs in the browser. @harsh_5harma";
$("tag").href = `https://x.com/intent/post?text=${encodeURIComponent(text)}`;

if (projects.length) {
  $("projects").append(...projects.map(card));
  $("projects").hidden = false;
  $("none").hidden = true;
}

workOffline();
showStars();
