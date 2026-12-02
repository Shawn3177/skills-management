import { ChevronRight, ExternalLink, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TFunction } from "../i18n/useLocale";
import { api, errorText, type MarketAudit, type MarketPreview, type MarketSkill } from "../lib/api";
import { folderName, githubSource, parseGithubLocation, type SkillRecord } from "../lib/skills";
import { skillBody } from "./DetailView";

type Board = "all" | "trending";

/** Shown files before "and N more". */
const FILES_SHOWN = 40;

/**
 * Whether a skill is already in the shared library: from the same repository
 * ("in-library"), or a same-named skill from somewhere else ("name-taken";
 * adding it would put two skills of one name in each tool).
 */
export function libraryState(skill: MarketSkill, library: SkillRecord[]): "in-library" | "name-taken" | null {
  const names = new Set([skill.name.toLowerCase(), skill.skillId.toLowerCase()]);
  const same = library.filter(
    (record) => names.has(record.name.toLowerCase()) || names.has(folderName(record.sourcePath).toLowerCase()),
  );
  if (same.length === 0) {
    return null;
  }
  const repository = skill.source.toLowerCase();
  const fromHere = same.some((record) => {
    const location = parseGithubLocation(githubSource(record) ?? "");
    return location !== null && `${location.owner}/${location.repo}`.toLowerCase() === repository;
  });
  return fromHere ? "in-library" : "name-taken";
}

/** Another picked skill shares this one's name: only one of them can be added. */
function namePicked(skill: MarketSkill, selected: Map<string, MarketSkill>): boolean {
  const names = new Set([skill.name.toLowerCase(), skill.skillId.toLowerCase()]);
  return [...selected.values()].some(
    (other) =>
      other.id !== skill.id && (names.has(other.name.toLowerCase()) || names.has(other.skillId.toLowerCase())),
  );
}

type RowState = ReturnType<typeof libraryState> | "name-picked";

/**
 * Whether the scans clear a skill: "risky" when a scanner failed it or rated
 * it high or critical risk, "unknown" when there are no scans or one gave no
 * clear pass or warning, else "ok".
 */
export function scanVerdict(audits: MarketAudit[]): "risky" | "unknown" | "ok" {
  if (audits.some((audit) => audit.status === "fail" || audit.riskLevel === "HIGH" || audit.riskLevel === "CRITICAL")) {
    return "risky";
  }
  if (audits.length === 0 || audits.some((audit) => audit.status !== "pass" && audit.status !== "warn")) {
    return "unknown";
  }
  return "ok";
}

/** The backend's `market:` error codes in the user's language. */
export function marketErrorText(error: unknown, t: TFunction): string {
  const text = errorText(error);
  switch (text.split(" ", 1)[0]) {
    case "market:offline":
      return t("market.error.offline");
    case "market:rate-limited":
      return t("market.error.rateLimited");
    case "market:unavailable":
      return t("market.error.unavailable");
    case "market:not-found":
      return t("market.error.notFound");
    case "market:board-unreadable":
      return t("market.error.boardUnreadable");
    default:
      return text;
  }
}

export function skillsShUrl(skill: MarketSkill): string {
  return `https://www.skills.sh/${skill.source}/${encodeURIComponent(skill.skillId)}`;
}

type Props = {
  t: TFunction;
  locale: string;
  library: SkillRecord[];
  selected: Map<string, MarketSkill>;
  onSelectedChange: (selected: Map<string, MarketSkill>) => void;
  onOpenUrl: (url: string) => void;
};

