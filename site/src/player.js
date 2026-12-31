import { drawLine, lineAt } from "./line.js";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const IDLE_MS = 2600;
const DOUBLE_TAP_MS = 300;

export function clock(seconds) {
  const whole = Math.floor(Number.isFinite(seconds) ? seconds : 0);
  const two = (n) => String(n).padStart(2, "0");
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}:${two(whole % 60)}`;
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(whole % 60)}`;
}

export function createPlayer(root) {
  const part = (name) => root.querySelector(`[data-part="${name}"]`);
  const video = root.querySelector("video");
  const canvas = root.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const seek = part("seek");
  const volume = part("volume");
  const peek = part("peek");
  const peekVideo = peek.querySelector("video");
  const note = part("note");

  let track = null;
  let label = "";
  let showing = true;
  let dragging = false;
  let resume = false;
  let idle = 0;
  let noteTimer = 0;
  let drawn = "";
  let touch = false;
  let wasAwake = false;
  let lastTap = 0;
  let tapTimer = 0;

  const opened = () => !video.hidden;
  const fullscreen = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;

  function draw() {
    const line = showing && opened() ? lineAt(track?.cues, video.currentTime) : null;
    const { width, height } = canvas;
    const next = line ? `${line.shown}|${line.whole}|${width}|${height}` : "";
    if (next === drawn) return;
    drawn = next;
    canvas.textContent = line?.shown ?? "";
    ctx.clearRect(0, 0, width, height);
    drawLine(ctx, line, width, height, 14 * devicePixelRatio);
  }

  function fit() {
    const { clientWidth: width, clientHeight: height } = root;
    const shape = video.videoWidth ? video.videoWidth / video.videoHeight : width / height;
    const wide = Math.min(width, height * shape);
    const tall = wide / shape;
    canvas.style.width = `${wide}px`;
    canvas.style.height = `${tall}px`;
    canvas.width = Math.round(wide * devicePixelRatio);
    canvas.height = Math.round(tall * devicePixelRatio);
    canvas.style.setProperty("--below", `${(height - tall) / 2 + tall * 0.06}px`);
    drawn = "";
    draw();
  }

  function showTime() {
    const { currentTime, duration } = video;
    const share = duration ? currentTime / duration : 0;
    if (!dragging) seek.value = share;
    seek.style.setProperty("--at", seek.value);
    const now = clock(dragging ? seek.value * duration : currentTime);
    part("time").textContent = `${now} / ${clock(duration)}`;
    seek.setAttribute("aria-valuetext", `${now} of ${clock(duration)}`);
  }

  function frame() {
    draw();
    showTime();
    if (!video.paused) requestAnimationFrame(frame);
  }

  function name(button, text) {
    button.setAttribute("aria-label", text);
    button.title = text;
  }

  function refresh() {
    root.classList.toggle("paused", video.paused);
    root.classList.toggle("fresh", video.paused && (video.ended || video.currentTime === 0) && !dragging);
    root.classList.toggle("muted", video.muted || video.volume === 0);
    root.classList.toggle("captioned", showing);
    root.classList.toggle("full", !!fullscreen());
    name(part("play"), video.paused ? "Play (k)" : "Pause (k)");
    name(part("mute"), video.muted ? "Unmute (m)" : "Mute (m)");
    name(part("full"), fullscreen() ? "Leave full screen (f)" : "Full screen (f)");
    volume.value = video.muted ? 0 : video.volume;
    volume.style.setProperty("--at", volume.value);
    part("speed").textContent = `${video.playbackRate}×`;
    showTime();
    draw();
  }

  function wake() {
    clearTimeout(idle);
    root.classList.add("awake");
    idle = setTimeout(sleep, IDLE_MS);
  }

  function sleep() {
    clearTimeout(idle);
    if (!video.paused && !dragging && !menus.some((m) => m.isOpen())) root.classList.remove("awake");
  }

  function say(text) {
    clearTimeout(noteTimer);
    note.textContent = text;
    note.classList.add("on");
    noteTimer = setTimeout(() => note.classList.remove("on"), 700);
  }

  function toggle() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function jump(seconds) {
    video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + seconds));
    say(`${seconds > 0 ? "+" : "−"}${Math.abs(seconds)} s`);
  }

  function setVolume(value) {
    video.volume = Math.max(0, Math.min(1, value));
    video.muted = video.volume === 0;
  }

  function louder(by) {
    setVolume((video.muted ? 0 : video.volume) + by);
    say(`Volume ${Math.round(video.volume * 100)}%`);
  }

  function setSpeed(value) {
    video.playbackRate = value;
    say(`${value}×`);
  }

  function setCaptions(on) {
    showing = on;
    if (on && track?.mode === "disabled") track.mode = "hidden";
    refresh();
    say(on ? "Captions on" : "Captions off");
  }

  function toggleFull() {
    if (fullscreen()) (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
    else video.webkitEnterFullscreen?.();
  }

  function menu(button, panel, choices) {
    const isOpen = () => !panel.hidden;
    const close = (back) => {
      if (!isOpen()) return;
      panel.hidden = true;
      button.setAttribute("aria-expanded", "false");
      if (back) button.focus();
      wake();
    };
    const open = () => {
      for (const m of menus) m.close();
      const list = panel.querySelector("[role=menu]");
      list.replaceChildren(
        ...choices().map(({ text, chosen, choose }) => {
          const item = document.createElement("button");
          item.setAttribute("role", "menuitemradio");
          item.setAttribute("aria-checked", chosen);
          item.textContent = text;
          item.onclick = () => {
            choose();
            close(true);
          };
          return item;
        }),
      );
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      list.querySelector("[aria-checked=true]")?.focus({ focusVisible: false });
      wake();
    };
    button.onclick = () => (isOpen() ? close(true) : open());
    panel.onkeydown = (event) => {
      const items = [...panel.querySelectorAll("[role=menuitemradio]")];
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (event.key === "Escape") close(true);
      else if (event.key === "Tab") close();
      else if (step) items.at((items.indexOf(document.activeElement) + step) % items.length).focus();
      else if (event.key !== "Enter" && event.key !== " ") return;
      if (step || event.key === "Escape") event.preventDefault();
      event.stopPropagation();
    };
    return { isOpen, close, holds: (target) => panel.contains(target) || button.contains(target) };
  }

  const menus = [];
  menus.push(
    menu(part("speed"), part("speeds"), () =>
      SPEEDS.map((value) => ({
        text: value === 1 ? "Normal" : `${value}×`,
        chosen: video.playbackRate === value,
        choose: () => setSpeed(value),
      })),
    ),
    menu(part("captions"), part("tracks"), () => [
      { text: "Off", chosen: !showing, choose: () => setCaptions(false) },
      { text: label, chosen: showing, choose: () => setCaptions(true) },
    ]),
  );

  part("play").onclick = toggle;
  part("start").onclick = toggle;
  part("back").onclick = () => jump(-10);
  part("forward").onclick = () => jump(10);
  part("full").onclick = toggleFull;
  part("mute").onclick = () => {
    if (video.volume === 0) setVolume(0.5);
    else video.muted = !video.muted;
  };
  volume.oninput = () => setVolume(Number(volume.value));

  seek.oninput = () => {
    if (!dragging) {
      dragging = true;
      resume = !video.paused;
      video.pause();
    }
    video.currentTime = seek.value * (video.duration || 0);
    showTime();
  };
  seek.onchange = () => {
    if (!dragging) return;
    dragging = false;
    if (resume) toggle();
    refresh();
    wake();
  };

  function peekAt(event) {
    if (event.pointerType !== "mouse" || !video.duration) return;
    const box = seek.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    peek.hidden = false;
    peek.querySelector("span").textContent = clock(share * video.duration);
    const half = peek.offsetWidth / 2;
    const x = Math.max(half, Math.min(box.width - half, share * box.width));
    peek.style.left = `${x + box.left - root.getBoundingClientRect().left}px`;
    if (!video.videoWidth) return;
    if (peekVideo.src !== video.src) peekVideo.src = video.src;
    peek.wanted = share * video.duration;
    if (!peekVideo.seeking) peekVideo.currentTime = peek.wanted;
  }
  seek.onpointermove = peekAt;
  seek.onpointerleave = () => (peek.hidden = true);
  peekVideo.onseeked = () => {
    if (!peek.hidden && Math.abs(peekVideo.currentTime - peek.wanted) > 0.5) peekVideo.currentTime = peek.wanted;
  };

  root.addEventListener("pointerdown", (event) => {
    touch = event.pointerType === "touch";
    wasAwake = root.classList.contains("awake");
  });
  root.addEventListener("pointermove", (event) => event.pointerType === "mouse" && wake());
  root.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && sleep());
  root.addEventListener("focusin", wake);
  document.addEventListener("pointerdown", ({ target }) => {
    for (const m of menus) if (!m.holds(target)) m.close();
  });

  function tap(event) {
    const now = performance.now();
    const box = root.getBoundingClientRect();
    const share = (event.clientX - box.left) / box.width;
    const side = share < 0.35 ? -10 : share > 0.65 ? 10 : 0;
    clearTimeout(tapTimer);
    if (side && now - lastTap < DOUBLE_TAP_MS) return jump(side);
    lastTap = now;
    const awake = wasAwake;
    tapTimer = setTimeout(() => {
      if (!awake) wake();
      else if (!video.paused) root.classList.remove("awake");
    }, side ? DOUBLE_TAP_MS : 0);
  }
  video.onclick = (event) => (touch ? tap(event) : toggle());
  video.ondblclick = () => !touch && toggleFull();

  document.addEventListener("keydown", (event) => {
    const { target, key } = event;
    if (!opened() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (target.closest("select, textarea, input:not([type=range])")) return;
    const inside = root.contains(target) || !!fullscreen();
    if (key === " " && target.closest("button, a, summary")) return;
    if (key.startsWith("Arrow") && target === volume) return;
    const keys = {
      " ": toggle,
      k: toggle,
      j: () => jump(-10),
      l: () => jump(10),
      ArrowLeft: () => jump(-5),
      ArrowRight: () => jump(5),
      ArrowUp: inside && (() => louder(0.1)),
      ArrowDown: inside && (() => louder(-0.1)),
      m: () => part("mute").click(),
      c: () => setCaptions(!showing),
      f: toggleFull,
      "<": () => setSpeed(SPEEDS.findLast((s) => s < video.playbackRate) ?? SPEEDS[0]),
      ">": () => setSpeed(SPEEDS.find((s) => s > video.playbackRate) ?? SPEEDS.at(-1)),
    };
    const act = keys[key] || keys[key.toLowerCase()];
    if (!act) return;
    event.preventDefault();
    act();
    wake();
  });

  video.addEventListener("play", () => {
    refresh();
    wake();
    requestAnimationFrame(frame);
  });
  for (const event of ["pause", "ended", "seeked", "volumechange", "ratechange", "durationchange"]) {
    video.addEventListener(event, refresh);
  }
  video.addEventListener("pause", wake);
  video.addEventListener("waiting", () => root.classList.add("waiting"));
  for (const event of ["playing", "seeked", "pause", "emptied"]) {
    video.addEventListener(event, () => root.classList.remove("waiting"));
  }
  video.addEventListener("loadedmetadata", fit);
  video.addEventListener("resize", fit);
  video.addEventListener("webkitbeginfullscreen", () => track && showing && (track.mode = "showing"));
  video.addEventListener("webkitendfullscreen", () => track && (track.mode = "hidden"));
  document.addEventListener("fullscreenchange", refresh);
  document.addEventListener("webkitfullscreenchange", refresh);
  new ResizeObserver(fit).observe(root);
  document.fonts.ready.then(fit);
  document.fonts.addEventListener?.("loadingdone", fit);

  return {
    draw,
    open(url) {
      video.src = url;
      video.hidden = false;
      root.classList.add("open");
      refresh();
      wake();
    },
    use(captions, name) {
      if (track) track.removeEventListener("cuechange", draw);
      track = captions.track;
      label = name;
      track.mode = "hidden";
      track.addEventListener("cuechange", draw);
      draw();
    },
  };
}
