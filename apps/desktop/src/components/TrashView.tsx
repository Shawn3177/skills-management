import { useEffect, useMemo, useState } from "react";
import { GitCompareArrows, RotateCcw, Search } from "lucide-react";
import type { TFunction } from "../i18n/useLocale";
import { api, type FileChange, type TrashItem, type TrashReason } from "../lib/api";
import { allTools } from "../lib/skills";
import { DiffView } from "./DiffView";
import { SkillTile } from "./ui";

/** How a restore went: "confirm" when something now sits in its place. */
export type RestoreOutcome = "done" | "confirm" | "failed";

const reasonLabel: Record<
  TrashReason,
  | "trash.reasonRemoved"
  | "trash.reasonProgram"
  | "trash.reasonUpdated"
  | "trash.reasonRestored"
  | "trash.reasonReplaced"
  | "trash.reasonUnknown"
> = {
  removed: "trash.reasonRemoved",
  program: "trash.reasonProgram",
  updated: "trash.reasonUpdated",
  restored: "trash.reasonRestored",
  replaced: "trash.reasonReplaced",
  // Never listed: a tool's copy comes back by enabling the skill again.
  disabled: "trash.reasonUnknown",
  "tool-disabled": "trash.reasonUnknown",
  unknown: "trash.reasonUnknown",
};

export function toolLabel(targetId: string | null): string {
  return allTools.find((tool) => tool.id === targetId)?.name ?? targetId ?? "";
}

function trashedTime(locale: string, ms: number): string {
  const date = new Date(ms);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString(locale, {
    year: thisYear ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Everything in the trash that can go back where it came from, newest first. */
export function TrashView({
  t,
  locale,
  describeError,
  onRestore,
  onCompare,
}: {
  t: TFunction;
  locale: string;
  describeError: (error: unknown) => string;
  onRestore: (item: TrashItem, replaceCurrent: boolean) => Promise<RestoreOutcome>;
  onCompare: (item: TrashItem) => void;
}) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  async function load() {
    try {
      setItems(await api.listTrash());
      setLoadError(null);
    } catch (error) {
      console.error("list_trash failed", error);
      setLoadError(describeError(error));
    }
  }

  useEffect(() => {
    void load();
    // Loads once per visit; describeError only formats text.
  }, []);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (items ?? []).filter(
      (item) => !needle || item.name.toLowerCase().includes(needle) || item.folder.toLowerCase().includes(needle),
    );
  }, [items, filter]);

  async function restore(item: TrashItem, replaceCurrent: boolean) {
    if (item.occupied && !replaceCurrent) {
      setConfirming(item.id);
      return;
    }
    setWorking(item.id);
    const outcome = await onRestore(item, replaceCurrent);
    setWorking(null);
    setConfirming(outcome === "confirm" ? item.id : null);
    await load();
  }

  if (loadError) {
    return (
      <div className="page-body narrow">
        <p className="empty-state" role="alert">
          {loadError}
        </p>
      </div>
    );
  }

  return (
    <div className="page-body narrow">
      <section className="panel" aria-labelledby="trash-heading">
        <div className="panel-head">
          <h2 id="trash-heading" aria-live="polite">
            {items === null ? t("trash.loading") : t("trash.count", { count: items.length })}
          </h2>
          {items && items.length > 0 ? (
            <label className="search-field small">
              <Search size={14} strokeWidth={2} aria-hidden="true" />
              <input
                type="search"
                aria-label={t("trash.search")}
                placeholder={t("trash.search")}
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
            </label>
          ) : null}
        </div>

        {items === null ? null : items.length === 0 ? (
          <p className="field-hint">{t("trash.empty")}</p>
        ) : shown.length === 0 ? (
          <p className="field-hint">{t("trash.noMatch")}</p>
        ) : (
          <ul className="update-list">
            {shown.map((item) => (
              <TrashRow
                key={item.id}
                t={t}
                locale={locale}
                item={item}
                confirming={confirming === item.id}
                working={working === item.id}
                busy={working !== null}
                onRestore={(replace) => void restore(item, replace)}
                onCancel={() => setConfirming(null)}
                onCompare={() => onCompare(item)}
              />
            ))}
          </ul>
        )}
        <p className="field-hint">{t("trash.hint")}</p>
      </section>
    </div>
  );
}