/** Browse and search skills.sh and pick skills to add. */
export function MarketPicker({ t, locale, library, selected, onSelectedChange, onOpenUrl }: Props) {
  const [board, setBoard] = useState<Board>("all");
  const [query, setQuery] = useState("");
  const [skills, setSkills] = useState<MarketSkill[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const term = query.trim();
  const tooShort = [...term].length === 1;
  const searching = !tooShort && term.length > 0;

  useEffect(() => {
    // One character: wait for the next one and keep showing the list.
    if (tooShort) {
      return;
    }
    let current = true;
    const timer = window.setTimeout(
      () => {
        setLoading(true);
        setError(null);
        (searching ? api.marketSearch(term) : api.marketLeaderboard(board))
          .then((found) => {
            if (current) {
              setSkills(found);
            }
          })
          .catch((failure: unknown) => {
            if (current) {
              setError(failure);
              setSkills(null);
            }
          })
          .finally(() => {
            if (current) {
              setLoading(false);
            }
          });
      },
      searching ? 300 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [board, term, searching, tooShort, attempt]);

  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const installsLabel = (count: number) =>
    t(!searching && board === "trending" ? "market.recentInstalls" : "market.installs", {
      count: compact.format(count),
    });

  function toggle(skill: MarketSkill, on: boolean) {
    const next = new Map(selected);
    if (on) {
      next.set(skill.id, skill);
    } else {
      next.delete(skill.id);
    }
    onSelectedChange(next);
  }

  const boards: Array<[Board, string]> = [
    ["all", t("market.board.all")],
    ["trending", t("market.board.trending")],
  ];

  return (
    <div className="field-group">
      <div className="mine-toolbar">
        <label className="search-field market-search">
          <Search size={13} strokeWidth={2} aria-hidden="true" />
          <input
            type="search"
            aria-label={t("market.search")}
            placeholder={t("market.search")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        {searching ? null : (
          <div className="segmented small" role="group" aria-label={t("market.board")}>
            {boards.map(([item, label]) => (
              <button
                type="button"
                key={item}
                aria-pressed={board === item}
                className={board === item ? "active" : ""}
                onClick={() => setBoard(item)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <span className="muted small" role="status">
          {tooShort ? t("market.minChars") : loading ? t(searching ? "market.searching" : "market.loading") : ""}
        </span>
        <span className="spacer" />
        {selected.size > 0 ? (
          <span className="confirm-group">
            <span className="small">{t("market.selected", { count: selected.size })}</span>
            <button type="button" className="button small ghost" onClick={() => onSelectedChange(new Map())}>
              {t("mine.clearSelection")}
            </button>
          </span>
        ) : null}
      </div>

      {error !== null ? (
        <div className="market-message">
          <span className="field-hint">
            {marketErrorText(error, t)}
          </span>
          <button type="button" className="button small" onClick={() => setAttempt((value) => value + 1)}>
            <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
            {t("market.retry")}
          </button>
        </div>
      ) : null}
      {skills !== null && skills.length === 0 && !loading ? (
        <span className="field-hint">{searching ? t("market.noResults", { query: term }) : t("market.empty")}</span>
      ) : null}

      {skills !== null && skills.length > 0 ? (
        <div className="mine-list" aria-busy={loading}>
          {skills.map((skill) => (
            <MarketRow
              key={skill.id}
              t={t}
              skill={skill}
              state={libraryState(skill, library) ?? (namePicked(skill, selected) ? "name-picked" : null)}
              installs={installsLabel(skill.installs)}
              chosen={selected.has(skill.id)}
              open={open === skill.id}
              onToggleOpen={() => setOpen((current) => (current === skill.id ? null : skill.id))}
              onChoose={(on) => toggle(skill, on)}
              onOpenUrl={onOpenUrl}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MarketRow({
  t,
  skill,
  state,
  installs,
  chosen,
  open,
  onToggleOpen,
  onChoose,
  onOpenUrl,
}: {
  t: TFunction;
  skill: MarketSkill;
  state: RowState;
  installs: string;
  chosen: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onChoose: (on: boolean) => void;
  onOpenUrl: (url: string) => void;
}) {
  const detailsId = `market-${skill.id.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  return (
    <div className={`mine-repo market-row ${open ? "open" : ""}`}>
      <div className="mine-repo-head">
        <input
          type="checkbox"
          aria-label={t("market.select", { name: skill.name })}
          checked={state === "in-library" || chosen}
          disabled={state !== null}
          onChange={(event) => onChoose(event.currentTarget.checked)}
        />
        <button
          type="button"
          className="series-toggle"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          onClick={onToggleOpen}
        >
          <ChevronRight className="series-chevron" size={15} strokeWidth={2.2} aria-hidden="true" />
          <span className="card-main">
            <span className="card-title">
              <strong>{skill.name}</strong>
              {state === "in-library" ? <span className="tag success">{t("mine.inLibrary")}</span> : null}
              {state === "name-taken" ? (
                <span className="tag warning" title={t("market.nameTakenHint")}>
                  {t("market.nameTaken")}
                </span>
              ) : null}
              {state === "name-picked" ? (
                <span className="tag warning" title={t("market.namePickedHint")}>
                  {t("market.namePicked")}
                </span>
              ) : null}
            </span>
            <span className="mine-details mono">{skill.source}</span>
          </span>
          <span className="market-installs">{installs}</span>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("market.openSite", { name: skill.name })}
          title={skillsShUrl(skill)}
          onClick={() => onOpenUrl(skillsShUrl(skill))}
        >
          <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>
      {open ? <MarketDetails t={t} skill={skill} id={detailsId} onOpenUrl={onOpenUrl} /> : null}
    </div>
  );
}

/** What the skill holds and what the scanners skills.sh shows found in it. */
function MarketDetails({
  t,
  skill,
  id,
  onOpenUrl,
}: {
  t: TFunction;
  skill: MarketSkill;
  id: string;
  onOpenUrl: (url: string) => void;
}) {
  const [preview, setPreview] = useState<MarketPreview | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [audits, setAudits] = useState<MarketAudit[] | null>(null);
  const [auditsError, setAuditsError] = useState<unknown>(null);

  useEffect(() => {
    let current = true;
    api
      .marketPreview(skill.source, skill.skillId)
      .then((result) => current && setPreview(result))
      .catch((failure: unknown) => current && setPreviewError(failure));
    api
      .marketAudits(skill.source, skill.skillId)
      .then((result) => current && setAudits(result))
      .catch((failure: unknown) => current && setAuditsError(failure));
    return () => {
      current = false;
    };
  }, [skill.source, skill.skillId]);

  const scripts = preview?.files.filter((file) => file.script).length ?? 0;

  return (
    <div className="market-details" id={id}>
      <section aria-label={t("market.audits")}>
        <h3>{t("market.audits")}</h3>
        {auditsError !== null ? <p className="field-hint">{marketErrorText(auditsError, t)}</p> : null}
        {audits === null && auditsError === null ? <p className="field-hint">{t("mine.loading")}</p> : null}
        {audits !== null && audits.length === 0 ? <p className="field-hint">{t("market.auditsNone")}</p> : null}
        {audits !== null && audits.length > 0 ? (
          <ul className="market-audits">
            {audits.map((audit, index) => (
              <li key={index}>
                <span className="market-audit-head">
                  <strong>{audit.provider || t("market.audit.unknown")}</strong>
                  <AuditStatus t={t} audit={audit} />
                </span>
                {audit.summary ? <span className="muted small">{audit.summary}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-label={t("market.files")}>
        <h3>
          {preview ? t("market.filesCount", { count: preview.files.length }) : t("market.files")}
          {scripts > 0 ? <span className="tag warning">{t("market.scriptCount", { count: scripts })}</span> : null}
        </h3>
        {previewError !== null ? <p className="field-hint">{marketErrorText(previewError, t)}</p> : null}
        {preview === null && previewError === null ? <p className="field-hint">{t("mine.loading")}</p> : null}
        {preview ? (
          <div className="market-files">
            {preview.files.slice(0, FILES_SHOWN).map((file) => (
              <span key={file.path} className={`market-file mono ${file.script ? "script" : ""}`}>
                {file.path}
                {file.script ? <span className="sr-only"> ({t("market.script")})</span> : null}
              </span>
            ))}
            {preview.files.length > FILES_SHOWN ? (
              <span className="muted small">{t("market.moreFiles", { count: preview.files.length - FILES_SHOWN })}</span>
            ) : null}
          </div>
        ) : null}
      </section>

      {preview ? (
        <section aria-label="SKILL.md">
          <h3>SKILL.md</h3>
          <div className="markdown-body market-skill-md">
            {/* Raw HTML in SKILL.md is never rendered (react-markdown's default). */}
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, children }) => (
                  <a
                    href={href}
                    onClick={(event) => {
                      event.preventDefault();
                      if (href && /^https?:\/\//.test(href)) {
                        onOpenUrl(href);
                      }
                    }}
                  >
                    {children}
                  </a>
                ),
                img: ({ alt }) => <span className="muted">[{alt || "image"}]</span>,
              }}
            >
              {preview.skillMd === null ? t("market.noSkillMd") : skillBody(preview.skillMd) || t("detail.empty")}
            </Markdown>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function AuditStatus({ t, audit }: { t: TFunction; audit: MarketAudit }) {
  const risk = audit.riskLevel && !["SAFE", "NONE"].includes(audit.riskLevel) ? audit.riskLevel : null;
  const tone = audit.status === "pass" ? "success" : audit.status === "fail" ? "danger" : "warning";
  const label =
    audit.status === "pass"
      ? t("market.audit.pass")
      : audit.status === "fail"
        ? t("market.audit.fail")
        : audit.status === "warn"
          ? t("market.audit.warn")
          : t("market.audit.unknown");
  const riskLabel: Record<string, string> = {
    LOW: t("market.risk.low"),
    MEDIUM: t("market.risk.medium"),
    HIGH: t("market.risk.high"),
    CRITICAL: t("market.risk.critical"),
  };
  return (
    <>
      <span className={`tag ${tone}`}>{label}</span>
      {risk ? (
        <span className={`tag ${risk === "HIGH" || risk === "CRITICAL" ? "danger" : "neutral"}`}>
          {riskLabel[risk] ?? risk}
        </span>
      ) : null}
    </>
  );
}
