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
  } else if (project.github) {
    const by = document.createElement("a");
    by.className = "by";
    by.href = `https://github.com/${project.github}`;
    by.rel = "noopener";
    by.textContent = `by ${project.github}`;
    item.append(by);
  }
  return item;
}

const SVG = "http://www.w3.org/2000/svg";
const X_LOGO =
  "M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23zm-1.16 17.52h1.83L7.08 4.13H5.12z";

function svg(viewBox, className) {
  const image = document.createElementNS(SVG, "svg");
  image.setAttribute("viewBox", viewBox);
  image.setAttribute("aria-hidden", "true");
  if (className) image.setAttribute("class", className);
  return image;
}

function pixels(handle) {
  let hash = 2166136261;
  for (const char of handle.toLowerCase()) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  const face = svg("-1 -1 7 7", "pixels");
  face.setAttribute("shape-rendering", "crispEdges");
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      const bit = y * 3 + x;
      if (!((hash >>> bit) & 1)) continue;
      const fill = (hash >>> (bit + 15)) & 1 ? "#df4900" : "#ff6b0a";
      for (const column of new Set([x, 4 - x])) {
        const square = document.createElementNS(SVG, "rect");
        square.setAttribute("x", column);
        square.setAttribute("y", y);
        square.setAttribute("width", 1);
        square.setAttribute("height", 1);
        square.setAttribute("fill", fill);
        face.append(square);
      }
    }
  }
  return face;
}

function quote(person) {
  const item = document.createElement("li");
  item.className = "quote";

  const head = document.createElement("div");
  head.className = "quote-head";
  const mark = document.createElement("span");
  mark.className = "mark";
  mark.ariaHidden = "true";
  mark.textContent = "\u201C";
  head.append(mark);
  if (person.language) {
    const language = document.createElement("span");
    language.className = "language";
    language.textContent = person.language;
    head.append(language);
  }

  const words = document.createElement("blockquote");
  words.textContent = person.quote;
  if (person.url) words.cite = person.url;

  const who = document.createElement("a");
  who.className = "who";
  who.href = person.url ?? `https://x.com/${person.x}`;
  who.rel = "noopener";
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = person.name;
  const handle = document.createElement("span");
  handle.className = "handle";
  handle.textContent = `@${person.x}`;
  name.append(handle);
  const logo = svg("0 0 24 24", "x");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", X_LOGO);
  logo.append(path);
  who.append(pixels(person.x), name, logo);

  item.append(head, words, who);
  return item;
}

if (quotes.length) {
  const copies = quotes.map(quote);
  for (const copy of copies) {
    copy.classList.add("copy");
    copy.ariaHidden = "true";
    copy.querySelectorAll("a").forEach((link) => (link.tabIndex = -1));
  }
  $("quotes").append(...quotes.map(quote), ...copies);
  $("quotes").style.setProperty("--time", `${quotes.length * 7}s`);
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
