import { inject } from "@vercel/analytics";
import projects from "./showcase.json";
import quotes from "./testimonials.json";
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
  const name = document.createElement("h3");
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

function quote(person) {
  const item = document.createElement("li");
  item.className = "quote";
  const words = document.createElement("blockquote");
  words.textContent = person.quote;
  if (person.url) words.cite = person.url;
  const who = document.createElement("p");
  who.className = "who";
  const initials = document.createElement("span");
  initials.className = "initials";
  initials.ariaHidden = "true";
  initials.textContent = person.name
    .split(/\s+/)
    .map((word) => [...word][0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = person.name;
  const handle = document.createElement("a");
  handle.href = person.url ?? `https://x.com/${person.x}`;
  handle.rel = "noopener";
  handle.textContent = `@${person.x}`;
  name.append(handle);
  who.append(initials, name);
  item.append(words, who);
  if (person.language) {
    const language = document.createElement("p");
    language.className = "uses";
    language.textContent = person.language;
    item.append(language);
  }
  return item;
}

if (quotes.length) {
  $("quotes").append(...quotes.map(quote));
  $("people").hidden = false;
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
