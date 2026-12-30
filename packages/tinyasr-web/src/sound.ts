import { TinyAsrError } from "./errors.js";

const WAIT_MS = 2000;
export const PLAYLIST = /mpegurl|dash\+xml/i;

export interface Sound {
  stream: MediaStream;
  context: AudioContext;
  release(): void;
}

type Capturable = HTMLMediaElement & {
  captureStream?(): MediaStream;
  mozCaptureStream?(): MediaStream;
};

const unavailable = (why: string, cause?: unknown) => new TinyAsrError("audio-unavailable", why, { cause });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let shared: AudioContext | null = null;
let users = 0;
const routes = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

function borrow(): AudioContext {
  shared ??= new AudioContext();
  users++;
  shared.resume().catch(() => {});
  return shared;
}

function giveBack(): void {
  users--;
  if (!users) shared?.suspend().catch(() => {});
}

export async function elementSound(media: Capturable): Promise<Sound> {
  const context = borrow();
  try {
    const { stream, release } = await open(media, context);
    return {
      stream,
      context,
      release() {
        release?.();
        giveBack();
      },
    };
  } catch (err) {
    giveBack();
    throw err;
  }
}

async function open(media: Capturable, context: AudioContext): Promise<{ stream: MediaStream; release?: () => void }> {
  if (media.srcObject instanceof MediaStream) {
    if (!media.srcObject.getAudioTracks().length) throw unavailable("This stream has no sound.");
    return { stream: media.srcObject };
  }
  const { origin, protocol } = new URL(media.currentSrc, document.baseURI);
  if (/^https?:$/.test(protocol) && origin !== location.origin && media.crossOrigin === null) {
    throw unavailable(
      `The sound comes from ${origin}, which this page may not read. ` +
        'Add crossorigin="anonymous" to the element and allow this site with CORS headers there.',
    );
  }
  const capture = media.captureStream ?? media.mozCaptureStream;
  if (!capture) return reroute(media, context);

  let stream: MediaStream;
  try {
    stream = capture.call(media);
  } catch (cause) {
    throw unavailable("The browser does not allow reading this element's sound. Is it protected?", cause);
  }
  if (!stream.getAudioTracks().length) {
    await Promise.race([new Promise((resolve) => stream.addEventListener("addtrack", resolve)), pause(WAIT_MS)]);
  }
  if (!stream.getAudioTracks().length) throw unavailable("This element has no sound.");
  return {
    stream: new MediaStream(stream.getAudioTracks()),
    release: () => stream.getTracks().forEach((track) => track.stop()),
  };
}

async function reroute(media: HTMLMediaElement, context: AudioContext) {
  const source = routes.get(media) ?? (await takeOver(media, context));
  const output = context.createMediaStreamDestination();
  source.connect(output);
  return { stream: output.stream, release: () => source.disconnect(output) };
}

async function isStream(media: HTMLMediaElement): Promise<boolean> {
  if (media.srcObject || /\.(m3u8|mpd)$/i.test(new URL(media.currentSrc, document.baseURI).pathname)) return true;
  const stop = new AbortController();
  try {
    const { headers } = await fetch(media.currentSrc, { signal: stop.signal });
    return PLAYLIST.test(headers.get("content-type") ?? "");
  } catch {
    return media.currentSrc.startsWith("blob:");
  } finally {
    stop.abort();
  }
}

async function takeOver(media: HTMLMediaElement, context: AudioContext): Promise<MediaElementAudioSourceNode> {
  if (await isStream(media)) {
    throw unavailable("This browser does not let captions hear a stream. Pass its sound as a file with the audio option.");
  }
  await Promise.race([context.resume(), pause(WAIT_MS)]);
  if (context.state !== "running") {
    throw unavailable("This browser needs a click on the page before captions can hear the sound.");
  }
  let source: MediaElementAudioSourceNode;
  try {
    source = context.createMediaElementSource(media);
  } catch (cause) {
    throw unavailable("Another script on this page already uses this element's sound.", cause);
  }
  users++;
  source.connect(context.destination);
  const resume = () => {
    if (context.state !== "running") context.resume().catch(() => {});
  };
  context.addEventListener("statechange", resume);
  media.addEventListener("play", resume);
  routes.set(media, source);
  return source;
}
