import { useCallback, useEffect, useRef, useState } from "react";
import { Heard } from "./heard.js";
import {
  createRecognizer,
  type Progress,
  type Recognizer,
  type RecognizerModel,
  type RecognizerState,
  type StartOptions,
} from "./index.js";

export interface DictationOptions {
  lang?: string;
  instant?: boolean;
  onProgress?: (p: Progress) => void;
}

export interface Dictation {
  text: string;
  final: string;
  interim: string;
  state: RecognizerState;
  listening: boolean;
  model: RecognizerModel | null;
  error: Error | null;
  start(options?: StartOptions): Promise<void>;
  stop(): Promise<void>;
  toggle(): Promise<void>;
  reset(): void;
}

export function useDictation(options: DictationOptions = {}): Dictation {
  const { lang = "en", instant = true } = options;
  const [heard] = useState(() => new Heard());
  const [words, setWords] = useState({ final: "", interim: "" });
  const [state, setState] = useState<RecognizerState>("idle");
  const [model, setModel] = useState<RecognizerModel | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const recognizer = useRef<Promise<Recognizer> | null>(null);
  const progress = useRef(options.onProgress);
  const current = useRef(state);
  const wanted = useRef(false);
  progress.current = options.onProgress;
  current.current = state;

  const sync = useCallback(() => setWords({ final: heard.final, interim: heard.text.slice(heard.final.length) }), [heard]);

  useEffect(
    () => () => {
      const mine = recognizer.current;
      recognizer.current = null;
      wanted.current = false;
      void mine?.then((r) => r.stop()).catch(() => {});
    },
    [lang, instant],
  );

  const get = useCallback(() => {
    if (recognizer.current) return recognizer.current;
    const onProgress = (p: Progress) => progress.current?.(p);
    const mine: Promise<Recognizer> = createRecognizer({ lang, instant, onProgress }).then(
      (r) => {
        const live = () => recognizer.current === mine;
        r.on("partial", (w) => {
          if (!live()) return;
          heard.setDraft(w);
          sync();
        });
        r.on("final", (w) => {
          if (!live()) return;
          heard.addFinal(w);
          sync();
        });
        r.on("state", (s) => live() && setState(s));
        r.on("upgrade", (m) => live() && setModel(m));
        r.on("error", (err) => live() && setError(err));
        if (live()) setModel(r.model);
        return r;
      },
      (err) => {
        if (recognizer.current === mine) recognizer.current = null;
        throw err;
      },
    );
    recognizer.current = mine;
    return mine;
  }, [lang, instant, heard, sync]);

  const start = useCallback(
    async (startOptions?: StartOptions) => {
      if (current.current !== "idle") return;
      wanted.current = true;
      current.current = "starting";
      setError(null);
      setState("starting");
      try {
        const r = await get();
        if (wanted.current && r.state === "idle") await r.start(startOptions);
      } catch (err) {
        setError(err as Error);
        setState("idle");
      }
      if (!wanted.current) setState("idle");
    },
    [get],
  );

  const stop = useCallback(async () => {
    wanted.current = false;
    const r = await recognizer.current?.catch(() => null);
    if (r) await r.stop();
    if (heard.draft) {
      heard.setDraft([]);
      sync();
    }
    setState("idle");
  }, [heard, sync]);

  const toggle = useCallback(() => (current.current === "idle" ? start() : stop()), [start, stop]);

  const reset = useCallback(() => {
    heard.clear();
    sync();
  }, [heard, sync]);

  return {
    text: words.final + words.interim,
    final: words.final,
    interim: words.interim,
    state,
    listening: state === "listening",
    model,
    error,
    start,
    stop,
    toggle,
    reset,
  };
}
