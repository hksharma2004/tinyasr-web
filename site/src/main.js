import { inject } from "@vercel/analytics";
import { createRecognizer, isDownloaded, transcribe, wordsToSrt, wordsToText, wordsToVtt } from "tinyasr-web";
import { all, find, htmlLang } from "./names.js";
import { keepDownloads, workOffline } from "./offline.js";
import { downloadNote, fillPicker, markSaved } from "./picker.js";
import { sponsors } from "./sponsors.json";
import { showStars } from "./stars.js";

inject();

const $ = (id) => document.getElementById(id);

let lang = "en";
let mode = "idle";
let words = [];
let source = null;
let offset = 0;
let recognizer = null;
let recognizerLang = null;
let cancel = null;
let timer = 0;

const MESSAGES = {
  "microphone-denied": "Your browser is blocking the microphone. Allow it in the address bar, then try again.",
  "microphone-unavailable": "No microphone found. Plug one in, or choose a file.",
  "microphone-lost": "The microphone was disconnected. Your text is still here.",
  "decode-failed": "This browser can't read that file. Try an MP3, M4A or WAV.",
  "download-failed": "The language download stopped. Check your connection and try again; it continues from where it stopped.",
};
const needsInternet = () => {
  const { english, megabytes } = find(lang);
  const size = lang === "en" ? "2.5 MB to start" : `${megabytes} MB`;
  return `${english} isn't on this device yet. Connect to the internet once to download it (${size}).`;
};
const explain = (err) => (err.code === "offline" ? needsInternet() : (MESSAGES[err.code] ?? err.message));
const say = (text) => {
  $("status").ariaLive = "polite";
  $("status").textContent = text;
};
const showProgress = (value) => {
  $("progress").hidden = value === null;
  $("progress").value = value ?? 0;
};

function setMode(next) {
  mode = next;
  const talk = $("talk");
  talk.textContent = next === "listening" || next === "stopping" ? "Stop" : "Start talking";
  talk.classList.toggle("live", next === "listening");
  talk.disabled = next === "preparing" || next === "stopping" || next === "file";
  $("open").textContent = next === "file" ? "Cancel" : "Choose a file";
  $("open").disabled = next !== "idle" && next !== "file";
  for (const control of [$("lang"), ...$("wall").querySelectorAll("button")]) control.disabled = next !== "idle";
  if (next === "idle") showProgress(null);
  if (next === "idle" || next === "listening") markSaved($("lang"), $("wall"));
  if (next !== "listening") clearInterval(timer);
  const busy = next === "listening" && recognizer?.model === "spark";
  for (const mascot of document.querySelectorAll(".mascot")) mascot.classList.toggle("busy", busy);
  $("exports").hidden = !words.length || next === "listening" || next === "stopping";
}

function showText(visible) {
  $("text").hidden = !visible;
  $("empty").hidden = visible;
}

function clear() {
  words = [];
  source = null;
  offset = 0;
  $("ink").textContent = "";
  $("pencil").textContent = "";
  showText(false);
  $("exports").hidden = true;
}

const follow = () => ($("sheet").scrollTop = $("sheet").scrollHeight);

function addFinal(piece) {
  if (!piece.length) return;
  const span = document.createElement("span");
  span.textContent = (words.length && !piece[0].join ? " " : "") + wordsToText(piece);
  words.push(...piece.map((w) => ({ ...w, start: w.start + offset, end: w.end + offset })));
  $("ink").append(span);
  showText(true);
  follow();
}

async function ready() {
  const asked = lang;
  const saved = await isDownloaded(lang).catch(() => false);
  if (lang !== asked || mode !== "idle") return;
  if (!saved && !navigator.onLine) return say(needsInternet());
  const note = lang === "en" ? "English needs only 2.5 MB to start. Live typing begins in seconds while the full model downloads." : downloadNote(lang);
  say(saved ? `${find(lang).english} is ready on this device.` : note);
}

