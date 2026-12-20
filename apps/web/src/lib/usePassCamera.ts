import { useEffect, useRef } from "react";
import { createPassReader } from "./passReader";

interface CameraOptions {
  active: boolean;
  scope?: string;
  mode: "pass" | "check";
  onRead: (value: string) => void;
  onError: () => void;
}

export function usePassCamera({ active, scope, mode, onRead, onError }: CameraOptions) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const callbacks = useRef({ onRead, onError });
  useEffect(() => {
    callbacks.current = { onRead, onError };
  });

  // Attach the stream only after React has mounted the video. Stop late permission
  // grants as well as active streams when leaving the scanner or switching events.
  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return;
    let cancelled = false;
    let stream: MediaStream | undefined;
    let frame = 0;
    const stop = () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
    if (!navigator.mediaDevices?.getUserMedia) {
      callbacks.current.onError();
      return;
    }
    void (async () => {
      const read = await createPassReader(video, mode);
      if (cancelled) return;
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      if (cancelled) return stop();
      video.srcObject = stream;
      await video.play();
      let nextScan = 0;
      async function scan(timestamp: number) {
        if (cancelled) return;
        if (timestamp >= nextScan) {
          nextScan = timestamp + 150;
          try {
            const token = await read();
            if (cancelled) return;
            if (token) {
              stop();
              callbacks.current.onRead(token);
              return;
            }
          } catch {
            // Frames can be unavailable while the camera adjusts.
          }
        }
        if (!cancelled) frame = requestAnimationFrame(scan);
      }
      if (!cancelled) frame = requestAnimationFrame(scan);
    })().catch(() => {
      if (cancelled) return;
      stop();
      callbacks.current.onError();
    });
    return stop;
  }, [active, mode, scope]);

  return videoRef;
}
