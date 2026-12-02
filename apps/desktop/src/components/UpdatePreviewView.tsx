import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import type { TFunction } from "../i18n/useLocale";
import {
  api,
  errorText,
  PREVIEW_CHANGED,
  PREVIEW_CLOSED,
  type SkillUpdateStatus,
  type UpdatePreview,
} from "../lib/api";
import { DiffView } from "./DiffView";

type Phase = { name: "loading" } | { name: "ready"; preview: UpdatePreview } | { name: "error"; message: string };

/**
 * Downloads a skill's latest version and shows what changed. "Update to this
 * version" installs exactly that download; leaving the page drops it.
 */
export function UpdatePreviewView({
  t,
  status,
  describeError,
  onApplied,
  onFailedElsewhere,
  onCancel,
}: {
  t: TFunction;
  status: SkillUpdateStatus;
  describeError: (error: unknown) => string;
  onApplied: () => void;
  /** Installing failed after the user left this page: the app says so instead. */
  onFailedElsewhere: (message: string) => void;
  onCancel: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ name: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  // The download still waiting on the backend, dropped when the page closes.
  const open = useRef<string | null>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    setPhase({ name: "loading" });
    api
      .previewUpdate(status.libraryPath)
      .then((preview) => {
        if (!live) {
          void api.discardUpdatePreview(preview.id).catch(() => undefined);
          return;
        }
        open.current = preview.id;
        setPhase({ name: "ready", preview });
      })
      .catch((error) => {
        if (live) {
          console.error("preview_skill_update failed", error);
          setPhase({ name: "error", message: describeError(error) });
        }
      });
    return () => {
      live = false;
      if (open.current) {
        void api.discardUpdatePreview(open.current).catch(() => undefined);
        open.current = null;
      }
    };
    // describeError only formats text; a new one must not download again.
  }, [status.libraryPath, attempt]);

  async function apply(preview: UpdatePreview) {
    setApplying(true);
    // Installing uses up the download whether or not it succeeds.
    open.current = null;
    try {
      await api.applyUpdatePreview(preview.id);
      onApplied();
    } catch (error) {
      console.error("apply_update_preview failed", error);
      const reason = errorText(error);
      const message = reason.includes(PREVIEW_CHANGED)
        ? t("preview.changed")
        : reason.includes(PREVIEW_CLOSED)
          ? t("preview.closed")
          : describeError(error);
      if (shown.current) {
        setPhase({ name: "error", message });
      } else {
        onFailedElsewhere(message);
      }
    } finally {
      setApplying(false);
    }
  }

  const ready = phase.name === "ready" ? phase.preview : null;
  return (
    <>
      <div className="page-body narrow">
        {phase.name === "loading" ? (
          <p className="empty-state" role="status">
            {t("preview.loading")}
          </p>
        ) : null}
        {phase.name === "error" ? (
          <div className="empty-state" role="alert">
            <strong>{phase.message}</strong>
            <button type="button" className="button small" onClick={() => setAttempt((count) => count + 1)}>
              <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
              {t("preview.retry")}
            </button>
          </div>
        ) : null}
        {ready ? (
          <DiffView
            t={t}
            changes={ready.changes}
            legend={t("preview.legend")}
            aside={
              <span className="mono small muted">
                {ready.current
                  ? t("preview.versions", { current: ready.current, latest: ready.latest })
                  : t("preview.versionsUnknown", { latest: ready.latest })}
              </span>
            }
          />
        ) : null}
      </div>

      <footer className="page-footer">
        <span className="field-hint">{t("preview.hint")}</span>
        <span className="spacer" />
        <button type="button" className="button ghost" disabled={applying} onClick={onCancel}>
          {t("actions.cancel")}
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!ready || applying}
          onClick={() => ready && void apply(ready)}
        >
          <Download size={15} strokeWidth={2.2} aria-hidden="true" />
          {applying ? t("updates.updating") : t("preview.apply")}
        </button>
      </footer>
    </>
  );
}
