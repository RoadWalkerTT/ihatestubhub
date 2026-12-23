import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { LOCALES } from "@/lib/i18n";
import { usePassCamera } from "@/lib/usePassCamera";
import { useOperations } from "./language";

// Use a ticket-sized mix of characters to catch scanner truncation and layout
// problems. The sample is public, fixed across devices and cannot be a FairPass.
const sample = "READER-CHECK." + "AbcDEFGHIJKLMnopqrstuvwxyz0123456789-_.".repeat(10);

export function DeviceCheck() {
  const { t } = useOperations();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        {t.checkDevice}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="reader-check-title"
        className="work-check"
        onClose={() => setOpen(false)}
      >
        <div className="work-card">
          <div className="work-row">
            <h2 id="reader-check-title">{t.checkDevice}</h2>
            <button type="button" onClick={() => dialog.current?.close()}>
              {t.checkClose}
            </button>
          </div>
          {open && <ReaderTest />}
        </div>
      </dialog>
    </>
  );
}

function ReaderTest() {
  const { locale, t } = useOperations();
  const labels = LOCALES[locale];
  const [image, setImage] = useState("");
  const [camera, setCamera] = useState(false);
  const [result, setResult] = useState<"cameraMatched" | "readerMatched" | "checkFailed" | "cameraHelp" | "denied">();
  const input = useRef<HTMLInputElement>(null);
  const videoRef = usePassCamera({
    active: camera,
    mode: "check",
    onRead: (value) => {
      setCamera(false);
      setResult(value === sample ? "cameraMatched" : "checkFailed");
    },
    onError: reason => {
      setCamera(false);
      setResult(reason === "denied" ? "denied" : "cameraHelp");
    }
  });
  useEffect(() => {
    void QRCode.toDataURL(sample, { width: 640, margin: 4 })
      .then(setImage)
      .catch(() => setImage("error"));
  }, []);
  const passed = result === "cameraMatched" || result === "readerMatched";

  return (
    <>
      <p>{t.checkHint}</p>
      <div className="work-check-grid">
        <div className="work-check-tools">
          <h3>{t.checkCamera}</h3>
          {camera && <video ref={videoRef} playsInline muted />}
          <button
            type="button"
            className="work-primary"
            onClick={() => {
              if (input.current) input.current.value = "";
              setResult(undefined);
              setCamera(!camera);
            }}
          >
            {camera ? labels.stopCameraBtn : labels.startCameraBtn}
          </button>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const field = input.current;
              if (!field || camera) return;
              const matches = field.value === sample;
              field.value = "";
              setResult(matches ? "readerMatched" : "checkFailed");
              field.focus();
            }}
          >
            <h3>{t.checkReader}</h3>
            <p>{t.readerHint}</p>
            <input
              ref={input}
              aria-label={t.readerField}
              placeholder={t.readerField}
              required
              disabled={camera}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="none"
              onInput={() => setResult(undefined)}
            />
            <button type="submit" disabled={camera}>
              {t.checkInput}
            </button>
          </form>
          {result && (
            <p className={passed ? "work-success" : "work-error"} role={passed ? "status" : "alert"}>
              {result === "denied" ? labels.cameraUnavailable : t[result]}
            </p>
          )}
        </div>
        <figure>
          {image === "error" ? (
            <p role="alert">{t.failed}</p>
          ) : (
            image && (
              <>
                <img width="280" height="280" src={image} alt={t.sampleCode} />
                <figcaption>
                  <a href={image} download="scanner-test.png">
                    {t.downloadSample}
                  </a>
                </figcaption>
              </>
            )
          )}
        </figure>
      </div>
    </>
  );
}
