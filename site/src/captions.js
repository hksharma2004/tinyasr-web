import { caption, isDownloaded } from "tinyasr-web";
import { addCopyButtons } from "./copy.js";
import { all, find } from "./names.js";
import { keepDownloads, workOffline } from "./offline.js";
import "./style.css";

const $ = (id) => document.getElementById(id);
const video = $("video");

let lang = "en";
let captions = null;
let name = "video";
let address = "";

const say = (text) => ($("status").textContent = text);

const explain = (err) => {
  const { english, megabytes } = find(lang);
  if (err.code === "offline") {
    return `${english} isn't on this device yet. Connect to the internet once to download it (${megabytes} MB).`;
  }
  if (err.code === "audio-unavailable") return "There is no sound to caption in this video.";
  if (err.code === "download-failed") return "The language download stopped. Check your connection, then turn captions on again.";
  return err.message;
};

async function ready() {
  const asked = lang;
  const { english, megabytes } = find(lang);
  const saved = await isDownloaded(lang).catch(() => false);
  if (lang !== asked || captions) return;
  say(saved ? `${english} is ready on this device.` : `${english} needs a ${megabytes} MB download, the first time only.`);
}

function start() {
  captions?.remove();
  $("exports").hidden = true;
  const { english } = find(lang);
  say("Getting captions ready.");
  captions = caption(video, {
    lang,
    label: english,
    show: true,
    ahead: Infinity,
    onProgress({ progress }) {
      if (progress === 1) keepDownloads();
      say(progress === 1 ? "Getting captions ready." : `Downloading ${english}: ${Math.round(progress * 100)}%`);
    },
    onWords() {
      const until = captions.words.at(-1).end;
      const whole = !(until < video.duration - 10);
      say(whole ? "Captions are ready." : `Captions are ready up to ${clock(until)}.`);
      $("exports").hidden = false;
    },
    onError: (err) => say(explain(err)),
  });
}

function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function play(file) {
  captions?.remove();
  captions = null;
  URL.revokeObjectURL(address);
  address = URL.createObjectURL(file);
  name = file.name.replace(/\.[^.]+$/, "");
  video.src = address;
  video.hidden = false;
  $("empty").hidden = true;
  $("open").textContent = "Choose another";
  start();
}

video.onerror = () => {
  captions?.remove();
  captions = null;
  $("exports").hidden = true;
  say("This browser can't play that file. Try an MP4 or WebM.");
};

for (const l of all) {
  $("lang").append(new Option(l.english === l.own ? l.english : `${l.english} (${l.own})`, l.code));
}
$("lang").onchange = () => {
  lang = $("lang").value;
  if (captions) start();
  else ready();
};

$("open").onclick = () => $("file").click();
$("file").onchange = () => {
  const [file] = $("file").files;
  $("file").value = "";
  if (file) play(file);
};
$("tool").ondragover = (event) => {
  event.preventDefault();
  $("tool").classList.add("drop");
};
$("tool").ondragleave = (event) => {
  if (!$("tool").contains(event.relatedTarget)) $("tool").classList.remove("drop");
};
$("tool").ondrop = (event) => {
  event.preventDefault();
  $("tool").classList.remove("drop");
  const [file] = event.dataTransfer.files;
  if (file) play(file);
};

$("exports").onclick = ({ target }) => {
  const kind = target.dataset.save;
  if (!kind) return;
  const type = kind === "srt" ? "application/x-subrip" : "text/vtt";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([captions[kind]], { type }));
  link.download = `${name}.${kind}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};

const wanted = [new URLSearchParams(location.search).get("lang"), ...navigator.languages.map((l) => l.split("-")[0])];
lang = wanted.find((code) => code && find(code)) ?? "en";
$("lang").value = lang;
addCopyButtons();
ready();
workOffline();