async function choose(code) {
  lang = code;
  $("lang").value = code;
  for (const button of $("wall").querySelectorAll("button")) {
    button.ariaPressed = String(button.value === code);
    if (button.value === code) button.scrollIntoView({ block: "nearest", inline: "center" });
  }
  if (!words.length) $("text").lang = htmlLang(code);
  showMascot(code === "en");
  await ready();
}

let modelTimer;
function showModel(progress) {
  clearTimeout(modelTimer);
  const model = $("model");
  model.hidden = false;
  model.classList.remove("done", "leaving");
  model.style.setProperty("--progress", progress);
  model.title = `Typing with Spark, a 2.5 MB model. The full model is ${Math.round(progress * 100)}% downloaded and takes over at the next pause.`;
  $("model-name").textContent = "Spark";
}

function showMascot(visible) {
  const mascot = $("mascot");
  if (mascot.hidden === !visible) return;
  mascot.hidden = !visible;
  mascot.classList.remove("open");
}

function fullModel() {
  for (const mascot of document.querySelectorAll(".mascot")) mascot.classList.remove("busy");
  const model = $("model");
  if (model.hidden) return;
  model.classList.add("done");
  model.title = "Now using the full model.";
  $("model-name").textContent = "Full model";
  modelTimer = setTimeout(() => {
    model.classList.add("leaving");
    modelTimer = setTimeout(() => (model.hidden = true), 400);
  }, 4000);
}

const track = ({ phase, progress }) => {
  if (phase === "upgrade") return showModel(progress);
  if (phase === "download" && progress === 1) {
    showProgress(null);
    keepDownloads();
    return say("Getting ready.");
  }
  showProgress(progress);
  const percent = `${Math.round(progress * 100)}%`;
  say(phase === "download" ? `Downloading ${find(lang).english}: ${percent}` : `Transcribing: ${percent}`);
};

function countTime() {
  const started = Date.now();
  $("status").ariaLive = "off";
  const show = () => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    $("status").textContent = `Listening, ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  show();
  timer = setInterval(show, 1000);
}

async function listen() {
  if (source !== "microphone") clear();
  source = "microphone";
  offset = words.length ? words.at(-1).end + 1 : 0;
  setMode("preparing");
  let problem = "";
  try {
    say("Getting ready.");
    if (recognizerLang !== lang) {
      recognizer = await createRecognizer({ lang, onProgress: track, instant: true });
      recognizerLang = lang;
      if (recognizer.model === "spark") showModel(0);
      else $("model").hidden = true;
      recognizer.on("upgrade", fullModel);
      recognizer.on("partial", (piece) => {
        $("pencil").textContent = wordsToText(piece);
        if (piece.length) showText(true);
        follow();
      });
      recognizer.on("final", addFinal);
      recognizer.on("error", (err) => (problem = explain(err)));
      recognizer.on("state", (state) => {
        if (state === "stopping") setMode("stopping");
        if (state !== "idle" || (mode !== "listening" && mode !== "stopping")) return;
        $("pencil").textContent = "";
        setMode("idle");
        say(problem || (words.length ? "" : "I didn't hear any words. Check that the right microphone is selected."));
        problem = "";
      });
    }
    say("Allow the microphone if your browser asks.");
    await recognizer.start();
    setMode("listening");
    countTime();
  } catch (err) {
    setMode("idle");
    say(explain(err));
  }
}

async function read(file) {
  clear();
  source = "file";
  $("text").lang = htmlLang(lang);
  cancel = new AbortController();
  setMode("file");
  say("Opening your file.");
  try {
    const result = await transcribe(file, {
      lang,
      signal: cancel.signal,
      onProgress: track,
      onWords: addFinal,
    });
    say(
      words.length
        ? `Done. ${clock(result.duration)} of audio took ${clock(result.elapsed)}.`
        : `No ${find(lang).english} speech found in that file. Is it in another language?`,
    );
  } catch (err) {
    say(err.name === "AbortError" ? "Cancelled." : explain(err));
  }
  cancel = null;
  setMode("idle");
}

function clock(seconds) {
  if (seconds < 9.95) return `${seconds.toFixed(1)} s`;
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} s`;
  return `${Math.floor(rounded / 60)} min ${rounded % 60} s`;
}

