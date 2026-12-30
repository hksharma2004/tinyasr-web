export type TinyAsrErrorCode =
  | "unsupported-language"
  | "offline"
  | "download-failed"
  | "checksum-mismatch"
  | "decode-failed"
  | "engine-failed"
  | "audio-unavailable"
  | "microphone-denied"
  | "microphone-unavailable"
  | "microphone-lost";

export class TinyAsrError extends Error {
  override readonly name = "TinyAsrError";
  constructor(
    readonly code: TinyAsrErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