function TrashRow({
  t,
  locale,
  item,
  confirming,
  working,
  busy,
  onRestore,
  onCancel,
  onCompare,
}: {
  t: TFunction;
  locale: string;
  item: TrashItem;
  confirming: boolean;
  working: boolean;
  busy: boolean;
  onRestore: (replaceCurrent: boolean) => void;
  onCancel: () => void;
  onCompare: () => void;
}) {
  const library = item.kind === "library";
  const place = library ? t("trash.fromLibrary") : toolLabel(item.targetId);
  const meta = [place, t(reasonLabel[item.reason]), trashedTime(locale, item.trashedAt), item.version]
    .filter(Boolean)
    .join(" · ");
  const blocked =
    item.blocked === "program"
      ? t("trash.blockedProgram")
      : item.blocked === "occupied"
        ? t("trash.blockedOccupied", { tool: toolLabel(item.targetId) })
        : null;

  return (
    <li className="update-row trash-row">
      <SkillTile name={item.name} muted={blocked !== null} />
      <span className="update-main">
        <strong>{item.name}</strong>
        <span className="small muted">{meta}</span>
      </span>
      {blocked ? (
        <span className="muted small">{blocked}</span>
      ) : confirming ? (
        <span className="confirm-group trash-confirm" role="group" aria-label={t("trash.restoreFor", { skill: item.name })}>
          <span className="small warning-text">
            {library
              ? t("trash.confirmLibrary", { skill: item.name })
              : t("trash.confirmTool", { skill: item.name, tool: toolLabel(item.targetId) })}
          </span>
          <button type="button" className="button small" disabled={busy} onClick={onCancel}>
            {t("actions.cancel")}
          </button>
          <button type="button" className="button small primary" disabled={busy} onClick={() => onRestore(true)}>
            {working ? t("trash.restoring") : t("trash.confirm")}
          </button>
        </span>
      ) : (
        <span className="confirm-group">
          {library && item.occupied ? (
            <button
              type="button"
              className="button small"
              disabled={busy}
              aria-label={t("trash.compareFor", { skill: item.name })}
              onClick={onCompare}
            >
              <GitCompareArrows size={13} strokeWidth={2} aria-hidden="true" />
              {t("trash.compare")}
            </button>
          ) : null}
          <button
            type="button"
            className="button small"
            disabled={busy}
            aria-label={t("trash.restoreFor", { skill: item.name })}
            onClick={() => onRestore(false)}
          >
            <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
            {working ? t("trash.restoring") : t("trash.restore")}
          </button>
        </span>
      )}
    </li>
  );
}

/** An old library version in the trash next to the current one. */
export function TrashCompareView({
  t,
  locale,
  item,
  describeError,
  onRestore,
}: {
  t: TFunction;
  locale: string;
  item: TrashItem;
  describeError: (error: unknown) => string;
  onRestore: (item: TrashItem, replaceCurrent: boolean) => Promise<RestoreOutcome>;
}) {
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .compareTrash(item.id)
      .then((found) => live && setChanges(found))
      .catch((error) => {
        console.error("compare_trash_entry failed", error);
        if (live) {
          setLoadError(describeError(error));
        }
      });
    return () => {
      live = false;
    };
    // describeError only formats text.
  }, [item.id]);

  async function restore() {
    setWorking(true);
    await onRestore(item, true);
    setWorking(false);
  }

  const which = [item.version ? t("trash.compareVersion", { version: item.version }) : null, trashedTime(locale, item.trashedAt)]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <div className="page-body narrow">
        {loadError ? (
          <p className="empty-state" role="alert">
            {loadError}
          </p>
        ) : changes === null ? (
          <p className="empty-state" role="status">
            {t("diff.loading")}
          </p>
        ) : (
          <DiffView
            t={t}
            changes={changes}
            legend={t("trash.compareLegend")}
            aside={<span className="mono small muted">{which}</span>}
          />
        )}
      </div>

      <footer className="page-footer">
        <span className="field-hint">{t("trash.restoreThisConfirm")}</span>
        <span className="spacer" />
        {confirming ? (
          <>
            <button type="button" className="button ghost" disabled={working} onClick={() => setConfirming(false)}>
              {t("actions.cancel")}
            </button>
            <button type="button" className="button primary" disabled={working} onClick={() => void restore()}>
              <RotateCcw size={15} strokeWidth={2.2} aria-hidden="true" />
              {working ? t("trash.restoring") : t("trash.confirm")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={loadError !== null || item.blocked !== null}
            onClick={() => setConfirming(true)}
          >
            <RotateCcw size={15} strokeWidth={2.2} aria-hidden="true" />
            {t("trash.restoreThis")}
          </button>
        )}
      </footer>
    </>
  );
}
