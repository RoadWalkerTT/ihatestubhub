// Reuse the canvas and decoder for the lifetime of a scanner session.
export async function createPassReader(video: HTMLVideoElement, mode: "pass" | "check" = "pass") {
  // Practice mode compares the decoded value to a fixed, non-ticket sample.
  const accept = (value: string) => mode === "check" || value.startsWith("FP1.");
  const Detector = (window as typeof window & {
    BarcodeDetector?: new (opts: { formats: string[] }) => {
      detect: (video: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
    };
  }).BarcodeDetector;
  if (Detector) {
    try {
      const detector = new Detector({ formats: ["qr_code"] });
      let fallback: (() => string | undefined) | undefined;
      return async () => {
        if (fallback) return fallback();
        try {
          const codes = await detector.detect(video);
          return codes.find((code) => accept(code.rawValue))?.rawValue;
        } catch {
          // Some mobile browsers accept the QR configuration but reject
          // video frames. Keep the stream and switch once for this session.
          fallback = await canvasReader(video, accept);
          return fallback();
        }
      };
    } catch {
      // Some native implementations do not support QR codes.
    }
  }
  return canvasReader(video, accept);
}

async function canvasReader(video: HTMLVideoElement, accept: (value: string) => boolean) {
  const { default: decode } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error();
  return () => {
    if (!video.videoWidth || !video.videoHeight) return;
    const ratio = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * ratio);
    const height = Math.round(video.videoHeight * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.drawImage(video, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    const code = decode(frame.data, width, height, { inversionAttempts: "dontInvert" });
    return code && accept(code.data) ? code.data : undefined;
  };
}
