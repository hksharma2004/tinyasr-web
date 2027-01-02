import { Heard } from "./heard.js";
import { resolveLanguage } from "./languages.js";
import { prepare, type Progress } from "./preload.js";
import { Recognizer, type RecognizerModel, type RecognizerState } from "./recognizer.js";

export interface MicOptions {
  lang?: string;
  instant?: boolean;
  button?: HTMLButtonElement;
  onProgress?: (p: Progress) => void;
  onError?: (err: Error) => void;
}

export interface Mic {
  readonly button: HTMLButtonElement;
  readonly state: RecognizerState;
  readonly model: RecognizerModel | null;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): void;
}

type Field = HTMLInputElement | HTMLTextAreaElement;

const ICON =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

const STYLE = `:where(.tinyasr-mic){display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:2.25rem;height:2.25rem;padding:0;border:1px solid #d4d4d4;border-radius:50%;background:#fff;color:#1a1a1a;font-size:1.1rem;cursor:pointer;vertical-align:middle;transition:background .15s,color .15s}
:where(.tinyasr-mic[data-state="starting"]){opacity:.6;cursor:progress}
:where(.tinyasr-mic[data-state="listening"]){background:#ff6b0a;border-color:#ff6b0a;color:#fff;animation:tinyasr-mic 1.4s ease-in-out infinite}
@keyframes tinyasr-mic{50%{box-shadow:0 0 0 .35rem rgb(255 107 10 / .25)}}
@media (prefers-reduced-motion:reduce){:where(.tinyasr-mic){animation:none!important}}`;

function addStyle(): void {
  if (document.querySelector("style[data-tinyasr-mic]")) return;
  const style = document.createElement("style");
  style.dataset.tinyasrMic = "";
  style.textContent = STYLE;
  document.head.append(style);
}

function setValue(field: Field, value: string): void {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
}

export function addMic(field: Field, options: MicOptions = {}): Mic {
  const { lang = "en", instant = true, onProgress, onError } = options;
  resolveLanguage(lang);
  const own = !!options.button;
  const button = options.button ?? document.createElement("button");
  if (!own) {
    button.type = "button";
    button.className = "tinyasr-mic";
    button.innerHTML = ICON;
    addStyle();
    field.after(button);
  }

  const heard = new Heard();
  let recognizer: Promise<Recognizer> | null = null;
  let state: RecognizerState = "idle";
  let model: RecognizerModel | null = null;
  let wanted = false;
  let placed = document.activeElement === field;
  let writing = false;
  let before = "";
  let after = "";

  const show = (next: RecognizerState) => {
    state = next;
    button.dataset.state = next;
    button.ariaPressed = String(next === "starting" || next === "listening");
    if (!own) button.ariaLabel = next === "idle" ? "Start dictation" : "Stop dictation";
  };
  const fail = (err: Error) => (onError ? onError(err) : console.warn("tinyasr-web:", err));

  const anchor = () => {
    const { value } = field;
    const start = placed ? (field.selectionStart ?? value.length) : value.length;
    const end = placed ? (field.selectionEnd ?? start) : value.length;
    before = value.slice(0, start);
    after = value.slice(end);
    heard.clear();
  };

  const write = () => {
    const spoken = heard.text;
    const gap = spoken && before && !/\s$/.test(before) ? " " : "";
    const tail = spoken && after && !/^\s/.test(after) ? " " : "";
    const caret = before.length + gap.length + spoken.length;
    writing = true;
    setValue(field, before + gap + spoken + tail + after);
    try {
      field.setSelectionRange(caret, caret);
      placed = true;
    } catch {}
    field.dispatchEvent(new Event("input", { bubbles: true }));
    writing = false;
  };

  const typed = () => {
    if (!writing && state === "listening") anchor();
  };
  const focused = () => (placed = true);
  field.addEventListener("input", typed);
  field.addEventListener("focus", focused);

  const recognize = () =>
    (recognizer ??= (async () => {
      const spark = await prepare(lang, { instant, ...(onProgress && { onProgress }) });
      const r = new Recognizer(lang, 0, spark, onProgress);
      model = button.dataset.model = r.model;
      r.on("partial", (words) => {
        heard.setDraft(words);
        write();
      });
      r.on("final", (words) => {
        heard.addFinal(words);
        write();
      });
      r.on("state", (next) => {
        if (next !== "idle") return show(next);
        if (state === "stopping") return;
        wanted = false;
        show("idle");
      });
      r.on("upgrade", (next) => (model = button.dataset.model = next));
      r.on("error", fail);
      return r;
    })().catch((err) => {
      recognizer = null;
      throw err;
    }));

  const start = async () => {
    if (state !== "idle") return;
    wanted = true;
    anchor();
    show("starting");
    try {
      const r = await recognize();
      if (wanted) await r.start();
    } catch (err) {
      fail(err as Error);
    }
    if (!wanted || (state as RecognizerState) === "starting") show("idle");
  };

  const stop = async () => {
    wanted = false;
    const r = await recognizer?.catch(() => null);
    if (r && r.state !== "idle") {
      show("stopping");
      await r.stop();
    }
    if (heard.draft) {
      heard.setDraft([]);
      write();
    }
    show("idle");
  };

  const click = () => void (state === "idle" ? start() : stop());
  button.addEventListener("click", click);
  show("idle");

  return {
    button,
    get state() {
      return state;
    },
    get model() {
      return model;
    },
    start,
    stop,
    remove() {
      void stop();
      button.removeEventListener("click", click);
      field.removeEventListener("input", typed);
      field.removeEventListener("focus", focused);
      if (!own) button.remove();
    },
  };
}
