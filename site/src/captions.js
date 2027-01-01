import { inject } from "@vercel/analytics";
import { caption, isDownloaded } from "tinyasr-web";
import { addCopyButtons } from "./copy.js";
import { find } from "./names.js";
import { clearSaved, keepDownloads, workOffline } from "./offline.js";
import { downloadNote, fillPicker, markSaved } from "./picker.js";
import { clock, createPlayer } from "./player.js";
import { showStars } from "./stars.js";

inject();

const LONGEST = 30 * 60;
const LARGEST = 100 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
const video = $("video");
const player = createPlayer($("player"));
const loadSaver = () => import("./save.js");

let lang = "en";
let captions = null;
let file = null;
let sound;
let name = "video";
let address = "";
let saving = null;
let checking = 0;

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
  const saved = await isDownloaded(lang).catch(() => false);
  if (lang !== asked || captions) return;
  say(saved ? `${find(lang).english} is ready on this device.` : downloadNote(lang));
}

function forget() {
  clearInterval(checking);
  saving?.abort();
  captions?.remove();
  captions = null;
  $("exports").hidden = true;
  $("save").hidden = true;
}

function start() {
  forget();
  const { english } = find(lang);
  say("Getting captions ready.");
  captions = caption(video, {
    lang,
    label: english,
    audio: sound,
    ahead: Infinity,
    onProgress({ progress }) {
      if (progress === 1) keepDownloads();
      say(progress === 1 ? "Getting captions ready." : `Downloading ${english}: ${Math.round(progress * 100)}%`);
    },
    onWords() {
      say(`Captions are ready up to ${clock(captions.words.at(-1).end)}.`);
      $("exports").hidden = false;
      player.draw();
    },
    onError: (err) => say(explain(err)),
  });
  player.use(captions, `${english} (auto)`);
  checking = setInterval(check, 250);
}

function check() {
  if (!captions.spans.length || captions.spans.some((span) => !span.done)) return;
  clearInterval(checking);
  markSaved($("lang"));
  if (!captions.words.length) return say(`No ${find(lang).english} speech was found in this video.`);
  say("Captions are ready.");
  $("save").hidden = !video.videoWidth;
}

async function play(next) {
  forget();
  file = next;
  sound = undefined;
  URL.revokeObjectURL(address);
  address = URL.createObjectURL(file);
  name = file.name.replace(/\.[^.]+$/, "");
  $("empty").hidden = true;
  $("open").hidden = false;
  player.open(address);
  say("Getting captions ready.");
  if (file.type.startsWith("video/")) {
    const needed = file.size > LARGEST || !/mp4|webm/.test(file.type);
    const found = await loadSaver()
      .then((saver) => saver.soundOf(next, { longest: LONGEST, needed }))
      .catch(() => undefined);
    if (file !== next || video.error) return;
    if (found === null) return say("This video has no sound to caption.");
    sound = found;
  }
  start();
}

function download(blob, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

const stay = (event) => event.preventDefault();

async function save() {
  if (saving && !saving.signal.aborted) return saving.abort();
  const run = new AbortController();
  saving = run;
  $("save").textContent = "Cancel";
  addEventListener("beforeunload", stay);
  say("Saving the video: 0%");
  try {
    const { saveVideo } = await loadSaver();
    const cues = [...captions.track.cues];
    const blob = await saveVideo(file, cues, {
      signal: run.signal,
      onProgress: (progress) => run.signal.aborted || say(`Saving the video: ${Math.floor(progress * 100)}%`),
    });
    run.signal.throwIfAborted();
    download(blob, `${name}-captioned.mp4`);
    say(`Saved as ${name}-captioned.mp4.`);
  } catch (err) {
    if (!run.signal.aborted) say(err.message);
    else if (captions?.words.length) say("Captions are ready.");
  } finally {
    if (saving === run) saving = null;
    if (!saving) {
      $("save").textContent = "Save video";
      removeEventListener("beforeunload", stay);
    }
  }
}

video.onerror = () => {
  forget();
  say("This browser can't play that file. Try an MP4 or WebM.");
};

fillPicker($("lang"));
$("lang").onchange = () => {
  lang = $("lang").value;
  if (captions) start();
  else if (!file) ready();
};

$("open").onclick = $("empty").onclick = () => $("file").click();
$("save").onclick = save;
$("file").onchange = () => {
  const [chosen] = $("file").files;
  $("file").value = "";
  if (chosen) play(chosen);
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
  const [dropped] = event.dataTransfer.files;
  if (dropped) play(dropped);
};

$("exports").onclick = ({ target }) => {
  const kind = target.dataset.save;
  if (!kind) return;
  const type = kind === "srt" ? "application/x-subrip" : "text/vtt";
  download(new Blob([captions[kind]], { type }), `${name}.${kind}`);
};

const wanted = [new URLSearchParams(location.search).get("lang"), ...navigator.languages.map((l) => l.split("-")[0])];
lang = wanted.find((code) => code && find(code)) ?? "en";
$("lang").value = lang;
addCopyButtons();
ready();
markSaved($("lang"));
addEventListener("focus", () => markSaved($("lang")));
clearSaved();
workOffline();
showStars();
