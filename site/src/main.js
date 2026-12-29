import { createRecognizer, isDownloaded, transcribe, wordsToSrt, wordsToText, wordsToVtt } from "tinyasr-web";
import { all, find, htmlLang } from "./names.js";
import { samples } from "./samples.js";
import "./style.css";

const $ = (id) => document.getElementById(id);
const RTL = new Set(["ar", "fa", "he", "ur", "ku-Sorani"]);

let lang = "en";
let mode = "idle";
let words = [];
let source = null;
let offset = 0;
let recognizer = null;
let recognizerLang = null;
let cancel = null;

const MESSAGES = {
  "microphone-denied": "Your browser is blocking the microphone. Allow it in the address bar, then press Start talking.",
  "microphone-unavailable": "No microphone found. Plug one in, or choose a file.",
  "microphone-lost": "The microphone was disconnected. Your text is still here.",
  "decode-failed": "This browser can't read that file. Try an MP3, M4A or WAV.",
  "download-failed": "The language download stopped. Check your connection and try again; it continues from where it stopped.",
};
const explain = (err) => MESSAGES[err.code] ?? err.message;
const say = (text) => ($("status").textContent = text);

function setMode(next) {
  mode = next;
  const talk = $("talk");
  talk.textContent = next === "listening" || next === "stopping" ? "Stop" : "Start talking";
  talk.classList.toggle("live", next === "listening");
  talk.disabled = next === "preparing" || next === "stopping" || next === "file";
  $("open").textContent = next === "file" ? "Cancel" : "Choose a file";
  $("open").disabled = next !== "idle" && next !== "file";
  $("lang").disabled = next !== "idle";
  for (const button of $("wall").querySelectorAll("button")) button.disabled = next !== "idle";
  $("exports").hidden = !words.length || next === "listening" || next === "stopping";
}

function showText(visible) {
  $("text").hidden = !visible;
  $("own").hidden = visible;
  fit();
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
  if (!(await isDownloaded(lang).catch(() => false))) {
    return say(`${find(lang).english} is a download of about 35 MB, the first time only.`);
  }
  say(`${find(lang).english} is saved on this device.`);
}

function fit() {
  const name = $("own");
  if (name.hidden) return;
  name.style.fontSize = "100px";
  const room = $("sheet").clientWidth / name.offsetWidth;
  const height = Math.min(innerHeight * 0.42, 340);
  name.style.fontSize = `${Math.min(height, room * 98)}px`;
}

async function choose(code) {
  lang = code;
  const { own } = find(code);
  $("lang").value = code;
  $("own").textContent = own;
  $("own").lang = $("text").lang = htmlLang(code);
  $("own").dir = RTL.has(code) || code.startsWith("ar-") ? "rtl" : "ltr";
  fit();
  for (const button of $("wall").querySelectorAll("button")) button.ariaPressed = String(button.value === code);
  for (const block of document.querySelectorAll("[data-sample]")) {
    block.textContent = samples[block.dataset.sample](code);
  }
  await ready();
}

const downloading = ({ phase, progress }) => {
  if (phase === "download" && progress < 1) {
    say(`Downloading ${find(lang).english}: ${Math.round(progress * 100)}%. You only wait for this once.`);
  } else if (phase === "download") {
    say("Getting ready.");
  } else {
    say(`Writing down your file: ${Math.round(progress * 100)}%`);
  }
};

async function listen() {
  if (source !== "microphone") clear();
  source = "microphone";
  offset = words.length ? words.at(-1).end + 1 : 0;
  setMode("preparing");
  let problem = "";
  try {
    say("Getting ready.");
    if (recognizerLang !== lang) {
      recognizer = await createRecognizer({ lang, onProgress: downloading });
      recognizerLang = lang;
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
    say("Listening. You can turn off your internet now and it will keep writing.");
  } catch (err) {
    setMode("idle");
    say(explain(err));
  }
}

async function read(file) {
  clear();
  source = "file";
  cancel = new AbortController();
  setMode("file");
  say("Opening your file.");
  try {
    const result = await transcribe(file, {
      lang,
      signal: cancel.signal,
      onProgress: downloading,
      onWords: addFinal,
    });
    const speed = Math.round(result.duration / result.elapsed);
    say(
      words.length
        ? `Done: ${clock(result.duration)} of audio in ${clock(result.elapsed)}, ${speed} times faster than playing it.`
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

for (const l of all) $("lang").add(new Option(l.english === l.own ? l.english : `${l.english}, ${l.own}`, l.code));
for (const l of all.filter((l) => !l.variant)) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.value = l.code;
  button.textContent = l.own;
  button.lang = htmlLang(l.code);
  button.title = l.english;
  button.onclick = () => {
    clear();
    choose(l.code);
    scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  item.append(button);
  $("wall").append(item);
}

$("lang").onchange = () => {
  clear();
  choose($("lang").value);
};
$("talk").onclick = () => (mode === "listening" ? recognizer.stop() : listen());
$("open").onclick = () => (mode === "file" ? cancel.abort() : $("file").click());
$("file").onchange = () => {
  const [file] = $("file").files;
  $("file").value = "";
  if (file) read(file);
};
$("sheet").ondragover = (event) => event.preventDefault();
$("sheet").ondrop = (event) => {
  event.preventDefault();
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

addEventListener("resize", fit);
document.fonts.addEventListener("loadingdone", fit);

const wanted = [new URLSearchParams(location.search).get("lang"), ...navigator.languages.map((l) => l.split("-")[0])];
setMode("idle");
choose(wanted.find((code) => code && find(code)) ?? "en");