function save(kind) {
  const [text, type] = {
    txt: () => [wordsToText(words), "text/plain"],
    srt: () => [wordsToSrt(words), "application/x-subrip"],
    vtt: () => [wordsToVtt(words), "text/vtt"],
  }[kind]();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = `transcript.${kind}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

fillPicker($("lang"));

for (const l of all.filter((l) => !l.variant)) {
  const button = document.createElement("button");
  button.value = l.code;
  button.textContent = l.own;
  button.lang = htmlLang(l.code);
  button.title = l.english;
  button.onclick = () => choose(l.code);
  const item = document.createElement("li");
  item.append(button);
  $("wall").append(item);
}

$("lang").onchange = () => choose($("lang").value);
$("talk").onclick = () => (mode === "listening" ? recognizer.stop() : listen());
$("open").onclick = () => (mode === "file" ? cancel.abort() : $("file").click());
$("file").onchange = () => {
  const [file] = $("file").files;
  $("file").value = "";
  if (file) read(file);
};
$("tool").ondragover = (event) => {
  event.preventDefault();
  $("tool").classList.toggle("drop", mode === "idle");
};
$("tool").ondragleave = (event) => {
  if (!$("tool").contains(event.relatedTarget)) $("tool").classList.remove("drop");
};
$("tool").ondrop = (event) => {
  event.preventDefault();
  $("tool").classList.remove("drop");
  const [file] = event.dataTransfer.files;
  if (file && mode === "idle") read(file);
};
$("exports").onclick = async ({ target }) => {
  const kind = target.dataset.save;
  if (!kind) return;
  if (kind === "clear") {
    clear();
    return ready();
  }
  if (kind !== "copy") return save(kind);
  await navigator.clipboard.writeText(wordsToText(words));
  say("Copied.");
};

function openCorner(open) {
  $("corner").classList.toggle("open", open);
  $("corner-spark").ariaExpanded = String(open);
}

function closeSparks() {
  $("mascot").classList.remove("open");
  openCorner(false);
}

$("corner-spark").append($("mascot").querySelector("svg").cloneNode(true));
$("mascot").onclick = (event) => {
  event.stopPropagation();
  openCorner(false);
  $("mascot").classList.toggle("open");
};
$("corner").onclick = (event) => event.stopPropagation();
$("corner-spark").onclick = () => {
  $("mascot").classList.remove("open");
  openCorner(!$("corner").classList.contains("open"));
};
document.addEventListener("click", closeSparks);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeSparks());

$("copy").onclick = async () => {
  await navigator.clipboard.writeText($("command").textContent);
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy"), 1500);
};

for (const change of ["online", "offline"]) {
  addEventListener(change, () => mode === "idle" && !words.length && ready());
}

const wanted = [new URLSearchParams(location.search).get("lang"), ...navigator.languages.map((l) => l.split("-")[0])];
setMode("idle");
choose(wanted.find((code) => code && find(code)) ?? "en");
addEventListener("focus", () => markSaved($("lang"), $("wall")));
for (let i = 0; i < Math.max(3, sponsors.length); i++) {
  const sponsor = sponsors[i];
  const slot = document.createElement("a");
  slot.className = sponsor ? "slot taken" : "slot";
  slot.href = sponsor?.url ?? "/sponsor/";
  if (sponsor?.url) slot.rel = "noopener";
  if (sponsor?.logo) {
    const logo = document.createElement("img");
    logo.src = `/sponsors/${sponsor.logo}`;
    logo.alt = sponsor.name;
    slot.append(logo);
  } else {
    slot.textContent = sponsor?.name ?? "Your logo here";
  }
  const item = document.createElement("li");
  item.append(slot);
  $("backing").append(item);
}

workOffline();
showStars();
