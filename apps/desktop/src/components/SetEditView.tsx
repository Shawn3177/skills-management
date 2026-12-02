import { useState } from "react";
import { Check, Search } from "lucide-react";
import type { TFunction } from "../i18n/useLocale";
import type { SkillSet } from "../lib/api";
import { filterSkills, folderName, type SkillRecord } from "../lib/skills";

type Props = {
  t: TFunction;
  /** The set being edited, or null for a new one. */
  set: SkillSet | null;
  /** Every saved set, to keep names unique. */
  sets: SkillSet[];
  library: SkillRecord[];
  saving: boolean;
  onSave: (name: string, skills: string[]) => void;
  onDelete: (set: SkillSet) => void;
  onCancel: () => void;
};

/** Name a set and pick its skills from the shared library. */
export function SetEditView({ t, set, sets, library, saving, onSave, onDelete, onCancel }: Props) {
  const [name, setName] = useState(set?.name ?? "");
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set((set?.skills ?? []).map((folder) => folder.toLowerCase())),
  );
  const [filter, setFilter] = useState("");
  const [tried, setTried] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const picked = library.filter((skill) => chosen.has(folderName(skill.sourcePath).toLowerCase()));
  const shown = filterSkills(library, filter);
  const trimmed = name.trim();
  const nameTaken = trimmed !== "" && sets.some((other) => other.id !== set?.id && other.name.toLowerCase() === trimmed.toLowerCase());
  // Shown next to their field: the skill list can push the bottom of the form out of view.
  const nameError = tried && trimmed === "" ? t("sets.nameRequired") : nameTaken ? t("sets.nameTaken") : null;
  const skillsError = tried && picked.length === 0 ? t("sets.skillsRequired") : null;

  function toggle(skill: SkillRecord) {
    const folder = folderName(skill.sourcePath).toLowerCase();
    setChosen((current) => {
      const next = new Set(current);
      if (!next.delete(folder)) {
        next.add(folder);
      }
      return next;
    });
  }

  function save() {
    setTried(true);
    if (trimmed === "" || nameTaken || picked.length === 0 || saving) {
      return;
    }
    onSave(
      trimmed,
      picked.map((skill) => folderName(skill.sourcePath)),
    );
  }

  return (
    <>
      <div className="page-body">
        <form
          className="panel"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <span className="field-hint">{t("sets.hint")}</span>
          <div className="field-group">
            <label className="field-label" htmlFor="set-name">
              {t("sets.name")}
            </label>
            <input
              id="set-name"
              className="text-input"
              value={name}
              placeholder={t("sets.namePlaceholder")}
              autoFocus={set === null}
              aria-invalid={nameError !== null}
              aria-describedby={nameError ? "set-name-error" : undefined}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            {nameError ? (
              <span className="warning-line error" id="set-name-error" role="alert">
                {nameError}
              </span>
            ) : null}
          </div>

          <div className="field-group">
            <span className="field-label" id="set-skills-label">
              {t("sets.skills")} <span className="muted">· {t("sets.selected", { count: picked.length })}</span>
            </span>
            {skillsError ? (
              <span className="warning-line error" role="alert">
                {skillsError}
              </span>
            ) : null}
            {library.length === 0 ? (
              <span className="field-hint">{t("sets.noLibrary")}</span>
            ) : (
              <>
                <label className="search-field set-filter">
                  <Search size={14} strokeWidth={2} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={t("sets.search")}
                    placeholder={t("sets.search")}
                    value={filter}
                    onChange={(event) => setFilter(event.currentTarget.value)}
                  />
                </label>
                <div className="candidate-list" role="group" aria-labelledby="set-skills-label">
                  {shown.map((skill) => (
                    <label className="candidate" key={skill.sourcePath}>
                      <input
                        type="checkbox"
                        checked={chosen.has(folderName(skill.sourcePath).toLowerCase())}
                        onChange={() => toggle(skill)}
                      />
                      <span>
                        <strong>{skill.name}</strong>
                        <small>{skill.health === "broken" ? t("card.broken") : skill.description}</small>
                      </span>
                    </label>
                  ))}
                  {shown.length === 0 ? <span className="field-hint">{t("sets.noMatch")}</span> : null}
                </div>
              </>
            )}
          </div>
        </form>
      </div>

      <footer className="page-footer">
        {set === null ? null : confirmingDelete ? (
          <span className="confirm-group">
            <button type="button" className="button danger" disabled={saving} onClick={() => onDelete(set)}>
              {t("sets.deleteConfirm")}
            </button>
            <button type="button" className="button quiet" onClick={() => setConfirmingDelete(false)}>
              {t("actions.cancel")}
            </button>
          </span>
        ) : (
          <button type="button" className="button text-danger" disabled={saving} onClick={() => setConfirmingDelete(true)}>
            {t("sets.delete")}
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="button ghost" onClick={onCancel}>
          {t("actions.cancel")}
        </button>
        <button type="button" className="button primary" disabled={saving} onClick={save}>
          <Check size={15} strokeWidth={2.4} aria-hidden="true" />
          {saving ? t("sets.saving") : t("sets.save")}
        </button>
      </footer>
    </>
  );
}
