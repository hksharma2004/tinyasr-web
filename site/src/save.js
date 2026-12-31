import {
  BlobSource,
  BufferTarget,
  Conversion,
  EncodedPacketSink,
  getFirstEncodableVideoCodec,
  Input,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  QUALITY_HIGH,
  StreamTarget,
  WEBM,
  WebMOutputFormat,
} from "mediabunny";
import { drawLine, lineAt } from "./line.js";
import { SAVED } from "./offline.js";

const CODECS = ["avc", "vp9", "av1", "hevc", "vp8"];

const open = (file) => new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });

async function place() {
  try {
    const folder = await navigator.storage.getDirectory();
    const handle = await folder.getFileHandle(SAVED, { create: true });
    const target = new StreamTarget(await handle.createWritable(), { chunked: true });
    return { target, result: () => handle.getFile() };
  } catch {
    const target = new BufferTarget();
    return { target, result: () => new Blob([target.buffer]) };
  }
}

async function frameRate(track) {
  let longest = 0;
  for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
    longest = Math.max(longest, packet.duration);
  }
  if (longest < 0.1) return undefined;
  const { averagePacketRate } = await track.computePacketStats();
  return Math.min(60, Math.max(30, Math.round(averagePacketRate)));
}

async function outputSize(track) {
  const width = await track.getDisplayWidth();
  const height = await track.getDisplayHeight();
  for (const longest of [Infinity, 1920, 1280]) {
    const scale = Math.min(1, longest / Math.max(width, height));
    const size = { width: Math.floor((width * scale) / 2) * 2, height: Math.floor((height * scale) / 2) * 2 };
    const codec = await getFirstEncodableVideoCodec(CODECS, { ...size, quality: QUALITY_HIGH });
    if (codec) return { ...size, codec };
  }
  throw new Error("This browser can't save videos. Try the latest Chrome, Edge or Safari.");
}

export async function saveVideo(file, cues, { signal, onProgress }) {
  const input = open(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error("This browser can't read the picture in this video.");
    const { width, height, codec } = await outputSize(track);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false });
    const rate = await frameRate(track);
    signal.throwIfAborted();

    const { target, result } = await place();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat(), target }),
      tracks: "primary",
      showWarnings: false,
      video: {
        width,
        height,
        fit: "contain",
        codec,
        quality: QUALITY_HIGH,
        frameRate: rate,
        forceTranscode: true,
        allowTransformationMetadata: false,
        process(frame) {
          frame.draw(ctx, 0, 0, width, height);
          drawLine(ctx, lineAt(cues, frame.timestamp + frame.duration / 2), width, height);
          return canvas;
        },
      },
    });
    if (conversion.discardedTracks.length || !conversion.isValid) {
      throw new Error("This browser can't copy the sound of this video. Try Chrome or Edge.");
    }
    conversion.onProgress = onProgress;
    const stop = () => conversion.cancel();
    signal.addEventListener("abort", stop, { once: true });
    try {
      signal.throwIfAborted();
      await conversion.execute();
    } finally {
      signal.removeEventListener("abort", stop);
    }
    return new Blob([await result()], { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}

export async function soundOf(file, { longest, needed }) {
  const input = open(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    if (!needed || (await input.computeDuration()) > longest) return undefined;
    const web = ["opus", "vorbis"].includes(await track.getCodec());
    const target = new BufferTarget();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: web ? new WebMOutputFormat() : new Mp4OutputFormat(), target }),
      tracks: "primary",
      showWarnings: false,
      video: { discard: true },
    });
    if (!conversion.isValid) return undefined;
    await conversion.execute();
    return new Blob([target.buffer]);
  } catch {
    return undefined;
  } finally {
    input.dispose();
  }
}
