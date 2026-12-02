import {
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Layers,
  Link2,
  ListPlus,
  Pencil,
  RefreshCw,
  Search,
  Star,
  Unlink,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import type { TFunction } from "../i18n/useLocale";
import type { SkillSet, SkillUpdateStatus } from "../lib/api";
import {
  allTools,
  enabledCount,
  folderName,
  githubSource,
  groupBySeries,
  groupManagedByCodex,
  groupToolState,
  hasConflictIn,
  isEnabledIn,
  isManagedByCodex,
  originKind,
  originKinds,
  setMembers,
  tildePath,
  tools,
  type SkillOriginKind,
  type SkillRecord,
  type SkillSeries,
  type ToolId,
} from "../lib/skills";
import { GithubButton, SkillTile, ToolLogo } from "./ui";
import { compatFor, compatPlace, compatReason } from "../lib/compat";

export type Tab = "all" | ToolId;
export type ScanState = "scanning" | "ready" | "preview" | "error";

type Props = {
  t: TFunction;
  tab: Tab;
  library: SkillRecord[];
  visibleLibrary: SkillRecord[];
  locals: SkillRecord[];
  query: string;
  onQueryChange: (query: string) => void;
  scanState: ScanState;
  updates: Map<string, SkillUpdateStatus>;
  busyKey: string | null;
  onToggle: (skill: SkillRecord, toolId: ToolId, enable: boolean) => void;
  onOpen: (skill: SkillRecord) => void;
  /** Show a skill's details (its description and SKILL.md). */
  onShowDetail: (skill: SkillRecord) => void;
  onOpenFolder: (path: string) => void;
  onOpenUrl: (url: string) => void;
  onAddToLibrary: (skill: SkillRecord) => void;
  /** A tool already has a different same-named folder: ask before replacing. */
  onConflict: (skill: SkillRecord, toolId: ToolId) => void;
  /** Group installed skills under a GitHub repository; resolves true on success. */
  onLinkSeries: (url: string) => Promise<boolean>;
  /** Look up unknown skill sources on GitHub; resolves true when it ran. */
  onFindSources: () => Promise<boolean>;
  /** Lower-cased `owner/repo` of every repository the connected account starred. */
  starred: Set<string>;
  onUnlinkSeries: (repository: string) => void;
  /** Add these tool-folder skills to the shared library (one per folder name). */
  onAddAllToLibrary: (skills: SkillRecord[]) => void;
  /** The user's home folder, to show paths as `~/…`. */
  home: string | null;
  sets: SkillSet[];
  /**
   * Turn a group's skills on or off in a tool together. `key` names the group
   * in `busyKey` (`group:<key>:<tool>`); `skills` are the members on screen.
   */
  onToggleGroup: (key: string, skills: SkillRecord[], toolId: ToolId, enable: boolean) => void;
  onNewSet: () => void;
  onEditSet: (set: SkillSet) => void;
};

export function MainView(props: Props) {
  const { t, tab, library, visibleLibrary, locals, query, onQueryChange, scanState } = props;
  const currentTool = allTools.find((tool) => tool.id === tab);
  const summary = currentTool
    ? t("summary.tool", {
        total: library.length,
        tool: currentTool.name,
        count: enabledCount(library, currentTool.id),
      })
    : t("summary.all", {
        total: library.length,
        tools: tools.length,
        links: tools.reduce((sum, tool) => sum + enabledCount(library, tool.id), 0),
      });
  // Rescans after every change and on window focus stay quiet; the note only
  // shows while the very first scan is still running.
  const scanNote =
    scanState === "scanning" && library.length === 0
      ? t("status.scanning")
      : scanState === "error"
        ? t("status.error")
        : scanState === "preview"
          ? t("status.preview")
          : "";
  const allToolLocals = currentTool ? locals.filter((skill) => skill.source === currentTool.sourceLabel) : locals;
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const [linking, setLinking] = useState(false);
  const [originFilter, setOriginFilter] = useState<"all" | SkillOriginKind>("all");
  // Source categories present, with how many skills each has.
  const originCounts = originKinds
    .map((kind) => ({ kind, count: [...visibleLibrary, ...allToolLocals].filter((skill) => originKind(skill) === kind).length }))
    .filter((entry) => entry.count > 0);
  const filter = originCounts.some((entry) => entry.kind === originFilter) ? originFilter : "all";
  const byOrigin = (records: SkillRecord[]) =>
    filter === "all" ? records : records.filter((skill) => originKind(skill) === filter);
  const shownLibrary = byOrigin(visibleLibrary);
  const toolLocals = byOrigin(allToolLocals);
  // Plugin and system skills belong to Codex: listed, but never added to the library.
  const importableLocals = toolLocals.filter((skill) => !isManagedByCodex(skill));
  const pluginGroups = groupManagedByCodex(
    toolLocals.filter((skill) => originKind(skill) === "plugin"),
    t("sections.systemGroup"),
  );
  const systemGroups = groupManagedByCodex(
    toolLocals.filter((skill) => originKind(skill) === "system"),
    t("sections.systemGroup"),
  );
  // While searching, every series with a match is shown open.
  const searching = query.trim() !== "";
  const libraryGroups = groupBySeries(shownLibrary);
  const localGroups = groupBySeries(importableLocals);
  const unsourced = importableLocals.filter((skill) => !githubSource(skill)).length;
  // Repositories grouped only because they were linked (the user can undo that).
  const linkedRepositories = [
    ...new Set(
      groupBySeries([...library, ...locals])
        .series.filter((series) => series.linked)
        .map((series) => series.repository),
    ),
  ];

  function toggleSeries(key: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) {
        next.add(key);
      }
      writeExpanded(next);
      return next;
    });
  }

  function renderSeries(
    series: SkillSeries,
    scope: string,
    card: (skill: SkillRecord) => ReactNode,
    extra: { action?: ReactNode; icon?: ReactNode; toggles?: ReactNode } = {},
  ) {
    const key = `${scope}:${series.key}`;
    return (
      <SeriesGroup
        key={key}
        id={key}
        t={t}
        series={series}
        open={searching || expanded.has(key)}
        starred={props.starred.has(series.key)}
        canToggle={!searching}
        onToggle={() => toggleSeries(key)}
        onOpenUrl={props.onOpenUrl}
        icon={extra.icon ?? <FolderGit2 size={17} strokeWidth={1.9} />}
        action={extra.action ?? null}
        toggles={extra.toggles ?? null}
      >
        {series.skills.map(card)}
      </SeriesGroup>
    );
  }

  /** One-click switches for a whole group; only library skills can be switched. */
  const groupToggles = (key: string, name: string, skills: SkillRecord[]) => (
    <GroupToggles
      t={t}
      tab={tab}
      groupKey={key}
      name={name}
      skills={skills}
      busyKey={props.busyKey}
      onToggle={props.onToggleGroup}
    />
  );

  // Sets list library skills, so they show with the library (not under a
  // source filter); while searching, only sets with a match.
  const setGroups =
    filter === "all"
      ? props.sets
          .map((set) => ({ set, members: setMembers(set, visibleLibrary) }))
          .filter(({ members }) => !searching || members.length > 0)
      : [];

  const libraryCard = (skill: SkillRecord) => <SkillCard key={skill.id} {...props} skill={skill} />;
  const localCard = (skill: SkillRecord) => <LocalCard key={skill.id} {...props} skill={skill} />;
  const managedCard = (skill: SkillRecord) => <ManagedCard key={skill.id} {...props} skill={skill} />;
  const managedNote = <span className="managed-note">{t("actions.managedByCodex")}</span>;

  return (
    <div className="main-view">
      <div className="toolbar-row">
        <span className="summary">{summary}</span>
        <button type="button" className="button ghost small" onClick={props.onNewSet}>
          <Layers size={14} strokeWidth={2} aria-hidden="true" />
          {t("sets.new")}
        </button>
        <button
          type="button"
          className={`button ghost small link-toggle ${linking ? "active" : ""}`}
          aria-expanded={linking}
          onClick={() => setLinking((value) => !value)}
        >
          <Link2 size={14} strokeWidth={2} aria-hidden="true" />
          {t("series.linkButton")}
        </button>
        <label className="search-field">
          <Search size={14} strokeWidth={2} aria-hidden="true" />
          <span className="sr-only">{t("search.label")}</span>
          <input
            type="search"
            aria-label={t("search.label")}
            placeholder={t("search.placeholder")}
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
          />
        </label>
      </div>

      {linking ? (
        <SourcesPanel
          t={t}
          busy={props.busyKey !== null}
          onCancel={() => setLinking(false)}
          onFind={async () => {
            if (await props.onFindSources()) {
              setLinking(false);
            }
          }}
          onLink={async (url) => {
            if (await props.onLinkSeries(url)) {
              setLinking(false);
            }
          }}
          linked={linkedRepositories}
          onUnlink={props.onUnlinkSeries}
        />
      ) : null}

      {originCounts.length > 1 ? (
        <div className="origin-filter" role="tablist" aria-label={t("filters.origin")}>
          {[{ kind: "all" as const, count: visibleLibrary.length + allToolLocals.length }, ...originCounts].map(
            ({ kind, count }) => (
              <button
                type="button"
                role="tab"
                key={kind}
                aria-selected={filter === kind}
                onClick={() => setOriginFilter(kind)}
              >
                {t(`filters.${kind}`)}
                <span className="count">{count}</span>
              </button>
            ),
          )}
        </div>
      ) : null}

      {scanNote ? (
        <p
          className={`scan-note ${scanState === "error" ? "error" : ""}`}
          role={scanState === "error" ? "alert" : "status"}
        >
          {scanNote}
        </p>
      ) : null}

      <section className="card-list" aria-label={t("nav.skills")}>
        {setGroups.length > 0 ? (
          <div className="divider-label">
            <span role="heading" aria-level={3}>
              {t("sets.section")}
            </span>
          </div>
        ) : null}
        {setGroups.map(({ set, members }) =>
          renderSeries(
            {
              key: set.id,
              repository: set.name,
              url: "",
              skills: members,
              linked: false,
              detail: members.length === 0 ? t("sets.empty") : undefined,
            },
            "set",
            libraryCard,
            {
              icon: <Layers size={17} strokeWidth={1.9} />,
              action: (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("sets.edit", { name: set.name })}
                  title={t("sets.edit", { name: set.name })}
                  onClick={() => props.onEditSet(set)}
                >
                  <Pencil size={15} strokeWidth={1.9} aria-hidden="true" />
                </button>
              ),
              toggles: groupToggles(`set:${set.id}`, set.name, members),
            },
          ),
        )}
        {setGroups.length > 0 && shownLibrary.length > 0 ? (
          <div className="divider-label">
            <span role="heading" aria-level={3}>
              {t("sets.library")}
            </span>
          </div>
        ) : null}
        {libraryGroups.series.map((series) =>
          renderSeries(series, "library", libraryCard, {
            toggles: groupToggles(`library:${series.key}`, series.repository, series.skills),
          }),
        )}
        {libraryGroups.singles.map(libraryCard)}
        {visibleLibrary.length === 0 && scanState !== "scanning" && filter === "all" ? (
          <div className="empty-state">
            <strong>{library.length === 0 ? t("empty.noSkillsTitle") : t("empty.noMatchTitle")}</strong>
            <span>{library.length === 0 ? t("empty.noSkillsBody") : t("empty.noMatchBody")}</span>
          </div>
        ) : null}
      </section>

      {toolLocals.length > 0 ? (
        <section
          className="card-list"
          aria-label={currentTool ? t("locals.headingTool", { tool: currentTool.name }) : t("locals.headingAll")}
        >
          <div className="divider-label">
            <span>{currentTool ? t("locals.headingTool", { tool: currentTool.name }) : t("locals.headingAll")}</span>
            {unsourced > 0 && !linking ? (
              <button
                type="button"
                className="divider-action"
                disabled={props.busyKey !== null}
                onClick={() => void props.onFindSources()}
              >
                {props.busyKey === "series:find" ? t("series.finding") : t("series.unsourced", { count: unsourced })}
              </button>
            ) : null}
            <AddAllButton
              t={t}
              skills={importableLocals}
              busy={props.busyKey !== null}
              working={props.busyKey === "locals:add-all"}
              onConfirm={props.onAddAllToLibrary}
            />
          </div>
          {localGroups.series.map((series) =>
            renderSeries(series, "local", localCard, {
              action: (
              <span className="series-actions">
                <PlatformBadges t={t} name={series.repository} sources={series.skills.map((skill) => skill.source)} />
                <button
                  type="button"
                  className="icon-button add-icon"
                  aria-label={t("locals.addSeries", { repo: series.repository })}
                  title={t("locals.addSeries", { repo: series.repository })}
                  disabled={props.busyKey !== null}
                  onClick={() => props.onAddAllToLibrary(series.skills)}
                >
                  <FolderPlus size={16} strokeWidth={1.9} aria-hidden="true" />
                </button>
              </span>
              ),
            }),
          )}
          {localGroups.singles.map(localCard)}
          {pluginGroups.length > 0 ? (
            <div className="divider-label">
              <span role="heading" aria-level={3}>
                {t("sections.plugin")}
              </span>
            </div>
          ) : null}
          {pluginGroups.map((series) => renderSeries(series, "managed", managedCard, { action: managedNote }))}
          {systemGroups.length > 0 ? (
            <div className="divider-label">
              <span role="heading" aria-level={3}>
                {t("sections.system")}
              </span>
            </div>
          ) : null}
          {systemGroups.map((series) => renderSeries(series, "managed", managedCard, { action: managedNote }))}
        </section>
      ) : null}
    </div>
  );
}

