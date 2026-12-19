// Reuse the canvas and decoder for the lifetime of a scanner session.
export async function createPassReader(video: HTMLVideoElement) {
  const Detector = (window as typeof window & {
    BarcodeDetector?: new (opts: { formats: string[] }) => {
      detect: (video: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
    };
  }).BarcodeDetector;
  if (Detector) {
    try {
      const detector = new Detector({ formats: ["qr_code"] });
      return async () => {
        const codes = await detector.detect(video);
        return codes.find((code) => code.rawValue.startsWith("FP1."))?.rawValue;
      };
    } catch {
      // Some native implementations do not support QR codes.
    }
  }

  const { default: decode } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error();
  return async () => {
    if (!video.videoWidth || !video.videoHeight) return;
    const ratio = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * ratio);
    const height = Math.round(video.videoHeight * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.drawImage(video, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    const code = decode(frame.data, width, height, { inversionAttempts: "dontInvert" });
    return code?.data.startsWith("FP1.") ? code.data : undefined;
  };
}
