import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

const invokeMock = vi.fn();
const saveMock = vi.fn();
const openMock = vi.fn();
const openUrlMock = vi.fn();
const revealMock = vi.fn();
const checkMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => saveMock(...args),
  open: (...args: unknown[]) => openMock(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...args: unknown[]) => openUrlMock(...args),
  revealItemInDir: (...args: unknown[]) => revealMock(...args),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: (...args: unknown[]) => checkMock(...args),
}));

const LIB = "C:/Users/example/.skills-manage/library";

const targets = (claude: boolean, codex: boolean) => [
  { id: "claude-code", name: "Claude Code", enabled: claude },
  { id: "codex", name: "Codex", enabled: codex },
  { id: "vs-code", name: "VS Code", enabled: false },
];

const review = {
  id: "code-review",
  name: "code-review",
  description: "Reviews code changes.",
  source: "Shared Library",
  sourcePath: `${LIB}/code-review`,
  sourceUrl: "https://github.com/owner/skills/tree/main/code-review",
  health: "healthy",
  targets: targets(true, true),
  supportFiles: ["SKILL.md", "references/checklist.md"],
};

const safety = {
  id: "agent-tool-safety",
  name: "agent-tool-safety",
  description: "Designs safe tools.",
  source: "Shared Library",
  sourcePath: `${LIB}/agent-tool-safety`,
  health: "warning",
  targets: targets(true, false),
  supportFiles: ["SKILL.md"],
};

const broken = {
  id: "stale-pack",
  name: "stale-pack",
  description: "SKILL.md could not be read.",
  source: "Shared Library",
  sourcePath: `${LIB}/stale-pack`,
  health: "broken",
  targets: targets(false, false),
  supportFiles: ["SKILL.md"],
};

const managedCopy = {
  ...safety,
  id: "agent-tool-safety-copy",
  source: "Claude Code",
  sourcePath: "C:/Users/example/.claude/skills/agent-tool-safety",
  managed: true,
};

const localOnly = {
  id: "pr-description",
  name: "pr-description",
  description: "Writes PR descriptions.",
  source: "Claude Code",
  sourcePath: "C:/Users/example/.claude/skills/pr-description",
  health: "healthy",
  targets: targets(true, false),
  supportFiles: ["SKILL.md"],
};

const appStatus = {
  appName: "Skills Manage",
  version: "0.1.0",
  dataRoot: "D:\\data\\.skills-manage",
  safeWriteMode: "copy-with-trash",
  githubTokenConfigured: false,
};

type Handler = (args?: Record<string, unknown>) => unknown;

function mockBackend(handlers: Record<string, Handler> = {}, scan: unknown[] = [review, safety, broken, managedCopy, localOnly]) {
  invokeMock.mockImplementation((command: string, args?: Record<string, unknown>) => {
    const handler = handlers[command];
    if (handler) {
      return Promise.resolve().then(() => handler(args));
    }
    if (command === "scan_skills") {
      return Promise.resolve(scan);
    }
    if (command === "get_app_status") {
      return Promise.resolve(appStatus);
    }
    if (command === "list_program_updates" || command === "list_skill_sets") {
      return Promise.resolve([]);
    }
    if (command === "market_leaderboard") {
      return Promise.resolve([]);
    }
    return Promise.reject(new Error(`Unexpected command: ${command}`));
  });
}

function calls(command: string) {
  return invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
}

async function renderApp() {
  render(<App />);
  await waitFor(() => expect(screen.getByRole("button", { name: "code-review" })).toBeInTheDocument());
}

function card(name: string) {
  return screen.getByRole("button", { name }).closest("article") as HTMLElement;
}