const EXPANDED_KEY = "skills-manage.series.expanded";

/** Which series are open is a per-viewer convenience; storage may be unavailable. */
function readExpanded(): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(EXPANDED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function writeExpanded(keys: Set<string>) {
  try {
    window.localStorage.setItem(EXPANDED_KEY, JSON.stringify([...keys]));
  } catch {
    // Not remembered across launches; still works for this session.
  }
}

function SeriesGroup({
  id,
  t,
  series,
  open,
  starred,
  canToggle,
  onToggle,
  onOpenUrl,
  icon,
  action,
  toggles,
  children,
}: {
  id: string;
  t: TFunction;
  series: SkillSeries;
  open: boolean;
  starred: boolean;
  canToggle: boolean;
  onToggle: () => void;
  onOpenUrl: (url: string) => void;
  icon: ReactNode;
  /** Button on the right (e.g. add the whole series to the library). */
  action: ReactNode;
  /** Whole-group switches, at the far right so they line up with the members' own. */
  toggles: ReactNode;
  children: ReactNode;
}) {
  const listId = `series-${id.replace(/[^a-zA-Z0-9-]/g, "-")}`;
  return (
    <div className={`series ${open ? "open" : ""}`}>
      <div className="series-head">
        <button
          type="button"
          className="series-toggle compact"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={t(open ? "series.collapse" : "series.expand", {
            repo: series.repository,
          })}
          disabled={!canToggle}
          onClick={onToggle}
        >
          <ChevronRight className="series-chevron" size={16} strokeWidth={2.2} aria-hidden="true" />
          <span className="series-tile" aria-hidden="true">
            {icon}
          </span>
        </button>
        <span className="card-main">
          <span className="card-title">
            <button type="button" className="name-button" tabIndex={-1} disabled={!canToggle} onClick={onToggle}>
              {series.repository}
            </button>
            {series.byPrefix ? <span className="muted small">{t("series.byPrefixShort")}</span> : null}
            {starred ? (
              <Star className="star-mark" size={13} strokeWidth={2.2} aria-label={t("mine.starred")} role="img" />
            ) : null}
            <span className="tag neutral">{t("series.count", { count: series.skills.length })}</span>
            {series.detail ? <span className="muted small">{series.detail}</span> : null}
          </span>
          
        </span>
        {series.byPrefix || !series.url ? null : (
          <GithubButton t={t} name={series.repository} url={series.url} onOpenUrl={onOpenUrl} />
        )}
        {action}
        {toggles}
      </div>
      {open ? (
        <div className="series-members" id={listId}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function SourcesPanel({
  t,
  busy,
  onCancel,
  onFind,
  onLink,
  linked,
  onUnlink,
}: {
  t: TFunction;
  busy: boolean;
  onCancel: () => void;
  onFind: () => Promise<void>;
  onLink: (url: string) => Promise<void>;
  linked: string[];
  onUnlink: (repository: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [pending, setPending] = useState<"find" | "link" | null>(null);

  async function run(kind: "find" | "link", action: () => Promise<void>) {
    setPending(kind);
    try {
      await action();
    } finally {
      setPending(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (url.trim() && !pending) {
      void run("link", () => onLink(url.trim()));
    }
  }

  return (
    <div
      className="link-panel"
      role="region"
      aria-label={t("series.panelTitle")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onCancel();
        }
      }}
    >
      <div className="link-panel-head">
        <strong>{t("series.panelTitle")}</strong>
        <button type="button" className="button ghost small" onClick={onCancel}>
          {t("actions.cancel")}
        </button>
      </div>
      <span className="field-hint">{t("series.findHint")}</span>
      <div className="link-row">
        <button
          type="button"
          className="button primary"
          autoFocus
          disabled={pending !== null || busy}
          onClick={() => void run("find", onFind)}
        >
          <Search size={14} strokeWidth={2} aria-hidden="true" />
          {pending === "find" ? t("series.finding") : t("series.findButton")}
        </button>
      </div>

      <form className="link-manual" onSubmit={submit}>
        <span className="field-hint">
          {t("series.manualHeading")} · {t("series.linkHint")}
        </span>
        <div className="link-row">
          <input
            className="text-input mono"
            type="url"
            aria-label={t("series.linkTitle")}
            placeholder={t("series.linkPlaceholder")}
            value={url}
            onChange={(event) => setUrl(event.currentTarget.value)}
          />
          <button type="submit" className="button outline" disabled={!url.trim() || pending !== null || busy}>
            {pending === "link" ? t("series.linking") : t("series.linkSubmit")}
          </button>
        </div>
      </form>

      {linked.length > 0 ? (
        <div className="link-manual">
          <span className="field-hint">{t("series.linkedList")}</span>
          <div className="chip-row">
            {linked.map((repository) => (
              <span className="linked-chip" key={repository}>
                {repository}
                <button
                  type="button"
                  className="icon-button tiny"
                  aria-label={t("series.unlink", { repo: repository })}
                  title={t("series.unlink", { repo: repository })}
                  disabled={busy}
                  onClick={() => onUnlink(repository)}
                >
                  <Unlink size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Switch a group in each tool at once. A tool where only part of the group is
 * on shows a fill bar and `aria-pressed="mixed"`; clicking it enables the rest.
 * In a tool's own tab: one "enable all" / "disable all" button instead.
 */
function GroupToggles({
  t,
  tab,
  groupKey,
  name,
  skills,
  busyKey,
  onToggle,
}: {
  t: TFunction;
  tab: Tab;
  groupKey: string;
  name: string;
  skills: SkillRecord[];
  busyKey: string | null;
  onToggle: Props["onToggleGroup"];
}) {
  const busy = busyKey !== null;
  const currentTool = allTools.find((tool) => tool.id === tab);
  if (currentTool) {
    const { enabled, total } = groupToolState(skills, currentTool.id);
    const allOn = total > 0 && enabled === total;
    return (
      <span className="group-switch">
        <span className="muted small">{t("group.state", { enabled, total })}</span>
        <button
          type="button"
          className={`button ${allOn ? "quiet" : "outline"} toggle-button`}
          aria-label={t(allOn ? "group.disableIn" : "group.enableIn", {
            group: name,
            count: allOn ? enabled : total - enabled,
            tool: currentTool.name,
          })}
          disabled={busy || total === 0}
          onClick={() => onToggle(groupKey, skills, currentTool.id, !allOn)}
        >
          {busyKey === `group:${groupKey}:${currentTool.id}` ? (
            <RefreshCw className="spin" size={14} strokeWidth={2} aria-hidden="true" />
          ) : null}
          {t(allOn ? "group.disableAll" : "group.enableAll")}
        </button>
      </span>
    );
  }
  return (
    <span className="tool-pills" role="group" aria-label={t("group.locations", { group: name })}>
      {tools.map((tool) => {
        const { enabled, total } = groupToolState(skills, tool.id);
        const allOn = total > 0 && enabled === total;
        const partial = enabled > 0 && !allOn;
        // Say what a click does, and that skills left out of the count exist.
        const excluded = skills.length - total;
        const title =
          total === 0
            ? `${tool.name} · ${t("group.nothing")}`
            : [
                t("series.enabledIn", { tool: tool.name, count: enabled, total }),
                excluded > 0 ? t("group.excluded", { count: excluded }) : null,
                allOn ? t("group.clickDisable") : t("group.clickEnable", { count: total - enabled }),
              ]
                .filter(Boolean)
                .join(" · ");
        return (
          <button
            type="button"
            key={tool.id}
            className={`tool-pill icon ${enabled > 0 ? "on" : ""}`}
            title={title}
            aria-pressed={allOn ? true : partial ? "mixed" : false}
            aria-label={t(allOn ? "group.disableIn" : "group.enableIn", {
              group: name,
              count: allOn ? enabled : total - enabled,
              tool: tool.name,
            })}
            disabled={busy || total === 0}
            onClick={() => onToggle(groupKey, skills, tool.id, !allOn)}
          >
            {busyKey === `group:${groupKey}:${tool.id}` ? (
              <RefreshCw className="spin" size={15} strokeWidth={2} aria-hidden="true" />
            ) : (
              <ToolLogo id={tool.id} dim={enabled === 0} />
            )}
            {partial ? (
              <span className="group-fill" aria-hidden="true">
                <span style={{ width: `${Math.round((enabled / total) * 100)}%` }} />
              </span>
            ) : null}
          </button>
        );
      })}
    </span>
  );
}

/** The tools a skill (or a series) currently lives in, as bare logos. */
function PlatformBadges({ t, name, sources }: { t: TFunction; name: string; sources: string[] }) {
  const unique = [...new Set(sources)];
  const known = tools.filter((tool) => unique.includes(tool.sourceLabel));
  const others = unique.filter((source) => !tools.some((tool) => tool.sourceLabel === source));
  const names = [...known.map((tool) => tool.name), ...others];
  return (
    <span className="platform-icons" role="img" aria-label={t("locals.inTools", { skill: name, tools: names.join(", ") })}>
      {known.map((tool) => (
        <span key={tool.id} title={tool.name}>
          <ToolLogo id={tool.id} />
        </span>
      ))}
      {others.map((source) => (
        <span className="tag neutral" key={source}>
          {source}
        </span>
      ))}
    </span>
  );
}

/** "Add all to the shared library", asking once before copying many skills. */
function AddAllButton({
  t,
  skills,
  busy,
  working,
  onConfirm,
}: {
  t: TFunction;
  skills: SkillRecord[];
  busy: boolean;
  working: boolean;
  onConfirm: (skills: SkillRecord[]) => void;
}) {
  const [asking, setAsking] = useState(false);
  const count = new Set(skills.map((skill) => folderName(skill.sourcePath).toLowerCase())).size;
  if (count === 0) {
    return null;
  }
  if (asking) {
    return (
      <span className="confirm-group add-all">
        <span className="small">{t("locals.addAllAsk", { count })}</span>
        <button type="button" className="button small ghost" onClick={() => setAsking(false)}>
          {t("actions.cancel")}
        </button>
        <button
          type="button"
          className="button small primary"
          disabled={busy}
          onClick={() => {
            setAsking(false);
            onConfirm(skills);
          }}
        >
          {t("locals.addAllConfirm", { count })}
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="icon-button add-icon add-all"
      aria-label={t("locals.addAll")}
      title={t("locals.addAll")}
      disabled={busy}
      onClick={() => setAsking(true)}
    >
      {working ? (
        <RefreshCw className="spin" size={15} strokeWidth={2} aria-hidden="true" />
      ) : (
        <ListPlus size={16} strokeWidth={1.9} aria-hidden="true" />
      )}
    </button>
  );
}

/** A click on a card's empty space opens the skill; its buttons keep their own job. */
function openOnCardClick(event: { target: EventTarget }, open: () => void) {
  if (!(event.target instanceof Element) || !event.target.closest("button, a, input, label")) {
    open();
  }
}

/** A skill Codex manages (plugin or system): shown, never added to the library. */
function ManagedCard({ t, skill, onShowDetail, home }: Props & { skill: SkillRecord }) {
  return (
    <article className="skill-card local clickable" onClick={(event) => openOnCardClick(event, () => onShowDetail(skill))}>
      <SkillTile name={skill.name} muted />
      <div className="card-main">
        <span className="card-title">
          <button type="button" className="name-button" onClick={() => onShowDetail(skill)}>
            {skill.name}
          </button>
        </span>
        <span className="card-sub" title={tildePath(skill.sourcePath, home)}>
          {skill.description}
        </span>
      </div>
      <PlatformBadges t={t} name={skill.name} sources={[skill.source]} />
    </article>
  );
}

function LocalCard({ t, skill, busyKey, onAddToLibrary, onOpenUrl, onShowDetail, home }: Props & { skill: SkillRecord }) {
  const github = githubSource(skill);
  return (
    <article className="skill-card local clickable" onClick={(event) => openOnCardClick(event, () => onShowDetail(skill))}>
      <SkillTile name={skill.name} muted />
      <div className="card-main">
        <span className="card-title">
          <button type="button" className="name-button" onClick={() => onShowDetail(skill)}>
            {skill.name}
          </button>
        </span>
        <span className="card-sub" title={tildePath(skill.sourcePath, home)}>
          {skill.description}
        </span>
      </div>
      {github ? (
        <span className="hover-actions">
          <GithubButton t={t} name={skill.name} url={github} onOpenUrl={onOpenUrl} />
        </span>
      ) : null}
      <PlatformBadges t={t} name={skill.name} sources={[skill.source]} />
      <button
        type="button"
        className="icon-button add-icon"
        aria-label={t("actions.addSkillToLibrary", { skill: skill.name })}
        title={t("actions.addToLibrary")}
        disabled={busyKey !== null}
        onClick={() => onAddToLibrary(skill)}
      >
        <FolderPlus size={16} strokeWidth={1.9} aria-hidden="true" />
      </button>
    </article>
  );
}

function SkillCard({
  t,
  tab,
  skill,
  updates,
  busyKey,
  onToggle,
  onOpen,
  onOpenFolder,
  onOpenUrl,
  onConflict,
  onShowDetail,
}: Props & { skill: SkillRecord }) {
  const broken = skill.health === "broken";
  const github = githubSource(skill);
  const update = updates.get(skill.sourcePath);
  const issues = skill.issues ?? [];
  const currentTool = allTools.find((tool) => tool.id === tab);
  const enabledHere = currentTool ? isEnabledIn(skill, currentTool.id) : false;
  const conflictHere = currentTool ? hasConflictIn(skill, currentTool.id) : false;
  const compatHere = currentTool ? compatFor(skill, currentTool.id) : null;
  const busy = busyKey !== null;
  /** A tooltip line for a tool the skill may not suit, e.g. "uses … (SKILL.md line 7)". */
  const compatTitle = (toolId: ToolId) => {
    const entry = compatFor(skill, toolId);
    return entry && !entry.acknowledged
      ? t("compat.reasonAt", { reason: compatReason(t, entry.first), where: compatPlace(t, entry.first) })
      : null;
  };

  return (
    <article
      className={`skill-card clickable ${broken ? "broken" : ""}`}
      onClick={(event) => openOnCardClick(event, () => onShowDetail(skill))}
    >
      <SkillTile name={skill.name} />
      <div className="card-main">
        <span className="card-title">
          <button type="button" className="name-button" onClick={() => onShowDetail(skill)}>
            {skill.name}
          </button>
          {enabledHere ? <span className="tag success">{t("card.enabled")}</span> : null}
          {update?.hasUpdate ? <span className="tag info">{t("card.updateAvailable")}</span> : null}
          {currentTool && compatHere && !compatHere.acknowledged ? (
            <span className="tag warning" title={compatTitle(currentTool.id) ?? undefined}>
              {t(compatHere.level === "incompatible" ? "card.compatIncompatible" : "card.compatDegraded", {
                tool: currentTool.name,
              })}
            </span>
          ) : null}
          {issues.includes("missing-name") ? <span className="tag warning">{t("card.missingName")}</span> : null}
          {issues.includes("missing-description") ? (
            <span className="tag warning">{t("card.missingDescription")}</span>
          ) : null}
          {skill.health === "warning" && issues.length === 0 ? (
            <span className="tag warning">{t("card.needsCheck")}</span>
          ) : null}
        </span>
        {broken ? (
          <span className="card-sub problem">{t("card.broken")}</span>
        ) : (
          <span className="card-sub">{skill.description}</span>
        )}
        {currentTool?.id === "vs-code" && !enabledHere && isEnabledIn(skill, "claude-code") ? (
          <span className="card-sub muted small">{t("targets.vsCodeViaClaude")}</span>
        ) : null}
      </div>

      <span className="hover-actions">
        {github ? <GithubButton t={t} name={skill.name} url={github} onOpenUrl={onOpenUrl} /> : null}
        <button
          type="button"
          className="icon-button"
          aria-label={t("actions.editSkill", { skill: skill.name })}
          title={t("actions.edit")}
          onClick={() => onOpen(skill)}
        >
          <Pencil size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t("actions.openSkillFolder", { skill: skill.name })}
          title={t("actions.openFolder")}
          onClick={() => onOpenFolder(skill.sourcePath)}
        >
          <FolderOpen size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </span>

      {currentTool && conflictHere && !broken ? (
        <button
          type="button"
          className="button conflict toggle-button"
          aria-label={t("actions.resolveConflict", {
            skill: skill.name,
            tool: currentTool.name,
          })}
          disabled={busy}
          onClick={() => onConflict(skill, currentTool.id)}
        >
          {t("card.conflict", { tool: currentTool.name })}
        </button>
      ) : currentTool ? (
        <button
          type="button"
          className={`button ${broken ? "" : enabledHere ? "quiet" : "outline"} toggle-button`}
          aria-label={
            broken
              ? t("actions.needsFix", { skill: skill.name })
              : t(enabledHere ? "actions.disableIn" : "actions.enableIn", {
                  skill: skill.name,
                  tool: currentTool.name,
                })
          }
          disabled={broken || busy}
          onClick={() => onToggle(skill, currentTool.id, !enabledHere)}
        >
          {broken ? t("actions.cannotEnable") : enabledHere ? t("actions.disable") : t("actions.enable")}
        </button>
      ) : (
        <span className="tool-pills" role="group" aria-label={t("card.locations", { skill: skill.name })}>
          {tools.map((tool) => {
            const on = isEnabledIn(skill, tool.id);
            if (hasConflictIn(skill, tool.id) && !broken) {
              return (
                <button
                  type="button"
                  key={tool.id}
                  className="tool-pill icon conflict"
                  title={t("card.conflict", { tool: tool.name })}
                  aria-label={t("actions.resolveConflict", {
                    skill: skill.name,
                    tool: tool.name,
                  })}
                  disabled={busy}
                  onClick={() => onConflict(skill, tool.id)}
                >
                  <ToolLogo id={tool.id} />
                  <span className="conflict-dot" aria-hidden="true" />
                </button>
              );
            }
            const fit = compatTitle(tool.id);
            const fitLevel = compatFor(skill, tool.id)?.level;
            return (
              <button
                type="button"
                key={tool.id}
                className={`tool-pill icon ${on && !broken ? "on" : ""}`}
                title={
                  fit
                    ? `${tool.name} · ${fit}`
                    : tool.id === "vs-code" && !on && isEnabledIn(skill, "claude-code")
                      ? `${tool.name} · ${t("targets.vsCodeViaClaude")}`
                      : tool.name
                }
                aria-pressed={on}
                aria-label={
                  broken
                    ? t("actions.needsFix", { skill: skill.name })
                    : t(on ? "actions.disableIn" : "actions.enableIn", {
                        skill: skill.name,
                        tool: tool.name,
                      })
                }
                disabled={broken || busy}
                onClick={() => onToggle(skill, tool.id, !on)}
              >
                <ToolLogo id={tool.id} dim={!on || broken} />
                {fit && !broken ? <span className={`compat-dot ${fitLevel}`} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </span>
      )}
    </article>
  );
}
