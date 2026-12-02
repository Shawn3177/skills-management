import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { TFunction } from "../i18n/useLocale";
import type { FileChange } from "../lib/api";

const SIGN = { add: "+", del: "−", same: " " } as const;

/**
 * What changed between two versions of a skill: one collapsible block per
 * file, SKILL.md open. Added and removed lines carry a + or − sign, not only
 * a colour.
 */
export function DiffView({
  t,
  changes,
  legend,
  aside,
}: {
  t: TFunction;
  changes: FileChange[];
  /** Which side the − and + lines come from. */
  legend: string;
  /** Shown next to the heading, such as the two versions. */
  aside?: ReactNode;
}) {
  return (
    <section className="panel diff-panel" aria-labelledby="diff-heading">
      <div className="panel-head">
        <h2 id="diff-heading">{changes.length === 0 ? t("diff.none") : t("diff.files", { count: changes.length })}</h2>
        {aside}
      </div>
      {changes.length > 0 ? <p className="field-hint">{legend}</p> : null}
      <ul className="diff-files">
        {changes.map((file) => (
          <li key={file.path}>
            <FileBlock t={t} file={file} open={file.path === "SKILL.md" || changes.length === 1} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function FileBlock({ t, file, open }: { t: TFunction; file: FileChange; open: boolean }) {
  const added = file.lines.filter((line) => line.kind === "add").length;
  const removed = file.lines.filter((line) => line.kind === "del").length;
  return (
    <details className="diff-file" open={open}>
      <summary>
        <ChevronRight className="diff-chevron" size={14} strokeWidth={2} aria-hidden="true" />
        <span className={`diff-badge ${file.change}`}>{t(`diff.${file.change}`)}</span>
        <span className="diff-path mono">{file.path}</span>
        {file.lines.length > 0 ? (
          <span className="diff-counts mono small">
            <span className="diff-count-add">+{added}</span> <span className="diff-count-del">−{removed}</span>
          </span>
        ) : null}
      </summary>
      {file.binary ? (
        <p className="field-hint diff-note">{t("diff.binary")}</p>
      ) : file.lines.length === 0 && file.truncated ? (
        <p className="field-hint diff-note">{t("diff.tooLarge")}</p>
      ) : (
        <>
          <table className="diff-table">
            <caption className="sr-only">{t("diff.linesLabel", { path: file.path })}</caption>
            {/* Column widths here, not on the cells: a fixed table takes them from its first row. */}
            <colgroup>
              <col className="ln" />
              <col className="ln" />
              <col className="sign" />
              <col />
            </colgroup>
            <tbody>
              {file.lines.map((line, index) =>
                line.kind === "gap" ? (
                  <tr key={index} className="gap">
                    <td colSpan={4}>{t("diff.gap")}</td>
                  </tr>
                ) : (
                  <tr key={index} className={line.kind}>
                    <td className="ln">{line.old ?? ""}</td>
                    <td className="ln">{line.new ?? ""}</td>
                    <td className="sign">{SIGN[line.kind]}</td>
                    <td className="code">{line.text}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
          {file.truncated ? <p className="field-hint diff-note">{t("diff.truncated")}</p> : null}
        </>
      )}
    </details>
  );
}
