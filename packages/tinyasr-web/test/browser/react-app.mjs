import { createElement as h, StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { addMic } from "/dist/index.js";
import { useDictation } from "../../dist/react.js";

function App({ lang }) {
  const dictation = useDictation({ lang });
  const [note, setNote] = useState("Hello ");
  const box = useRef(null);
  window.dictation = dictation;
  window.note = note;
  useEffect(() => {
    const mic = addMic(box.current);
    window.mic = mic;
    return () => mic.remove();
  }, []);
  return h(
    "div",
    null,
    h("button", { id: "toggle", onClick: () => dictation.toggle() }, dictation.listening ? "Stop" : "Start"),
    h("p", { id: "said" }, dictation.text),
    h("textarea", { ref: box, value: note, onChange: (e) => setNote(e.target.value) }),
  );
}

window.mountApp = (lang = "en") => {
  const root = document.createElement("div");
  document.body.prepend(root);
  createRoot(root).render(h(StrictMode, null, h(App, { lang })));
};