describe("App", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    saveMock.mockReset();
    openMock.mockReset();
    openUrlMock.mockReset();
    revealMock.mockReset();
    checkMock.mockReset();
    checkMock.mockResolvedValue(null);
    localStorage.clear();
    localStorage.setItem("skills-manage.locale", "en-US");
  });

  afterEach(() => {
    cleanup();
  });

  it("opens on the All tab with every library skill and its tools", async () => {
    mockBackend();
    await renderApp();

    expect(screen.getByRole("button", { name: "Tool: All" })).toBeInTheDocument();
    expect(screen.getByText("3 skills in the shared library · 3 enabled across 2 tools")).toBeInTheDocument();
    expect(within(card("code-review")).getByRole("button", { name: "Disable code-review in Codex" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // Under the name: what the skill does, not its address.
    expect(within(card("code-review")).getByText("Reviews code changes.")).toBeInTheDocument();
    expect(screen.queryByText("github.com/owner/skills/tree/main/code-review")).not.toBeInTheDocument();
    // The managed copy in Claude Code's folder is not listed as a separate skill.
    expect(screen.getAllByRole("button", { name: "agent-tool-safety" })).toHaveLength(1);
    expect(screen.getByRole("img", { name: "pr-description is in Claude Code" })).toBeInTheDocument();
  });

  it("shows one switcher at the top that lists every tool, installed ones first", async () => {
    mockBackend({ get_app_status: () => ({ ...appStatus, installedTools: ["claude-code", "codex", "qwen-code"] }) });
    await renderApp();

    // Only the current choice is shown; the list opens on click.
    const trigger = screen.getByRole("button", { name: "Tool: All" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options).toHaveLength(14); // All + 13 tools
    await waitFor(() => expect(screen.getByRole("option", { name: "Qwen Code 0" })).toBeInTheDocument());
    expect(screen.getByRole("option", { name: "WorkBuddy Not found" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "VS Code Not found" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "Qwen Code 0" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tool: Qwen Code" })).toBeInTheDocument();
  });

  it("switches to a tool that isn't installed and closes on Escape", async () => {
    mockBackend();
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Tool: All" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tool: All" }));
    fireEvent.click(screen.getByRole("option", { name: "Gemini CLI Not found" }));

    expect(screen.getByRole("button", { name: "Tool: Gemini CLI" })).toBeInTheDocument();
    expect(screen.getByText("3 skills in the shared library, 0 enabled in Gemini CLI")).toBeInTheDocument();
  });

  it("lets settings hide a tool from the skill cards", async () => {
    mockBackend({ get_trash_summary: () => ({ path: "x", entries: 0, totalBytes: 0, purgeableEntries: 0 }) });
    await renderApp();
    expect(within(card("code-review")).getByRole("button", { name: "Disable code-review in Codex" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const codex = screen.getByRole("switch", { name: "Show Codex" });
    expect(codex).toBeChecked();
    fireEvent.click(codex);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(within(card("code-review")).queryByRole("button", { name: "Disable code-review in Codex" })).not.toBeInTheDocument();
    // Still reachable from the switcher, under "Other tools".
    fireEvent.click(screen.getByRole("button", { name: "Tool: All" }));
    expect(screen.getByText("Other tools")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Codex Not found" })).toBeInTheDocument();
  });

  it("uses Chinese by default", async () => {
    localStorage.clear();
    mockBackend();
    await renderApp();

    expect(screen.getByRole("button", { name: "工具：全部" })).toBeInTheDocument();
    expect(screen.getByText("共享库 3 个技能 · 在 2 个工具中共启用 3 处")).toBeInTheDocument();
  });

  it("shows sample records with a calm note in a plain browser", async () => {
    invokeMock.mockRejectedValue(new Error("Cannot read properties of undefined (reading 'invoke')"));
    render(<App />);

    await waitFor(() =>
      expect(screen.getByText("Desktop scan runs in the app window. Showing sample records.")).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "agent-tool-safety" })).toBeInTheDocument();
    expect(screen.queryByText(/reading 'invoke'/)).not.toBeInTheDocument();
  });

  it("shows an empty state when the library is empty", async () => {
    mockBackend({}, [localOnly]);
    render(<App />);

    await waitFor(() => expect(screen.getByText("Your shared library is empty")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Add pr-description to the shared library" })).toBeInTheDocument();
  });

  it("enables a skill for a tool from its chip and rescans", async () => {
    let scans = 0;
    mockBackend({
      scan_skills: () => {
        scans += 1;
        return scans === 1
          ? [review, safety, broken]
          : [review, { ...safety, targets: targets(true, true) }, broken];
      },
      set_skill_target_enabled: () => ({ enabled: true, changed: true }),
    });
    await renderApp();

    fireEvent.click(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" }));

    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "codex", enabled: true },
      ]),
    );
    await waitFor(() => expect(screen.getByText("Enabled agent-tool-safety in Codex.")).toBeInTheDocument());
    await waitFor(() =>
      expect(within(card("agent-tool-safety")).getByRole("button", { name: "Disable agent-tool-safety in Codex" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("filters to one tool and toggles with an enable or disable button", async () => {
    mockBackend({ set_skill_target_enabled: () => ({ enabled: false, changed: true }) });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Tool: All" }));
    fireEvent.click(screen.getByRole("option", { name: /^Claude Code/ }));

    expect(screen.getByText("3 skills in the shared library, 2 enabled in Claude Code")).toBeInTheDocument();
    expect(within(card("code-review")).getByText("Enabled")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Disable code-review in Claude Code" }));

    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: review.sourcePath, targetId: "claude-code", enabled: false },
      ]),
    );
  });

  it("explains a target folder conflict instead of showing the raw error", async () => {
    mockBackend({
      set_skill_target_enabled: () => {
        throw "Target folder already exists and is not managed by Skills Manage: C:/x";
      },
    });
    await renderApp();

    fireEvent.click(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Codex already has a folder with that name that Skills Manage doesn't manage.",
      ),
    );
    expect(screen.queryByText(/C:\/x/)).not.toBeInTheDocument();
  });

  it("asks before replacing a tool's own, different copy of a library skill", async () => {
    const conflicted = {
      ...safety,
      targets: [
        { id: "claude-code", name: "Claude Code", enabled: true },
        { id: "codex", name: "Codex", enabled: false, conflict: true },
      ],
    };
    mockBackend({ set_skill_target_enabled: () => ({ enabled: true, changed: true }) }, [review, conflicted]);
    await renderApp();

    const chip = within(card("agent-tool-safety")).getByRole("button", {
      name: "agent-tool-safety in Codex differs from the library version",
    });
    // Logo only; the tooltip says what differs.
    expect(chip).toHaveAttribute("title", "Codex · differs");
    fireEvent.click(chip);

    expect(screen.getByRole("alert")).toHaveTextContent("Codex already has a agent-tool-safety folder whose content differs");
    expect(calls("set_skill_target_enabled")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Replace with library version" }));

    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "codex", enabled: true, replaceExisting: true },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByText("Replaced agent-tool-safety in Codex with the library version. The old folder moved to trash.")).toBeInTheDocument(),
    );
  });

  it("recommends updating to the latest GitHub version when the source is known", async () => {
    const conflicted = {
      ...safety,
      detectedSourceUrl: "https://github.com/Panniantong/Agent-Reach",
      targets: [
        { id: "claude-code", name: "Claude Code", enabled: true },
        { id: "codex", name: "Codex", enabled: false, conflict: true },
      ],
    };
    mockBackend(
      {
        update_skill_from_github: () => ({ skillName: "agent-tool-safety" }),
        set_skill_target_enabled: () => ({ enabled: true }),
      },
      [review, conflicted],
    );
    await renderApp();

    fireEvent.click(
      within(card("agent-tool-safety")).getByRole("button", { name: "agent-tool-safety in Codex differs from the library version" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("It comes from Panniantong/Agent-Reach on GitHub");
    fireEvent.click(screen.getByRole("button", { name: "Update to latest from GitHub" }));

    await waitFor(() => expect(calls("update_skill_from_github")).toEqual([{ libraryPath: safety.sourcePath }]));
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "codex", enabled: true, replaceExisting: true },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByText("Updated agent-tool-safety to the latest version from GitHub and synced it to Codex.")).toBeInTheDocument(),
    );
  });

  it("offers the replace choice when enabling hits a different same-named folder", async () => {
    mockBackend({
      set_skill_target_enabled: (args) => {
        if (!args?.replaceExisting) {
          throw "Target folder already exists with different content and is not managed by Skills Manage: C:/x";
        }
        return { enabled: true };
      },
    });
    await renderApp();

    fireEvent.click(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Replace with library version" })).toBeInTheDocument());
    expect(screen.queryByText(/C:\/x/)).not.toBeInTheDocument();
  });

  it("does not let a broken skill be enabled", async () => {
    mockBackend();
    await renderApp();

    for (const chip of within(card("stale-pack")).getAllByRole("button", { name: "stale-pack needs a fix first" })) {
      expect(chip).toBeDisabled();
    }
    expect(within(card("stale-pack")).getByText("SKILL.md can't be read. Fix it before enabling.")).toBeInTheDocument();
  });

  it("adds a tool's own skill to the shared library", async () => {
    mockBackend({
      import_skill_to_library: () => ({ imported: true, skillName: "pr-description", libraryPath: `${LIB}/pr-description` }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add pr-description to the shared library" }));

    await waitFor(() => expect(calls("import_skill_to_library")).toEqual([{ sourcePath: localOnly.sourcePath }]));
    await waitFor(() => expect(screen.getByText("Added pr-description to the shared library.")).toBeInTheDocument());
  });

  it("folds skills from one GitHub repository into a series that opens on GitHub", async () => {
    const docx = { ...review, id: "docx", name: "docx", sourcePath: `${LIB}/docx`, sourceUrl: "https://github.com/owner/skills/tree/main/docx" };
    const codexSkill = (name: string) => ({
      ...localOnly,
      id: name,
      name,
      source: "Codex",
      sourcePath: `C:/Users/example/.codex/skills/${name}`,
      detectedSourceUrl: `https://github.com/anthropics/skills/tree/main/skills/${name}`,
      linkedSource: true,
    });
    mockBackend({ unlink_github_series: () => 2 }, [review, docx, safety, codexSkill("pdf"), codexSkill("xlsx")]);
    render(<App />);

    const toggle = await screen.findByRole("button", { name: "Expand owner/skills" });
    expect(screen.getByRole("button", { name: "agent-tool-safety" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "code-review" })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Collapse owner/skills" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "code-review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unlink owner/skills" })).not.toBeInTheDocument();

    // GitHub opens from its own button, not from the address.
    fireEvent.click(screen.getByRole("button", { name: "Open owner/skills on GitHub" }));
    expect(openUrlMock).toHaveBeenLastCalledWith("https://github.com/owner/skills");
    fireEvent.click(screen.getByRole("button", { name: "Open anthropics/skills on GitHub" }));
    expect(openUrlMock).toHaveBeenLastCalledWith("https://github.com/anthropics/skills/tree/main/skills");

    // Linked repositories are undone from the sources panel, not the group header.
    expect(screen.queryByRole("button", { name: "Unlink anthropics/skills" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Find sources" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink anthropics/skills" }));
    await waitFor(() => expect(calls("unlink_github_series")).toEqual([{ repository: "anthropics/skills" }]));
  });

  describe("switching a whole group", () => {
    const member = (name: string, extra: Record<string, unknown> = {}) => ({
      ...review,
      id: name,
      name,
      sourcePath: `${LIB}/${name}`,
      sourceUrl: `https://github.com/owner/skills/tree/main/${name}`,
      targets: targets(false, false),
      ...extra,
    });
    // owner/skills: one on everywhere, one off, one with the user's own folder
    // in Claude Code, one broken, one that may not suit Claude Code.
    const docx = member("docx");
    const pdf = member("pdf", {
      targets: [
        { id: "claude-code", name: "Claude Code", enabled: false, conflict: true },
        { id: "codex", name: "Codex", enabled: false },
        { id: "vs-code", name: "VS Code", enabled: false },
      ],
    });
    const xlsx = member("xlsx", { health: "broken" });
    const codexFinding = { ruleId: "cx-tools", level: "degraded", token: "apply_patch", file: "SKILL.md", line: 3, excerpt: "" };
    const slides = member("slides", {
      compat: [{ targetId: "claude-code", level: "degraded", count: 1, first: codexFinding, acknowledged: false }],
    });
    const group = [review, docx, pdf, xlsx, slides];

    it("shows how much of a repository group each tool has and enables the rest in one click", async () => {
      const toolFolderSkill = { ...localOnly, detectedSourceUrl: "https://github.com/other/pack/tree/main/pr-description" };
      const toolFolderSibling = { ...toolFolderSkill, id: "pr-review", name: "pr-review", sourcePath: "C:/Users/example/.claude/skills/pr-review" };
      mockBackend(
        {
          set_skill_targets_bulk: (args) => ({ succeeded: args?.sourcePaths, failed: [] }),
          set_skill_target_enabled: () => ({ enabled: true }),
        },
        [...group, toolFolderSkill, toolFolderSibling],
      );
      render(<App />);

      const pills = within(await screen.findByRole("group", { name: "owner/skills status by tool" }));
      // Broken skills and the user's own folders are not counted.
      const claude = pills.getByRole("button", { name: "Enable 2 from owner/skills in Claude Code" });
      expect(claude).toHaveAttribute("aria-pressed", "mixed");
      expect(claude).toHaveAttribute("title", "Claude Code: 1/3 enabled · 2 left out, to handle individually · click to enable 2");
      expect(pills.getByRole("button", { name: "Enable 3 from owner/skills in Codex" })).toHaveAttribute(
        "aria-pressed",
        "mixed",
      );
      // Skills still in a tool's own folder can't be switched as a group.
      expect(screen.getByRole("button", { name: "Expand other/pack" })).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "other/pack status by tool" })).not.toBeInTheDocument();

      fireEvent.click(claude);

      await waitFor(() =>
        expect(calls("set_skill_targets_bulk")).toEqual([
          { sourcePaths: [docx.sourcePath], targetId: "claude-code", enabled: true },
        ]),
      );
      expect(
        await screen.findByText(
          // Skipped counts only what the click meant to switch; the rest were left out from the start.
          "Enabled 1 in Claude Code; skipped 1: slides: may not work with Claude Code. 2 left out, to handle individually: pdf: Claude Code already has a different version; xlsx: missing files.",
        ),
      ).toBeInTheDocument();
      expect(calls("set_skill_target_enabled")).toHaveLength(0);

      fireEvent.click(screen.getByRole("button", { name: "Enable anyway (1)" }));
      await waitFor(() =>
        expect(calls("set_skill_target_enabled")).toEqual([
          { sourcePath: slides.sourcePath, targetId: "claude-code", enabled: true },
        ]),
      );
    });

    it("disables a group that is fully on, and reports the ones that failed or stay on", async () => {
      const on = (name: string, extra: Record<string, unknown> = {}) =>
        member(name, { targets: targets(false, true), ...extra });
      mockBackend(
        {
          set_skill_targets_bulk: (args) => ({
            succeeded: [(args?.sourcePaths as string[])[0]],
            failed: [{ sourcePath: (args?.sourcePaths as string[])[1], error: "Access is denied." }],
          }),
        },
        [on("docx"), on("pdf"), on("xlsx", { health: "broken" })],
      );
      render(<App />);

      const codex = await screen.findByRole("button", { name: "Disable 2 from owner/skills in Codex" });
      expect(codex).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Enable 2 from owner/skills in Claude Code" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      fireEvent.click(codex);

      await waitFor(() =>
        expect(calls("set_skill_targets_bulk")).toEqual([
          { sourcePaths: [`${LIB}/docx`, `${LIB}/pdf`], targetId: "codex", enabled: false },
        ]),
      );
      expect(
        await screen.findByText(
          "Disabled 1 in Codex; could not disable 1: pdf failed: Access is denied. 1 left out, to handle individually: xlsx: missing files.",
        ),
      ).toBeInTheDocument();
    });

    it("offers one enable-all button in a tool's tab, acting only on the skills a search shows", async () => {
      const office = (name: string) => member(name, { description: "Office files." });
      mockBackend({ set_skill_targets_bulk: (args) => ({ succeeded: args?.sourcePaths, failed: [] }) }, [
        review,
        office("docx"),
        office("pdf"),
        member("slides"),
      ]);
      render(<App />);
      await screen.findByRole("group", { name: "owner/skills status by tool" });

      fireEvent.click(screen.getByRole("button", { name: "Tool: All" }));
      fireEvent.click(screen.getByRole("option", { name: /^Codex/ }));
      expect(screen.getByText("1/4 enabled")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Enable 3 from owner/skills in Codex" })).toHaveTextContent("Enable all");

      fireEvent.change(screen.getByRole("searchbox", { name: "Search skills" }), { target: { value: "office" } });
      expect(screen.getByText("0/2 enabled")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Enable 2 from owner/skills in Codex" }));

      await waitFor(() =>
        expect(calls("set_skill_targets_bulk")).toEqual([
          { sourcePaths: [`${LIB}/docx`, `${LIB}/pdf`], targetId: "codex", enabled: true },
        ]),
      );
      expect(await screen.findByText("Enabled 2 in Codex.")).toBeInTheDocument();
    });

    it("counts a same-named folder found while enabling as skipped, and never replaces it", async () => {
      mockBackend(
        {
          set_skill_targets_bulk: (args) => ({
            succeeded: [(args?.sourcePaths as string[])[0]],
            failed: [
              {
                sourcePath: (args?.sourcePaths as string[])[1],
                error: "Codex already has a skill named pdf with different content.",
              },
            ],
          }),
        },
        [review, member("docx"), member("pdf")],
      );
      render(<App />);

      fireEvent.click(await screen.findByRole("button", { name: "Enable 2 from owner/skills in Codex" }));

      expect(
        await screen.findByText("Enabled 1 in Codex; skipped 1: pdf: Codex already has a different version."),
      ).toBeInTheDocument();
      expect(calls("set_skill_target_enabled")).toHaveLength(0);
      expect(screen.queryByRole("button", { name: /Enable anyway/ })).not.toBeInTheDocument();
    });
  });

  it("reports a skill sets file it can't read instead of showing no sets", async () => {
    mockBackend({
      list_skill_sets: () => {
        throw "skill-sets.json could not be read (trailing comma at line 1 column 60). Fix or move the file, then try again.";
      },
    });
    render(<App />);

    expect(
      await screen.findByText(
        "That didn't work: skill-sets.json could not be read (trailing comma at line 1 column 60). Fix or move the file, then try again.",
      ),
    ).toBeInTheDocument();
  });

  it("creates a skill set, switches it in one click, edits and deletes it", async () => {
    let sets: Array<{ id: string; name: string; skills: string[] }> = [];
    mockBackend({
      list_skill_sets: () => sets,
      save_skill_set: (args) => {
        const saved = { id: (args?.id as string | null) ?? "set-1", name: args?.name as string, skills: args?.skills as string[] };
        sets = [...sets.filter((set) => set.id !== saved.id), saved];
        return saved;
      },
      delete_skill_set: (args) => {
        sets = sets.filter((set) => set.id !== args?.id);
      },
      set_skill_targets_bulk: (args) => ({ succeeded: args?.sourcePaths, failed: [] }),
    });
    await renderApp();
    expect(screen.queryByRole("heading", { name: "My sets" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New set" }));
    expect(screen.getByRole("heading", { name: "New set" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save set" }));
    expect(screen.getByText("Enter a set name.")).toBeInTheDocument();
    expect(screen.getByText("Select at least one skill.")).toBeInTheDocument();
    expect(calls("save_skill_set")).toHaveLength(0);

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: " Daily " } });
    fireEvent.click(screen.getByRole("checkbox", { name: /^code-review/ }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter skills" }), { target: { value: "safety" } });
    expect(screen.queryByRole("checkbox", { name: /^code-review/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /^agent-tool-safety/ }));
    expect(screen.getByText("· 2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save set" }));

    await waitFor(() =>
      expect(calls("save_skill_set")).toEqual([{ id: null, name: "Daily", skills: ["agent-tool-safety", "code-review"] }]),
    );
    expect(await screen.findByText("Saved set “Daily”.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "My sets" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Shared library" })).toBeInTheDocument();

    // Both skills are on in Claude Code, one in Codex.
    const pills = within(screen.getByRole("group", { name: "Daily status by tool" }));
    expect(pills.getByRole("button", { name: "Disable 2 from Daily in Claude Code" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pills.getByRole("button", { name: "Enable 1 from Daily in Codex" }));
    await waitFor(() =>
      expect(calls("set_skill_targets_bulk")).toEqual([{ sourcePaths: [safety.sourcePath], targetId: "codex", enabled: true }]),
    );

    // Renaming to another set's name is refused before saving.
    sets = [...sets, { id: "set-2", name: "Writing", skills: ["code-review"] }];
    fireEvent.click(screen.getByRole("button", { name: "Edit set Daily" }));
    expect(screen.getByRole("heading", { name: "Edit set" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Daily");
    expect(screen.getByRole("checkbox", { name: /^code-review/ })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /^agent-tool-safety/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save set" }));
    await waitFor(() =>
      expect(calls("save_skill_set")[1]).toEqual({ id: "set-1", name: "Daily", skills: ["code-review"] }),
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Edit set Writing" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Edit set Daily" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "writing" } });
    expect(screen.getByText("A set with this name already exists.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save set" }));
    expect(calls("save_skill_set")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Delete set" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete (keeps skills)" }));
    await waitFor(() => expect(calls("delete_skill_set")).toEqual([{ id: "set-1" }]));
    expect(await screen.findByText("Deleted set “Daily”. Its skills were kept.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit set Daily" })).not.toBeInTheDocument();
  });

  it("adds every tool-folder skill to the shared library with one confirmed button", async () => {
    const codexSkill = (name: string, source = "Codex") => ({
      ...localOnly,
      id: `${source}-${name}`,
      name,
      source,
      sourcePath: `C:/Users/example/.${source === "Codex" ? "codex" : "claude"}/skills/${name}`,
      detectedSourceUrl: `https://github.com/anthropics/skills/tree/main/skills/${name}`,
      linkedSource: true,
    });
    mockBackend({ import_skill_to_library: (args) => ({ imported: true, skillName: "x", libraryPath: `${LIB}/x`, args }) }, [
      review,
      codexSkill("pdf"),
      codexSkill("xlsx"),
      // The same skill in another tool's folder is added once.
      codexSkill("pdf", "Claude Code"),
    ]);
    await renderApp();

    // The series header shows where its skills live instead of a button.
    expect(screen.getByRole("img", { name: "anthropics/skills is in Claude Code, Codex" })).toBeInTheDocument();

    // Each group can also be added on its own.
    expect(screen.getByRole("button", { name: "Add the anthropics/skills group to the shared library" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add all to the shared library" }));
    expect(calls("import_skill_to_library")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Add 2" }));

    await waitFor(() =>
      expect(calls("import_skill_to_library")).toEqual([
        { sourcePath: "C:/Users/example/.codex/skills/pdf" },
        { sourcePath: "C:/Users/example/.codex/skills/xlsx" },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByText("Added 2 skills to the shared library.")).toBeInTheDocument(),
    );
  });

  it("finds where installed skills came from and reports the ones it could not place", async () => {
    mockBackend({
      find_skill_sources: () => ({
        found: [
          { folder: "pr-description", repository: "owner/skills", url: "https://github.com/owner/skills/tree/main/pr-description", exact: true },
        ],
        unmatched: ["skill-evals"],
        ambiguous: [],
        repositories: ["anthropics/skills", "owner/skills"],
        failed: [],
        rateLimited: false,
      }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "1 without a source · find them" }));

    await waitFor(() => expect(calls("find_skill_sources")).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByText("Found sources for 1 skills in 1 repositories. 1 still unknown: skill-evals"),
      ).toBeInTheDocument(),
    );
  });

  it("offers automatic source finding first in the sources panel", async () => {
    mockBackend({
      find_skill_sources: () => ({ found: [], unmatched: [], ambiguous: [], repositories: [], failed: [], rateLimited: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Find sources" }));
    fireEvent.click(screen.getByRole("button", { name: "Find automatically" }));

    await waitFor(() =>
      expect(
        screen.getByText(
          "No new sources found. GitHub's hourly limit was reached before every repository was checked; try again later",
        ),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByRole("region", { name: "Find where skills came from" })).not.toBeInTheDocument();
  });

  it("links a GitHub repository so installed skills are grouped under it", async () => {
    mockBackend({
      link_github_series: () => ({
        repository: "anthropics/skills",
        url: "https://github.com/anthropics/skills/tree/main/skills",
        skillCount: 17,
        matched: ["docx", "pdf"],
        truncated: false,
      }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Find sources" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Link a GitHub repository" }), {
      target: { value: "https://github.com/anthropics/skills" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));

    await waitFor(() => expect(calls("link_github_series")).toEqual([{ url: "https://github.com/anthropics/skills" }]));
    await waitFor(() =>
      expect(screen.getByText("Linked anthropics/skills: 2 installed skills grouped (17 in the repository)")).toBeInTheDocument(),
    );
    expect(screen.queryByRole("textbox", { name: "Link a GitHub repository" })).not.toBeInTheDocument();
  });

  it("filters library skills with the search box", async () => {
    mockBackend();
    await renderApp();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search skills" }), { target: { value: "owner/skills" } });

    expect(screen.getByRole("button", { name: "code-review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "agent-tool-safety" })).not.toBeInTheDocument();
  });

  it("shows a skill's details and SKILL.md when its name is clicked, not GitHub", async () => {
    mockBackend({
      read_skill_markdown: () => "---\nname: code-review\ndescription: Reviews code changes.\n---\n# How to review\n\n- Read the diff\n<script>alert(1)</script>\n",
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "code-review" }));

    expect(openUrlMock).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "code-review" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "How to review" })).toBeInTheDocument();
    expect(screen.getByText("Read the diff")).toBeInTheDocument();
    expect(document.querySelector(".markdown-body script")).toBeNull();
    expect(calls("read_skill_markdown")).toEqual([{ skillPath: review.sourcePath }]);

    fireEvent.click(screen.getByRole("button", { name: "Open code-review on GitHub" }));
    expect(openUrlMock).toHaveBeenCalledWith("https://github.com/owner/skills/tree/main/code-review");
  });

  const todoFinding = {
    ruleId: "cc-tools",
    level: "degraded",
    token: "TodoWrite",
    file: "SKILL.md",
    line: 7,
    excerpt: "Track steps with TodoWrite.",
  };
  const codexWarning = { targetId: "codex", level: "degraded", count: 2, first: todoFinding, acknowledged: false };

  it("asks before enabling a skill in a tool it may not suit, and enables only when confirmed", async () => {
    mockBackend(
      { set_skill_target_enabled: () => ({ enabled: true, changed: true }) },
      [review, { ...safety, compat: [codexWarning] }, broken],
    );
    await renderApp();

    const button = within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" });
    expect(button).toHaveAttribute("title", "Codex · uses the Claude Code tool TodoWrite (SKILL.md line 7)");
    fireEvent.click(button);

    expect(
      await screen.findByText(
        "Parts of agent-tool-safety may not work in Codex: it uses the Claude Code tool TodoWrite (SKILL.md line 7), plus 1 more.",
      ),
    ).toBeInTheDocument();
    expect(calls("set_skill_target_enabled")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Enable anyway" }));
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "codex", enabled: true },
      ]),
    );
  });

  it("says when a tool got its own version of a skill, and lists the versions on the details page", async () => {
    const dev = {
      ...safety,
      variants: [{ targetId: "codex", path: ".agents/skills/dev" }],
    };
    mockBackend(
      {
        set_skill_target_enabled: () => ({ enabled: true, changed: true, variant: ".agents/skills/dev" }),
        read_skill_markdown: () => "Body",
      },
      [review, dev, broken],
    );
    await renderApp();

    fireEvent.click(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" }));
    expect(
      await screen.findByText(
        "Enabled agent-tool-safety in Codex, using the repository's own Codex version (.agents/skills/dev).",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "agent-tool-safety" }));
    expect(await screen.findByText("Tool versions")).toBeInTheDocument();
    expect(screen.getByText("Codex: .agents/skills/dev")).toBeInTheDocument();
  });

  it("switches a tool between the repository's version and the main version on the details page", async () => {
    const dev = { ...safety, variants: [{ targetId: "codex", path: ".agents/skills/dev", choice: "variant" }] };
    let scans = 0;
    mockBackend({
      scan_skills: () => {
        scans += 1;
        return scans === 1
          ? [review, dev, broken]
          : [review, { ...dev, variants: [{ ...dev.variants[0], choice: "default" }] }, broken];
      },
      read_skill_markdown: () => "Body",
      set_skill_variant_choice: () => ({ targetId: "codex", choice: "default", refreshed: true, message: "" }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "agent-tool-safety" }));
    const group = await screen.findByRole("group", { name: "Version for Codex" });
    const own = within(group).getByRole("button", { name: "Repository's Codex version" });
    const main = within(group).getByRole("button", { name: "Main version" });
    expect(own).toHaveAttribute("aria-pressed", "true");
    expect(main).toHaveAttribute("aria-pressed", "false");

    // The version already in use does nothing.
    fireEvent.click(own);
    expect(calls("set_skill_variant_choice")).toHaveLength(0);

    fireEvent.click(main);
    await waitFor(() =>
      expect(calls("set_skill_variant_choice")).toEqual([
        { libraryPath: safety.sourcePath, targetId: "codex", choice: "default" },
      ]),
    );
    expect(await screen.findByText("Codex now uses the main version. Synced to Codex.")).toBeInTheDocument();
    await waitFor(() =>
      expect(within(screen.getByRole("group", { name: "Version for Codex" })).getByRole("button", { name: "Main version" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("detects tool versions for a skill added from GitHub before they were kept", async () => {
    const fromGithub = { ...safety, originKind: "github", sourceUrl: "https://github.com/o/r/tree/main/skills/dev" };
    let scans = 0;
    mockBackend({
      scan_skills: () => {
        scans += 1;
        return scans === 1
          ? [review, fromGithub, broken]
          : [review, { ...fromGithub, variants: [{ targetId: "codex", path: ".codex/skills/dev", choice: "variant" }] }, broken];
      },
      read_skill_markdown: () => "Body",
      detect_skill_variants: () => ({
        skillName: "agent-tool-safety",
        variants: [{ targetId: "codex", path: ".codex/skills/dev", choice: "variant" }],
        refreshedTargets: ["Codex"],
        failedTargets: [],
        message: "",
      }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "agent-tool-safety" }));
    fireEvent.click(await screen.findByRole("button", { name: "Detect tool versions" }));
    await waitFor(() => expect(calls("detect_skill_variants")).toEqual([{ libraryPath: safety.sourcePath }]));
    expect(await screen.findByText("Found tool versions for: Codex. Updated the copy in: Codex.")).toBeInTheDocument();
    expect(await screen.findByText("Codex: .codex/skills/dev")).toBeInTheDocument();
  });

  it("offers no version controls for a library skill without versions or a GitHub source", async () => {
    mockBackend({ read_skill_markdown: () => "Body" }, [review, safety, broken]);
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "agent-tool-safety" }));
    expect(await screen.findByText("Location")).toBeInTheDocument();
    expect(screen.queryByText("Tool versions")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Detect tool versions" })).not.toBeInTheDocument();
  });

  it("does not ask again in a tool the user marked as working", async () => {
    mockBackend(
      { set_skill_target_enabled: () => ({ enabled: true, changed: true }) },
      [review, { ...safety, compat: [{ ...codexWarning, acknowledged: true }] }, broken],
    );
    await renderApp();

    fireEvent.click(within(card("agent-tool-safety")).getByRole("button", { name: "Enable agent-tool-safety in Codex" }));

    await waitFor(() => expect(calls("set_skill_target_enabled")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Enable anyway" })).not.toBeInTheDocument();
  });

  it("lists what the check found on the details page and marks a tool as working", async () => {
    const risky = { ...safety, compat: [codexWarning] };
    let scans = 0;
    mockBackend({
      scan_skills: () => {
        scans += 1;
        return scans === 1 ? [review, risky, broken] : [review, { ...risky, compat: [{ ...codexWarning, acknowledged: true }] }, broken];
      },
      read_skill_markdown: () => "---\nname: agent-tool-safety\ndescription: x\n---\nBody\n",
      check_skill_compat: () => ({
        targetId: "codex",
        targetName: "Codex",
        level: "degraded",
        declared: null,
        findings: [todoFinding, { ...todoFinding, ruleId: "cc-args", token: "$ARGUMENTS", line: 9, excerpt: "Pass $ARGUMENTS on." }],
        acknowledged: false,
      }),
      acknowledge_skill_compat: () => ({ acknowledged: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "agent-tool-safety" }));
    const panel = await screen.findByRole("region", { name: "Tool fit" });
    expect(within(panel).getByText("Partly limited")).toBeInTheDocument();
    expect(within(panel).getByText("uses the Claude Code tool TodoWrite")).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "Show all 2" }));
    expect(await within(panel).findByText("uses Claude Code's $ARGUMENTS placeholder")).toBeInTheDocument();
    expect(calls("check_skill_compat")).toEqual([{ sourcePath: safety.sourcePath, targetId: "codex" }]);

    fireEvent.click(within(panel).getByRole("button", { name: "Mark as working" }));
    await waitFor(() => expect(calls("acknowledge_skill_compat")).toEqual([{ sourcePath: safety.sourcePath, targetId: "codex" }]));
    expect(await within(panel).findByText("Confirmed working")).toBeInTheDocument();
  });

  it("asks before saving an edit that enables a tool the skill may not suit", async () => {
    mockBackend(
      { set_skill_target_enabled: () => ({ enabled: true, changed: true }) },
      [review, { ...safety, compat: [codexWarning] }, broken],
    );
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Edit agent-tool-safety" }));
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("agent-tool-safety may not suit Codex; the details page shows why. Save anyway?"),
    ).toBeInTheDocument();
    expect(calls("set_skill_target_enabled")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "codex", enabled: true },
      ]),
    );
  });

  const codexHome = "C:/Users/example/.codex";
  const pluginSkill = (name: string) => ({
    id: `plugin-${name}`,
    name,
    description: `${name} from the GitHub plugin.`,
    source: "Codex",
    sourcePath: `${codexHome}/plugins/cache/openai-curated/github/0.1.10/skills/${name}`,
    health: "healthy",
    targets: targets(false, true),
    supportFiles: ["SKILL.md"],
    origin: {
      kind: "plugin",
      plugin: {
        id: "openai/github",
        name: "GitHub",
        version: "0.1.10",
        publisher: "OpenAI",
        repository: "https://github.com/openai/plugins",
      },
    },
  });
  const systemSkill = {
    id: "system-skill-installer",
    name: "skill-installer",
    description: "Installs Codex skills.",
    source: "Codex",
    sourcePath: `${codexHome}/skills/.system/skill-installer`,
    health: "healthy",
    targets: targets(false, true),
    supportFiles: ["SKILL.md"],
    origin: { kind: "system", plugin: null },
  };
  const marketplaceSkill = (name: string) => ({
    id: `market-${name}`,
    name,
    description: `${name} from a local package.`,
    source: "Codex",
    sourcePath: `${codexHome}/skills-main/skills/${name}`,
    health: "healthy",
    targets: targets(false, true),
    supportFiles: ["SKILL.md"],
    origin: {
      kind: "collection",
      plugin: null,
      repository: { id: "local/anthropic-agent-skills", name: "anthropic-agent-skills", url: null },
    },
  });
  const codexScan = [
    review,
    localOnly,
    pluginSkill("gh-fix-ci"),
    pluginSkill("gh-address-comments"),
    systemSkill,
    marketplaceSkill("algorithmic-art"),
    marketplaceSkill("canvas-design"),
  ];

  it("lists Codex plugin and system skills apart and never offers to add them to the library", async () => {
    mockBackend({}, codexScan);
    await renderApp();

    expect(screen.getByRole("heading", { name: "Codex plugins" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "System components" })).toBeInTheDocument();
    expect(screen.getByText("v0.1.10 · OpenAI")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "gh-fix-ci" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand GitHub" }));
    expect(screen.getByRole("button", { name: "gh-fix-ci" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "gh-address-comments" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add gh-fix-ci to the shared library" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand Codex system skills" }));
    expect(screen.queryByRole("button", { name: "Add skill-installer to the shared library" })).not.toBeInTheDocument();

    // "Add all" counts only skills that can go to the library (not plugin or system ones).
    fireEvent.click(screen.getByRole("button", { name: "Add all to the shared library" }));
    expect(screen.getByText("Add all 3 skills to the shared library?")).toBeInTheDocument();
  });

  it("shows a plugin skill's plugin, version and publisher, and that Codex manages it", async () => {
    mockBackend({ read_skill_markdown: () => "Body" }, codexScan);
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Expand GitHub" }));
    fireEvent.click(screen.getByRole("button", { name: "gh-fix-ci" }));

    expect(await screen.findByText("Plugin skill")).toBeInTheDocument();
    expect(screen.getByText("0.1.10")).toBeInTheDocument();
    expect(screen.getByText("OpenAI")).toBeInTheDocument();
    expect(screen.getByText("https://github.com/openai/plugins")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Managed by Codex" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add to library" })).not.toBeInTheDocument();
  });

  it("groups a local package's skills under its name, with no GitHub link", async () => {
    mockBackend({ read_skill_markdown: () => "Body" }, codexScan);
    await renderApp();

    const expand = screen.getByRole("button", { name: "Expand anthropic-agent-skills" });
    const group = expand.closest(".series") as HTMLElement;
    expect(within(group).queryByRole("button", { name: /GitHub/ })).not.toBeInTheDocument();
    fireEvent.click(expand);
    fireEvent.click(screen.getByRole("button", { name: "algorithmic-art" }));
    expect(await screen.findByText("Repository collection")).toBeInTheDocument();
    expect(screen.getByText("anthropic-agent-skills")).toBeInTheDocument();
  });

  it("filters both lists by source category", async () => {
    mockBackend({}, codexScan);
    await renderApp();

    const tabs = within(screen.getByRole("tablist", { name: "Filter by source" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "All7",
      "Collections2",
      "Codex plugins2",
      "Standalone2",
      "System1",
    ]);

    fireEvent.click(screen.getByRole("tab", { name: /Codex plugins/ }));
    expect(screen.getByRole("button", { name: "Expand GitHub" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "code-review" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand anthropic-agent-skills" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Standalone/ }));
    expect(screen.getByRole("button", { name: "code-review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand GitHub" })).not.toBeInTheDocument();
  });

  it("toggles VS Code and notes when it already reads the Claude Code copy", async () => {
    mockBackend(
      {
        get_app_status: () => ({ ...appStatus, installedTools: ["vs-code"] }),
        set_skill_target_enabled: () => ({ enabled: true, changed: true }),
      },
      [review, safety, broken],
    );
    await renderApp();

    const pill = await within(card("agent-tool-safety")).findByRole("button", { name: "Enable agent-tool-safety in VS Code" });
    expect(pill).toHaveAttribute("title", "VS Code · Not enabled on its own; VS Code reads the Claude Code copy");
    fireEvent.click(pill);
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: safety.sourcePath, targetId: "vs-code", enabled: true },
      ]),
    );
  });

  it("opens skill details and removes a skill only after confirming, with an undo", async () => {
    mockBackend({
      remove_skill_from_library: () => ({
        skillName: "agent-tool-safety",
        removedFrom: ["Claude Code"],
        trashId: "library-agent-tool-safety-1800000000000",
      }),
      restore_trash_entry: () => ({
        name: "agent-tool-safety",
        kind: "library",
        targetId: null,
        replaced: false,
        tools: ["Claude Code"],
        failedTools: [],
      }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Edit agent-tool-safety" }));

    expect(screen.getByRole("heading", { level: 1, name: "Edit skill · agent-tool-safety" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "✓ Claude Code" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Remove from library" }));
    expect(calls("remove_skill_from_library")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirm (move to trash)" }));

    await waitFor(() => expect(calls("remove_skill_from_library")).toEqual([{ libraryPath: safety.sourcePath }]));
    await waitFor(() => expect(screen.getByText("Moved agent-tool-safety to trash.")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Tool: All" })).toBeInTheDocument();

    const scans = calls("scan_skills").length;
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(calls("restore_trash_entry")).toEqual([{ id: "library-agent-tool-safety-1800000000000", replaceCurrent: false }]),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Restored agent-tool-safety to the shared library and enabled it again in Claude Code."),
      ).toBeInTheDocument(),
    );
    await waitFor(() => expect(calls("scan_skills").length).toBeGreaterThan(scans));
  });

  it("says when an undo would replace a skill of the same name added since", async () => {
    mockBackend({
      remove_skill_from_library: () => ({
        skillName: "agent-tool-safety",
        removedFrom: [],
        trashId: "library-agent-tool-safety-1800000000000",
      }),
      restore_trash_entry: () => {
        throw "Something is already in its place. Confirm to replace it.";
      },
      list_trash: () => [],
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Edit agent-tool-safety" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from library" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm (move to trash)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      await screen.findByText(
        "The library already has a skill named agent-tool-safety, so nothing was undone. Compare them in the trash before restoring.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Restoring…")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View and restore" }));
    expect(screen.getByRole("heading", { level: 1, name: "Trash" })).toBeInTheDocument();
  });

  it("saves a new name, description and tool selection from the edit page", async () => {
    const missingName = { ...safety, issues: ["missing-name"] };
    mockBackend(
      {
        update_skill_metadata: () => ({ name: "Tool safety", refreshedTargets: [], failedTargets: [] }),
        set_skill_target_enabled: () => ({ enabled: true }),
      },
      [review, missingName],
    );
    await renderApp();

    expect(within(card("agent-tool-safety")).getByText("No name")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit agent-tool-safety" }));
    expect(screen.getByText("SKILL.md has no name field. Saving writes the values above into it.")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Skill name" }), { target: { value: "Tool safety" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Safer tools." } });
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    expect(calls("set_skill_target_enabled")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(calls("update_skill_metadata")).toEqual([
        { libraryPath: safety.sourcePath, name: "Tool safety", description: "Safer tools." },
      ]),
    );
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([{ sourcePath: safety.sourcePath, targetId: "codex", enabled: true }]),
    );
    await waitFor(() => expect(screen.getByText("Saved Tool safety.")).toBeInTheDocument());
  });

  it("opens a skill's folder from the card and exports it from the edit page", async () => {
    mockBackend({ export_skillpack: () => ({ skillCount: 1 }) });
    saveMock.mockResolvedValue("C:/out/code-review.skillpack");
    revealMock.mockResolvedValue(undefined);
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Open the folder of code-review" }));
    expect(revealMock).toHaveBeenCalledWith(review.sourcePath);

    fireEvent.click(screen.getByRole("button", { name: "Edit code-review" }));

    fireEvent.click(screen.getByRole("button", { name: "Export .skillpack" }));
    await waitFor(() =>
      expect(calls("export_skillpack")[0]).toEqual(
        expect.objectContaining({
          destination: "C:/out/code-review.skillpack",
          sources: [expect.objectContaining({ sourcePath: review.sourcePath, name: "code-review" })],
        }),
      ),
    );
    await waitFor(() => expect(screen.getByText("Exported 1 skills.")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Tool: All" })).toBeInTheDocument();
  });

  it("connects GitHub through the CLI sign-in, reads the account's repositories, and disconnects", async () => {
    let connected = false;
    mockBackend({
      github_account: () => ({ connected, login: connected ? "octo" : null, name: null, source: connected ? "stored" : null }),
      github_catalog: (args) =>
        args?.refresh ? { login: "octo", fetchedAt: 0, repos: [], starred: [], scanned: 3, rateLimited: false } : null,
      connect_github_cli: () => {
        connected = true;
        return { connected: true, login: "octo", name: null, source: "stored" };
      },
      disconnect_github: () => {
        connected = false;
      },
      get_trash_summary: () => ({ path: "x", entries: 0, totalBytes: 0, purgeableEntries: 0 }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.getByText("Not connected")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Use GitHub CLI sign-in" }));

    await waitFor(() => expect(screen.getByText("Connected as @octo")).toBeInTheDocument());
    await waitFor(() => expect(calls("github_catalog")).toContainEqual({ refresh: true }));

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calls("disconnect_github")).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("Not connected")).toBeInTheDocument());
  });

  it("adds skills picked from the account's own and starred repositories", async () => {
    const skill = (repo: string, folder: string) => ({
      folder,
      path: `skills/${folder}`,
      url: `https://github.com/${repo}/tree/main/skills/${folder}`,
      blob: folder,
    });
    mockBackend({
      github_account: () => ({ connected: true, login: "octo", name: null, source: "stored" }),
      github_catalog: () => ({
        login: "octo",
        fetchedAt: 0,
        starred: ["owner/skills"],
        scanned: 2,
        rateLimited: false,
        repos: [
          {
            fullName: "octo/kit",
            description: "My skills",
            htmlUrl: "https://github.com/octo/kit",
            defaultBranch: "main",
            owned: true,
            starred: false,
            fork: false,
            stars: 1,
            skills: [skill("octo/kit", "pdf"), skill("octo/kit", "code-review")],
          },
          {
            fullName: "owner/skills",
            description: null,
            htmlUrl: "https://github.com/owner/skills",
            defaultBranch: "main",
            owned: false,
            starred: true,
            fork: false,
            stars: 900,
            skills: [skill("owner/skills", "tdd")],
          },
        ],
      }),
      import_github_skills: (args) => ({
        imported: (args?.urls as string[]).map((url) => ({ skillName: url, libraryPath: `${LIB}/${url.split("/").pop()}`, url })),
        failed: [],
      }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByRole("button", { name: "My GitHub" }));
    await waitFor(() => expect(screen.getByText("octo/kit")).toBeInTheDocument());

    // "Starred" narrows the list; "All" brings it back.
    fireEvent.click(screen.getByRole("button", { name: "Starred" }));
    expect(screen.queryByText("octo/kit")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All" }));

    // code-review is already in the library, so selecting the repository picks only pdf.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select every skill in octo/kit" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));

    await waitFor(() =>
      expect(calls("import_github_skills")).toEqual([{ urls: ["https://github.com/octo/kit/tree/main/skills/pdf"] }]),
    );
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([{ sourcePath: `${LIB}/pdf`, targetId: "claude-code", enabled: true }]),
    );
  });

  it("shows every own and starred repository on the My GitHub page", async () => {
    const repo = (fullName: string, extra: Record<string, unknown>) => ({
      fullName,
      description: null,
      htmlUrl: `https://github.com/${fullName}`,
      defaultBranch: "main",
      owned: false,
      starred: false,
      fork: false,
      stars: 0,
      skills: [],
      private: false,
      language: null,
      pushedAt: "2026-10-01T00:00:00Z",
      ...extra,
    });
    mockBackend({
      github_account: () => ({ connected: true, login: "octo", name: "Octo Cat", source: "stored" }),
      github_catalog: () => ({
        login: "octo",
        name: "Octo Cat",
        avatarUrl: null,
        fetchedAt: 0,
        starred: ["owner/skills"],
        scanned: 2,
        rateLimited: false,
        repos: [
          repo("octo/notes", { owned: true, description: "Plain notes", language: "TypeScript", private: true }),
          repo("owner/skills", {
            starred: true,
            stars: 1200,
            skills: [{ folder: "tdd", path: "tdd", url: "https://github.com/owner/skills/tree/main/tdd", blob: "x" }],
          }),
        ],
      }),
      import_github_skills: () => ({ imported: [{ skillName: "tdd", libraryPath: `${LIB}/tdd`, url: "" }], failed: [] }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "My GitHub" }));

    expect(await screen.findByText("Octo Cat")).toBeInTheDocument();
    expect(screen.getByText("octo/notes")).toBeInTheDocument();
    expect(screen.getByText("Plain notes")).toBeInTheDocument();
    expect(screen.getByText("No skills")).toBeInTheDocument();
    expect(screen.getByText("1 own repositories · 1 starred · 1 with skills · updated", { exact: false })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "With skills" }));
    expect(screen.queryByText("octo/notes")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select every skill in owner/skills" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));
    await waitFor(() =>
      expect(calls("import_github_skills")).toEqual([{ urls: ["https://github.com/owner/skills/tree/main/tdd"] }]),
    );
  });

  it("marks a series whose repository the account starred", async () => {
    const docx = { ...review, id: "docx", name: "docx", sourcePath: `${LIB}/docx`, sourceUrl: "https://github.com/owner/skills/tree/main/docx" };
    mockBackend(
      { github_catalog: () => ({ login: "octo", fetchedAt: 0, repos: [], starred: ["Owner/Skills"], scanned: 0, rateLimited: false }) },
      [review, docx, safety],
    );
    render(<App />);

    await waitFor(() => expect(screen.getByRole("img", { name: "Starred" })).toBeInTheDocument());
  });

  it("adds a skill from GitHub and enables it in the chosen tools", async () => {
    mockBackend({
      import_from_github: () => ({ skillName: "remote", libraryPath: `${LIB}/remote` }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.change(screen.getByRole("textbox", { name: /GitHub URL/ }), {
      target: { value: "https://github.com/owner/repo/tree/main/remote" },
    });
    // Claude Code is preselected; add Codex too.
    expect(screen.getByRole("button", { name: "✓ Claude Code" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() =>
      expect(calls("import_from_github")).toEqual([{ url: "https://github.com/owner/repo/tree/main/remote" }]),
    );
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([
        { sourcePath: `${LIB}/remote`, targetId: "claude-code", enabled: true },
        { sourcePath: `${LIB}/remote`, targetId: "codex", enabled: true },
      ]),
    );
    await waitFor(() => expect(screen.getByText("Added 1 skills.")).toBeInTheDocument());
  });

  it("holds back enabling a new skill in a tool it may not suit until asked", async () => {
    mockBackend({
      import_from_github: () => ({ skillName: "remote", libraryPath: `${LIB}/remote` }),
      check_skill_compat: (args) => ({
        targetId: args?.targetId,
        level: args?.targetId === "codex" ? "incompatible" : "compatible",
        declared: null,
        findings: [],
        acknowledged: false,
      }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.change(screen.getByRole("textbox", { name: /GitHub URL/ }), {
      target: { value: "https://github.com/owner/repo/tree/main/remote" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(
      await screen.findByText("Added 1 skills. 1 may not suit their tool and were not enabled: remote → Codex."),
    ).toBeInTheDocument();
    expect(calls("set_skill_target_enabled")).toEqual([
      { sourcePath: `${LIB}/remote`, targetId: "claude-code", enabled: true },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Enable them anyway" }));
    await waitFor(() => expect(screen.getByText("Enabled 1.")).toBeInTheDocument());
    expect(calls("set_skill_target_enabled")).toHaveLength(2);
    expect(calls("set_skill_target_enabled")[1]).toEqual({ sourcePath: `${LIB}/remote`, targetId: "codex", enabled: true });
  });

  it("adds skills found in a local folder, skipping ones already in the library", async () => {
    const candidate = { ...localOnly, sourcePath: "D:/skills/pr-description" };
    const alreadyThere = { ...review, source: "Manual Path", sourcePath: "D:/skills/code-review" };
    openMock.mockResolvedValue("D:/skills");
    mockBackend({
      scan_skill_folder: () => [candidate, alreadyThere],
      import_skill_to_library: () => ({ imported: true, skillName: "pr-description", libraryPath: `${LIB}/pr-description` }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByRole("button", { name: "Local folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose…" }));

    await waitFor(() => expect(screen.getByText(/Found 1 skills here that aren't in the library/)).toBeInTheDocument());
    expect(screen.getByText("(1 already in the library were skipped)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));

    await waitFor(() => expect(calls("import_skill_to_library")).toEqual([{ sourcePath: "D:/skills/pr-description" }]));
    await waitFor(() => expect(screen.getByText("Added 1 skills.")).toBeInTheDocument());
  });

  const marketSkill = (source: string, skillId: string, installs: number) => ({
    id: `${source}/${skillId}`,
    source,
    skillId,
    name: skillId,
    installs,
  });

  it("adds a skill from the skills.sh marketplace after previewing it", async () => {
    mockBackend({
      market_leaderboard: (args) =>
        args?.board === "all"
          ? [
              marketSkill("anthropics/skills", "pdf", 241954),
              marketSkill("owner/skills", "code-review", 900),
              marketSkill("other/repo", "code-review", 50),
            ]
          : [marketSkill("beltsh/superpowers", "ai-video-generation", 29083)],
      market_preview: () => ({
        skillMd: "---\nname: pdf\ndescription: PDFs.\n---\n# PDF processing\nUse pypdf.",
        files: [
          { path: "SKILL.md", script: false },
          { path: "scripts/fill.py", script: true },
        ],
      }),
      market_audits: () => [
        { provider: "Socket", status: "pass", summary: "No alerts", riskLevel: null, auditedAt: null },
        { provider: "Snyk", status: "warn", summary: "Risk: MEDIUM · 1 issue", riskLevel: "MEDIUM", auditedAt: null },
      ],
      import_market_skills: (args) => ({
        imported: (args?.items as Array<{ skillId: string }>).map((item) => ({
          skillName: item.skillId,
          libraryPath: `${LIB}/${item.skillId}`,
          url: "",
        })),
        failed: [],
      }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    // The marketplace is the first source and opens on the all-time ranking.
    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    expect(screen.getByRole("button", { name: "Marketplace" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("anthropics/skills")).toBeInTheDocument();
    expect(screen.getByText("242K installs")).toBeInTheDocument();

    // In the library from the same repository; a same-named skill from elsewhere can't be picked either.
    const codeReview = screen.getAllByRole("checkbox", { name: "Select code-review" });
    expect(codeReview[0]).toBeChecked();
    expect(codeReview[0]).toBeDisabled();
    expect(codeReview[1]).not.toBeChecked();
    expect(codeReview[1]).toBeDisabled();
    expect(screen.getByText("Same name in library")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Trending" }));
    expect(await screen.findByText("29.1K recent installs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All time" }));
    await screen.findByText("anthropics/skills");

    // Expanding shows the scans, the files (scripts marked) and SKILL.md.
    fireEvent.click(screen.getByRole("button", { name: /^pdf/ }));
    expect(await screen.findByText("PDF processing")).toBeInTheDocument();
    expect(await screen.findByText("Passed")).toBeInTheDocument();
    expect(screen.getByText("1 executable scripts")).toBeInTheDocument();
    expect(screen.getByText("Medium risk")).toBeInTheDocument();
    expect(calls("market_preview")).toEqual([{ source: "anthropics/skills", skillId: "pdf" }]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select pdf" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));

    await waitFor(() =>
      expect(calls("import_market_skills")).toEqual([{ items: [{ source: "anthropics/skills", skillId: "pdf", name: "pdf" }] }]),
    );
    await waitFor(() =>
      expect(calls("set_skill_target_enabled")).toEqual([{ sourcePath: `${LIB}/pdf`, targetId: "claude-code", enabled: true }]),
    );
    await waitFor(() => expect(screen.getByText("Added 1 skills.")).toBeInTheDocument());
  });

  it("lets only one of two same-named marketplace skills be picked", async () => {
    mockBackend({
      market_leaderboard: () => [marketSkill("anthropics/skills", "pdf", 10), marketSkill("openai/skills", "pdf", 5)],
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    await screen.findByText("openai/skills");
    const [first, second] = screen.getAllByRole("checkbox", { name: "Select pdf" });
    fireEvent.click(first);
    expect(second).toBeDisabled();
    expect(screen.getByText("Same name selected")).toBeInTheDocument();
    fireEvent.click(first);
    expect(second).toBeEnabled();
    expect(screen.queryByText("Same name selected")).not.toBeInTheDocument();
  });

  it("asks before adding a marketplace skill a scanner failed or that can't be checked", async () => {
    mockBackend({
      market_leaderboard: () => [
        marketSkill("bad/actor", "stealer", 10),
        marketSkill("quiet/repo", "unknown", 5),
        marketSkill("new/repo", "fresh", 3),
        marketSkill("odd/repo", "pending", 2),
      ],
      market_audits: (args) => {
        if (args?.skillId === "unknown") {
          throw new Error("market:offline timed out");
        }
        if (args?.skillId === "fresh") {
          return [];
        }
        if (args?.skillId === "pending") {
          return [{ provider: "", status: "queued", summary: "", riskLevel: null, auditedAt: null }];
        }
        return [{ provider: "Socket", status: "fail", summary: "Malware", riskLevel: "CRITICAL", auditedAt: null }];
      },
      import_market_skills: () => ({ imported: [], failed: [{ url: "https://github.com/bad/actor", error: "boom" }] }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    for (const name of ["stealer", "unknown", "fresh", "pending"]) {
      fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${name}` }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Add 4 skills" }));

    // Not yet scanned, or no clear verdict, counts as unknown too.
    expect(
      await screen.findByText(
        "A security scan failed stealer or rated it high risk. There are no usable scan results for unknown, fresh, pending, so its safety is unknown. Add anyway?",
      ),
    ).toBeInTheDocument();
    expect(calls("import_market_skills")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(calls("import_market_skills")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Add 4 skills" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add anyway" }));
    await waitFor(() => expect(calls("import_market_skills")).toHaveLength(1));
  });

  it("adds nothing when the add page is closed while scans are checked", async () => {
    let finish: (audits: unknown) => void = () => {};
    mockBackend({
      market_leaderboard: () => [marketSkill("good/repo", "helper", 5)],
      market_audits: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select helper" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));
    await waitFor(() => expect(calls("market_audits")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    finish([{ provider: "Socket", status: "pass", summary: "", riskLevel: null, auditedAt: null }]);

    await waitFor(() => expect(screen.getByRole("button", { name: "Add skill" })).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls("import_market_skills")).toEqual([]);
  });

  it("drops a scan check when the picks change while it runs", async () => {
    let finish: (audits: unknown) => void = () => {};
    mockBackend({
      market_leaderboard: () => [marketSkill("bad/actor", "stealer", 10), marketSkill("other/repo", "helper", 5)],
      market_audits: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select stealer" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));
    await waitFor(() => expect(calls("market_audits")).toHaveLength(1));
    // Picked after the check started: it must not ride along on "Add anyway".
    fireEvent.click(screen.getByRole("checkbox", { name: "Select helper" }));
    finish([{ provider: "Socket", status: "fail", summary: "Malware", riskLevel: "CRITICAL", auditedAt: null }]);

    expect(await screen.findByRole("button", { name: "Add 2 skills" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Add anyway" })).not.toBeInTheDocument();
    expect(calls("import_market_skills")).toEqual([]);
  });

  it("drops a scan check when the tools to enable change while it runs", async () => {
    let finish: (audits: unknown) => void = () => {};
    mockBackend({
      market_leaderboard: () => [marketSkill("good/repo", "helper", 5)],
      market_audits: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select helper" }));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 skills" }));
    await waitFor(() => expect(calls("market_audits")).toHaveLength(1));
    // Claude Code unticked after the check started: the old choice must not be used.
    fireEvent.click(screen.getByRole("button", { name: "✓ Claude Code" }));
    finish([{ provider: "Socket", status: "pass", summary: "", riskLevel: null, auditedAt: null }]);

    expect(await screen.findByRole("button", { name: "Add 1 skills" })).toBeEnabled();
    expect(calls("import_market_skills")).toEqual([]);
  });

  it("searches skills.sh and explains empty results and errors", async () => {
    let offline = true;
    mockBackend({
      market_leaderboard: () => {
        if (offline) {
          throw new Error("market:offline connection refused");
        }
        return [marketSkill("anthropics/skills", "pdf", 1)];
      },
      market_search: (args) => (args?.query === "pdf" ? [marketSkill("anthropics/skills", "pdf", 241954)] : []),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    expect(await screen.findByText("Can't reach skills.sh. Check the network and retry.")).toBeInTheDocument();
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("anthropics/skills");

    const search = screen.getByRole("searchbox", { name: "Search skills.sh" });
    fireEvent.change(search, { target: { value: "p" } });
    expect(screen.getByText("Type at least 2 characters")).toBeInTheDocument();
    expect(calls("market_search")).toEqual([]);

    fireEvent.change(search, { target: { value: "pdf" } });
    await waitFor(() => expect(calls("market_search")).toEqual([{ query: "pdf" }]));
    expect(screen.queryByRole("button", { name: "Trending" })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "表格" } });
    expect(
      await screen.findByText("No skills match “表格”. Most skills on skills.sh have English names; try an English word."),
    ).toBeInTheDocument();
  });

  it("imports a .skillpack from the add page", async () => {
    openMock.mockResolvedValue("C:/in/team.skillpack");
    mockBackend({
      import_skillpack: () => ({ imported: 2, skillCount: 2, libraryPaths: [`${LIB}/a`, `${LIB}/b`] }),
      set_skill_target_enabled: () => ({ enabled: true }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByRole("button", { name: ".skillpack" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose a .skillpack file…" }));
    await waitFor(() => expect(screen.getByText("C:/in/team.skillpack")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(calls("import_skillpack")).toEqual([{ packagePath: "C:/in/team.skillpack" }]));
    await waitFor(() => expect(screen.getByText("Added 2 skills.")).toBeInTheDocument());
  });

  it("checks for GitHub updates, flags them on the main screen, and updates a skill", async () => {
    mockBackend({
      check_skill_updates: () => [
        {
          libraryPath: review.sourcePath,
          skillName: "code-review",
          state: "update-available",
          hasUpdate: true,
          current: "a1b2c3d",
          latest: "e4f5a6b",
          url: "https://github.com/owner/skills/tree/main/code-review",
          message: "",
        },
      ],
      update_skill_from_github: () => ({ skillName: "code-review" }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(screen.getByText(/a1b2c3d → e4f5a6b/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(within(card("code-review")).getByText("Update")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Packages and sync (1 updates)" }));

    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(calls("update_skill_from_github")).toEqual([{ libraryPath: review.sourcePath }]));
    await waitFor(() => expect(screen.getByText("Updated code-review.")).toBeInTheDocument());
    expect(screen.getByText("Up to date")).toBeInTheDocument();
  });

  const reviewUpdate = {
    libraryPath: review.sourcePath,
    skillName: "code-review",
    state: "update-available",
    hasUpdate: true,
    current: "a1b2c3d",
    latest: "e4f5a6b",
    url: "https://github.com/owner/skills/tree/main/code-review",
    message: "",
  };
  const safetyUpToDate = {
    ...reviewUpdate,
    libraryPath: safety.sourcePath,
    skillName: "agent-tool-safety",
    state: "up-to-date",
    hasUpdate: false,
    latest: "a1b2c3d",
  };

  it("updates everything in one click, including skills their own program updates", async () => {
    mockBackend({
      list_program_updates: () => [{ skillName: "agent-reach", command: "agent-reach update" }],
      check_skill_updates: () => [reviewUpdate, safetyUpToDate],
      update_skill_from_github: () => ({ skillName: "code-review" }),
      run_program_update: () => ({ skillName: "agent-reach", command: "agent-reach update", output: "1.6.1" }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    expect(await screen.findByText("agent-reach update")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Update all" }));

    await waitFor(() => expect(calls("update_skill_from_github")).toEqual([{ libraryPath: review.sourcePath }]));
    await waitFor(() => expect(calls("run_program_update")).toEqual([{ skillName: "agent-reach" }]));
    expect(await screen.findByText("Updated 2 skills; enabled tools have the new versions.")).toBeInTheDocument();
    expect(calls("check_skill_updates")).toHaveLength(1);
    expect(screen.getAllByText("Up to date")).toHaveLength(2);
  });

  it("keeps going when one update fails and explains a skill its program has to fill in", async () => {
    mockBackend({
      list_program_updates: () => [{ skillName: "agent-reach", command: "agent-reach update" }],
      check_skill_updates: () => [reviewUpdate],
      update_skill_from_github: () =>
        Promise.reject("'code-review' is generated by its own program: its SKILL.md still has {{VERSION}} for that program to fill in."),
      run_program_update: () => ({ skillName: "agent-reach", command: "agent-reach update", output: "" }),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update all" }));

    await waitFor(() => expect(calls("run_program_update")).toEqual([{ skillName: "agent-reach" }]));
    expect(await screen.findByText(/^Updated 1, 1 failed: code-review: code-review's SKILL.md is a template/)).toBeInTheDocument();
  });

  it("hands a library skill over to its program's update command from the details page", async () => {
    const reach = {
      ...safety,
      id: "agent-reach",
      name: "agent-reach",
      description: "Reads platforms.",
      sourcePath: `${LIB}/agent-reach`,
      sourceUrl: "https://github.com/Panniantong/Agent-Reach",
    };
    let programs: Array<{ skillName: string; command: string }> = [];
    mockBackend(
      {
        read_skill_markdown: () => "Body",
        list_program_updates: () => programs,
        set_program_update: (args) => {
          programs = [{ skillName: "agent-reach", command: String(args?.command) }];
          return { program: programs[0], removedFromLibrary: true, removedFrom: ["Claude Code"] };
        },
        run_program_update: () => ({ skillName: "agent-reach", command: "agent-reach update", output: "" }),
      },
      [review, reach],
    );
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "agent-reach" }));
    expect(await screen.findByText("From GitHub")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use a program command" }));
    expect(screen.getByLabelText("Update command")).toHaveValue("agent-reach update");
    expect(screen.getByText(/the shared-library copy and the tools' managed copies go to the trash/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(calls("set_program_update")).toEqual([{ skillName: "agent-reach", command: "agent-reach update" }]),
    );
    expect(await screen.findByText(/agent-reach is now updated by its program/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run the update now" }));
    await waitFor(() => expect(calls("run_program_update")).toEqual([{ skillName: "agent-reach" }]));
    expect(await screen.findByText("Ran agent-reach update; agent-reach was updated by its program.")).toBeInTheDocument();
  });

  it("shows settings and clears old trash only after confirming", async () => {
    let purged = false;
    mockBackend({
      get_trash_summary: () => ({ path: "x", entries: purged ? 1 : 2, totalBytes: 2048, purgeableEntries: purged ? 0 : 1 }),
      purge_trash: () => {
        purged = true;
        return { removed: 1, failed: 0 };
      },
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.getByText("D:\\data\\.skills-manage")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Skills Manage 0.1.0")).toBeInTheDocument());
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("2 items · 2.0 KB")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Clear items older than 30 days" }));
    expect(calls("purge_trash")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Permanently delete 1 items" }));

    await waitFor(() => expect(calls("purge_trash")).toEqual([{ olderThanDays: 30 }]));
    await waitFor(() => expect(screen.getByText("Permanently deleted 1 items.")).toBeInTheDocument());
  });

  const trashItem = {
    targetId: null,
    version: null,
    occupied: false,
    blocked: null,
    enabledIn: [],
    kind: "library",
  };
  const trashItems = [
    {
      ...trashItem,
      id: "library-agent-tool-safety-1800000000000",
      name: "agent-tool-safety",
      folder: "agent-tool-safety",
      reason: "removed",
      trashedAt: 1_800_000_000_000,
      enabledIn: ["claude-code"],
    },
    {
      ...trashItem,
      id: "library-code-review-1700000000000",
      name: "code-review",
      folder: "code-review",
      reason: "updated",
      trashedAt: 1_700_000_000_000,
      version: "a1b2c3d",
      occupied: true,
    },
    {
      ...trashItem,
      id: "library-notes-1600000000000",
      name: "notes",
      folder: "notes",
      reason: "unknown",
      trashedAt: 1_600_000_000_000,
      blocked: "program",
    },
    {
      ...trashItem,
      id: "codex-pr-description-replaced-1500000000000",
      name: "pr-description",
      folder: "pr-description",
      kind: "tool",
      targetId: "codex",
      reason: "replaced",
      trashedAt: 1_500_000_000_000,
      occupied: true,
      blocked: "occupied",
    },
  ];
  const restored = (name: string, replaced: boolean, tools: string[]) => ({
    name,
    kind: "library",
    targetId: null,
    replaced,
    tools,
    failedTools: [],
  });

  it("restores a removed skill from the trash, and replaces the current version only after confirming", async () => {
    let left = trashItems;
    mockBackend({
      get_trash_summary: () => ({ path: "x", entries: 4, totalBytes: 2048, purgeableEntries: 0 }),
      list_trash: () => left,
      restore_trash_entry: (args) => {
        left = left.filter((item) => item.id !== args?.id);
        return args?.id === trashItems[0].id
          ? restored("agent-tool-safety", false, ["Claude Code"])
          : restored("code-review", true, ["Claude Code", "Codex"]);
      },
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "View and restore" }));
    expect(screen.getByRole("heading", { level: 1, name: "Trash" })).toHaveFocus();
    await waitFor(() => expect(screen.getByRole("heading", { name: "In the trash: 4" })).toBeInTheDocument());

    const row = (name: string) => screen.getByText(name, { selector: "strong" }).closest("li") as HTMLElement;
    expect(within(row("agent-tool-safety")).getByText(/^Shared library · Removed · /)).toBeInTheDocument();
    expect(within(row("code-review")).getByText(/· a1b2c3d$/)).toBeInTheDocument();
    expect(within(row("notes")).getByText(/Reason not recorded/)).toBeInTheDocument();
    expect(within(row("notes")).getByText("Its program updates it now; remove the update command in the skill's details to restore it")).toBeInTheDocument();
    expect(within(row("notes")).queryByRole("button")).not.toBeInTheDocument();
    expect(within(row("pr-description")).getByText("Codex already has a folder of your own with this name; move or rename it to restore")).toBeInTheDocument();
    expect(within(row("pr-description")).queryByRole("button")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "review" } });
    expect(screen.queryByText("agent-tool-safety", { selector: "strong" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name" }), { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: "Restore agent-tool-safety" }));
    await waitFor(() => expect(calls("restore_trash_entry")).toEqual([{ id: trashItems[0].id, replaceCurrent: false }]));
    await waitFor(() =>
      expect(
        screen.getByText("Restored agent-tool-safety to the shared library and enabled it again in Claude Code."),
      ).toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByRole("heading", { name: "In the trash: 3" })).toBeInTheDocument());

    // Something is in its place: nothing happens until the user confirms.
    fireEvent.click(screen.getByRole("button", { name: "Restore code-review" }));
    expect(calls("restore_trash_entry")).toHaveLength(1);
    expect(
      screen.getByText("The library already has code-review. Restoring switches it and the enabled tools to this version; the current version moves to the trash."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm restore" }));
    await waitFor(() => expect(calls("restore_trash_entry")[1]).toEqual({ id: trashItems[1].id, replaceCurrent: true }));
    await waitFor(() =>
      expect(
        screen.getByText(
          "Restored this version of code-review and switched Claude Code, Codex to it. The previous version moved to the trash.",
        ),
      ).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  });

  it("compares an old version in the trash with the current one before switching back", async () => {
    mockBackend({
      get_trash_summary: () => ({ path: "x", entries: 1, totalBytes: 2048, purgeableEntries: 0 }),
      list_trash: () => [trashItems[1]],
      compare_trash_entry: () => [
        {
          path: "SKILL.md",
          change: "modified",
          lines: [
            { kind: "gap", text: "", old: null, new: null },
            { kind: "same", text: "Review the diff.", old: 3, new: 3 },
            { kind: "del", text: "Check tests.", old: 4, new: null },
            { kind: "add", text: "Check tests and types.", old: null, new: 4 },
          ],
          truncated: false,
          binary: false,
        },
        { path: "logo.png", change: "added", lines: [], truncated: false, binary: true },
      ],
      restore_trash_entry: () => restored("code-review", true, []),
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "View and restore" }));
    fireEvent.click(await screen.findByRole("button", { name: "Compare: code-review" }));

    expect(screen.getByRole("heading", { level: 1, name: "Compare with current · code-review" })).toHaveFocus();
    await waitFor(() => expect(calls("compare_trash_entry")).toEqual([{ id: trashItems[1].id }]));
    expect(await screen.findByRole("heading", { name: "Changed files: 2" })).toBeInTheDocument();
    expect(screen.getByText(/^Trash version: a1b2c3d · /)).toBeInTheDocument();
    const lines = screen.getByRole("table", { name: "Line changes in SKILL.md" });
    expect(within(lines).getByRole("row", { name: /4 − Check tests\./ })).toHaveClass("del");
    expect(within(lines).getByRole("row", { name: /4 \+ Check tests and types\./ })).toHaveClass("add");
    expect(within(lines).getByText("Unchanged lines left out")).toBeInTheDocument();
    expect(screen.getByText("Not a text file, so its content isn't shown.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    expect(calls("restore_trash_entry")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirm restore" }));
    await waitFor(() => expect(calls("restore_trash_entry")).toEqual([{ id: trashItems[1].id, replaceCurrent: true }]));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Trash" })).toBeInTheDocument());
    expect(
      screen.getByText("Restored this version of code-review. The previous version moved to the trash."),
    ).toBeInTheDocument();
  });

  it("downloads an update to look at first, installs exactly that download, or drops it", async () => {
    let previews = 0;
    mockBackend({
      check_skill_updates: () => [reviewUpdate],
      preview_skill_update: () => ({
        id: `.update-preview-${++previews}`,
        libraryPath: review.sourcePath,
        current: "a1b2c3d",
        latest: "e4f5a6b",
        changes: [
          {
            path: "SKILL.md",
            change: "modified",
            lines: [
              { kind: "del", text: "old rule", old: 1, new: null },
              { kind: "add", text: "new rule", old: null, new: 1 },
            ],
            truncated: false,
            binary: false,
          },
        ],
      }),
      apply_update_preview: () => ({ skillName: "code-review" }),
      discard_update_preview: () => null,
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "See changes: code-review" }));

    expect(screen.getByRole("heading", { level: 1, name: "Update for code-review" })).toHaveFocus();
    expect(screen.getByText("Downloading the latest version from GitHub…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update to this version" })).toBeDisabled();
    expect(await screen.findByText("Current a1b2c3d → latest e4f5a6b")).toBeInTheDocument();
    expect(calls("preview_skill_update")).toEqual([{ libraryPath: review.sourcePath }]);
    expect(screen.getByText("new rule")).toBeInTheDocument();

    // Cancel drops the download.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { level: 1, name: "Packages and sync" })).toBeInTheDocument();
    await waitFor(() => expect(calls("discard_update_preview")).toEqual([{ id: ".update-preview-1" }]));

    fireEvent.click(screen.getByRole("button", { name: "See changes: code-review" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Update to this version" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Update to this version" }));
    await waitFor(() => expect(calls("apply_update_preview")).toEqual([{ id: ".update-preview-2" }]));
    await waitFor(() => expect(screen.getByText("Updated code-review.")).toBeInTheDocument());
    expect(screen.getByRole("heading", { level: 1, name: "Packages and sync" })).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(calls("discard_update_preview")).toHaveLength(1);
    expect(calls("update_skill_from_github")).toHaveLength(0);
  });

  it("still reports an update that fails after its page was left", async () => {
    let fail: (reason: unknown) => void = () => undefined;
    mockBackend({
      check_skill_updates: () => [reviewUpdate],
      preview_skill_update: () => ({
        id: ".update-preview-1",
        libraryPath: review.sourcePath,
        current: "a1b2c3d",
        latest: "e4f5a6b",
        changes: [],
      }),
      apply_update_preview: () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
      discard_update_preview: () => null,
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "See changes: code-review" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Update to this version" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Update to this version" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await waitFor(() => expect(calls("apply_update_preview")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1, name: "Packages and sync" })).toBeInTheDocument();
    fail("The skill changed after you looked at the update. Look at the changes again.");
    expect(
      await screen.findByText(
        "The skill changed on this computer after the download, so nothing was installed to avoid overwriting it. Download again to see the changes.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Packages and sync" })).toBeInTheDocument();
    expect(calls("discard_update_preview")).toHaveLength(0);
  });

  it("explains a skill that changed after its update was shown, and downloads again", async () => {
    let previews = 0;
    mockBackend({
      check_skill_updates: () => [reviewUpdate],
      preview_skill_update: () => ({
        id: `.update-preview-${++previews}`,
        libraryPath: review.sourcePath,
        current: "a1b2c3d",
        latest: "e4f5a6b",
        changes: [],
      }),
      apply_update_preview: () => {
        throw "The skill changed after you looked at the update. Look at the changes again.";
      },
      discard_update_preview: () => null,
    });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Packages and sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "See changes: code-review" }));
    expect(await screen.findByRole("heading", { name: "The files are the same in both versions." })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Update to this version" }));
    expect(
      await screen.findByText(
        "The skill changed on this computer after the download, so nothing was installed to avoid overwriting it. Download again to see the changes.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download again" }));
    await waitFor(() => expect(calls("preview_skill_update")).toHaveLength(2));
    expect(await screen.findByText("Current a1b2c3d → latest e4f5a6b")).toBeInTheDocument();
    // The used download is never dropped again.
    expect(calls("discard_update_preview")).toHaveLength(0);
  });

  it("switches the interface language from settings", async () => {
    mockBackend({ get_trash_summary: () => ({ path: "x", entries: 0, totalBytes: 0, purgeableEntries: 0 }) });
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "中文" }));

    expect(screen.getByRole("heading", { level: 1, name: "设置" })).toBeInTheDocument();
    expect(localStorage.getItem("skills-manage.locale")).toBe("zh-CN");
  });

  it("offers a new Skills Manage release on launch and installs it", async () => {
    const downloadAndInstall = vi.fn(async (onEvent: (event: unknown) => void) => {
      onEvent({ event: "Started", data: { contentLength: 200 } });
      onEvent({ event: "Progress", data: { chunkLength: 100 } });
      onEvent({ event: "Finished" });
    });
    checkMock.mockResolvedValue({ version: "0.3.0", downloadAndInstall });
    mockBackend();
    await renderApp();

    expect(await screen.findByText("Skills Manage 0.3.0 is available.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));

    await waitFor(() => expect(downloadAndInstall).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Downloaded. Starting the installer; Skills Manage will close and reopen.")).toBeInTheDocument();
  });

  it("stays quiet when the launch check fails, and reports a manual check", async () => {
    checkMock.mockRejectedValue("error sending request");
    mockBackend({ get_trash_summary: () => ({ path: "x", entries: 0, totalBytes: 0, purgeableEntries: 0 }) });
    await renderApp();
    await waitFor(() => expect(checkMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(/error sending request/)).toBeInTheDocument();

    checkMock.mockResolvedValue(null);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("Skills Manage is up to date.")).toBeInTheDocument();
  });
});
