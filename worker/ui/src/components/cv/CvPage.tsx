// The A4 page. Renders the CV document with the SAME markup and stylesheet
// the PDF uses (worker/src/cv/doc.ts), so the app shows what will print. In
// edit mode every text is edited in place; structure controls sit in the
// page margins. In review mode it shows an AI proposal as a diff.
import React, { createElement, useLayoutEffect, useRef } from "react";
import {
  CV_CSS,
  contactHref,
  contactLabel,
  newId,
  smallCapsParts,
  type CvDoc,
  type CvEntry,
  type CvSection,
  type CvSectionKind,
} from "../../../../src/cv/doc";

export type ChangeMap = Map<string, { before: string[]; after: string[] }>;
export const changeKey = (sectionId: string, entryId: string | undefined, field: string) => `${sectionId}|${entryId ?? ""}|${field}`;

// ---------------------------------------------------------------------------
// inline editable text
// ---------------------------------------------------------------------------

let pendingFocus: { id: string; at: "start" | "end" } | null = null;
export function requestFocus(id: string, at: "start" | "end" = "end") {
  pendingFocus = { id, at };
}

function caretSplit(el: HTMLElement): [string, string] {
  const full = el.textContent ?? "";
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return [full, ""];
  const r = sel.getRangeAt(0);
  const pre = r.cloneRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  const before = pre.toString();
  return [before, full.slice(before.length + r.toString().length)];
}

interface EditableProps {
  value: string;
  editable: boolean;
  onCommit: (v: string) => void;
  placeholder?: string;
  className?: string;
  as?: "span" | "div" | "li" | "h1" | "h2" | "p";
  multiline?: boolean;
  fid?: string;
  /** Enter: split at the caret (bullets / contact items). */
  onSplit?: (before: string, after: string) => void;
  /** Backspace in an empty field. */
  onRemove?: () => void;
}

const Editable: React.FC<EditableProps> = ({ value, editable, onCommit, placeholder, className, as = "span", multiline, fid, onSplit, onRemove }) => {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (document.activeElement !== el && el.textContent !== value) el.textContent = value;
    if (fid && pendingFocus?.id === fid) {
      const at = pendingFocus.at;
      pendingFocus = null;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(at === "start");
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  });
  if (!editable) return createElement(as, { className }, value);
  const read = () => {
    const raw = (ref.current?.innerText ?? "").replace(/ /g, " ");
    return multiline ? raw.replace(/[ \t]+\n/g, "\n").trim() : raw.replace(/\s+/g, " ").trim();
  };
  return createElement(as, {
    ref,
    className: `${className ?? ""} cv-ed`,
    contentEditable: true,
    suppressContentEditableWarning: true,
    spellCheck: true,
    role: "textbox",
    "aria-label": placeholder,
    "data-ph": placeholder,
    onBlur: () => {
      const v = read();
      if (v !== value) onCommit(v);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const el = e.currentTarget;
      if (e.key === "Enter" && !(multiline && e.shiftKey)) {
        e.preventDefault();
        if (onSplit) {
          const [before, after] = caretSplit(el);
          el.textContent = before.trim();
          onSplit(before.replace(/\s+/g, " ").trim(), after.replace(/\s+/g, " ").trim());
        } else el.blur();
      } else if (e.key === "Backspace" && onRemove && !(el.textContent ?? "").length) {
        e.preventDefault();
        onRemove();
      } else if (e.key === "Escape") {
        el.textContent = value;
        el.blur();
      }
    },
    onPaste: (e: React.ClipboardEvent<HTMLElement>) => {
      e.preventDefault();
      const text = e.clipboardData.getData("text/plain");
      document.execCommand("insertText", false, multiline ? text : text.replace(/\s*\n\s*/g, " "));
    },
  });
};

// ---------------------------------------------------------------------------
// margin tools
// ---------------------------------------------------------------------------

const Tool: React.FC<{ label: string; onClick: () => void; children: React.ReactNode; danger?: boolean; disabled?: boolean }> = ({ label, onClick, children, danger, disabled }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    disabled={disabled}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={["cv-tool", danger ? "cv-tool-danger" : ""].join(" ")}
  >
    {children}
  </button>
);

const ICON = {
  up: <svg viewBox="0 0 12 12" width="11" height="11"><path d="M6 2.5 2.5 6.5h7z" fill="currentColor" /></svg>,
  down: <svg viewBox="0 0 12 12" width="11" height="11"><path d="M6 9.5 2.5 5.5h7z" fill="currentColor" /></svg>,
  plus: <svg viewBox="0 0 12 12" width="11" height="11"><path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
  x: <svg viewBox="0 0 12 12" width="11" height="11"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
};

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

interface CvPageProps {
  doc: CvDoc;
  editable: boolean;
  onChange?: (next: CvDoc) => void;
  changes?: ChangeMap | null;
  pageRef?: React.Ref<HTMLDivElement>;
}

const clone = (d: CvDoc): CvDoc => JSON.parse(JSON.stringify(d)) as CvDoc;

function move<T>(arr: T[], i: number, d: number) {
  const j = i + d;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

const PLACEHOLDERS: Record<string, { title: string; right: string; sub: string; subRight: string }> = {
  education: { title: "School", right: "Location", sub: "Degree", subRight: "Dates" },
  experience: { title: "Role", right: "Dates", sub: "Company", subRight: "Location" },
  projects: { title: "Project", right: "Dates", sub: "Subtitle", subRight: "Location" },
  other: { title: "Title", right: "Dates", sub: "Subtitle", subRight: "Location" },
};

export function blankEntry(kind: CvSectionKind): CvEntry {
  return { id: newId("e"), title: "", bullets: kind === "other" ? [] : [""] };
}

export const CvPage: React.FC<CvPageProps> = ({ doc, editable, onChange, changes, pageRef }) => {
  const edit = (fn: (d: CvDoc) => void) => {
    if (!onChange) return;
    const next = clone(doc);
    fn(next);
    onChange(next);
  };
  const secAt = (d: CvDoc, id: string) => d.sections.find((s) => s.id === id)!;
  const entAt = (d: CvDoc, sid: string, eid: string) => secAt(d, sid).entries!.find((e) => e.id === eid)!;
  const show = (v: string | undefined) => editable || Boolean(v);

  const bulletList = (s: CvSection, e: CvEntry) => {
    const ch = changes?.get(changeKey(s.id, e.id, "bullets"));
    if (ch) {
      const before = new Set(ch.before);
      const after = new Set(ch.after);
      return (
        <ul className="jr-bullets">
          {ch.after.map((b, i) => (
            <li key={`a${i}`} className={before.has(b) ? "" : "cv-add"}>{b}</li>
          ))}
          {ch.before.filter((b) => !after.has(b)).map((b, i) => (
            <li key={`d${i}`} className="cv-del">{b}</li>
          ))}
        </ul>
      );
    }
    if (!e.bullets.length) return null;
    return (
      <ul className="jr-bullets">
        {e.bullets.map((b, i) => (
          <li key={`${e.id}:${i}`} className={editable ? "cv-bullet" : undefined}>
            <Editable
              value={b}
              editable={editable}
              placeholder="Describe an achievement…"
              fid={`${e.id}:b:${i}`}
              onCommit={(v) => edit((d) => {
                entAt(d, s.id, e.id).bullets[i] = v;
              })}
              onSplit={(before, after) => {
                requestFocus(`${e.id}:b:${i + 1}`, "start");
                edit((d) => {
                  entAt(d, s.id, e.id).bullets.splice(i, 1, before, after);
                });
              }}
              onRemove={() => {
                if (i > 0) requestFocus(`${e.id}:b:${i - 1}`);
                edit((d) => {
                  entAt(d, s.id, e.id).bullets.splice(i, 1);
                });
              }}
            />
          </li>
        ))}
      </ul>
    );
  };

  const entry = (s: CvSection, e: CvEntry, i: number, count: number) => {
    const ph = PLACEHOLDERS[s.kind] ?? PLACEHOLDERS.other;
    const field = (k: "title" | "titleNote" | "right" | "sub" | "subRight", placeholder: string, className?: string) =>
      show(e[k]) ? (
        <Editable
          value={e[k] ?? ""}
          editable={editable}
          placeholder={placeholder}
          className={className}
          fid={`${e.id}:${k}`}
          onCommit={(v) => edit((d) => {
            const t = entAt(d, s.id, e.id);
            if (v) t[k] = v;
            else if (k === "title") t.title = "";
            else delete t[k];
            if (k === "titleNote") t.stack = v ? v.split(/\s*,\s*/).filter(Boolean) : undefined;
          })}
        />
      ) : null;
    const hasSub = editable || e.sub || e.subRight;
    return (
      <li key={e.id} className={["jr-entry", editable ? "cv-hover" : ""].join(" ")}>
        {editable && (
          <div className="cv-tools cv-tools-right">
            <Tool label="Move up" onClick={() => edit((d) => move(secAt(d, s.id).entries!, i, -1))} disabled={i === 0}>{ICON.up}</Tool>
            <Tool label="Move down" onClick={() => edit((d) => move(secAt(d, s.id).entries!, i, 1))} disabled={i === count - 1}>{ICON.down}</Tool>
            <Tool
              label="Add bullet"
              onClick={() => {
                requestFocus(`${e.id}:b:${e.bullets.length}`);
                edit((d) => entAt(d, s.id, e.id).bullets.push(""));
              }}
            >{ICON.plus}</Tool>
            <Tool label="Remove entry" danger onClick={() => edit((d) => {
              const sec = secAt(d, s.id);
              sec.entries = sec.entries!.filter((x) => x.id !== e.id);
            })}>{ICON.x}</Tool>
          </div>
        )}
        {s.kind === "projects" ? (
          <div className="jr-row jr-proj">
            <span>
              {field("title", ph.title, "jr-title")}
              {show(e.titleNote) && <> | {field("titleNote", "Stack", "jr-note")}</>}
            </span>
            <span>{field("right", ph.right)}</span>
          </div>
        ) : (
          <div className="jr-row">
            {field("title", ph.title, "jr-title")}
            <span>{field("right", ph.right)}</span>
          </div>
        )}
        {(s.kind === "projects" ? e.sub || e.subRight : hasSub) ? (
          <div className="jr-row jr-sub">
            <span>{field("sub", ph.sub)}</span>
            <span>{field("subRight", ph.subRight)}</span>
          </div>
        ) : null}
        {bulletList(s, e)}
      </li>
    );
  };

  const section = (s: CvSection, i: number) => {
    const tools = editable && (
      <div className="cv-tools cv-tools-left">
        <Tool label="Move section up" onClick={() => edit((d) => move(d.sections, i, -1))} disabled={i === 0}>{ICON.up}</Tool>
        <Tool label="Move section down" onClick={() => edit((d) => move(d.sections, i, 1))} disabled={i === doc.sections.length - 1}>{ICON.down}</Tool>
        {s.kind !== "summary" && (
          <Tool
            label={s.kind === "skills" ? "Add skill group" : "Add entry"}
            onClick={() => {
              if (s.kind === "skills") {
                requestFocus(`${s.id}:g:${(s.groups ?? []).length}`);
                edit((d) => (secAt(d, s.id).groups ??= []).push({ group: "", items: [] }));
              } else {
                const e = blankEntry(s.kind);
                requestFocus(`${e.id}:title`);
                edit((d) => (secAt(d, s.id).entries ??= []).push(e));
              }
            }}
          >{ICON.plus}</Tool>
        )}
        <Tool label="Remove section" danger onClick={() => edit((d) => {
          d.sections = d.sections.filter((x) => x.id !== s.id);
        })}>{ICON.x}</Tool>
      </div>
    );
    const heading = !editable ? (
      <h2 className="jr-h">
        {smallCapsParts(s.heading).map((p, pi) =>
          p.space ? " " : (
            <React.Fragment key={pi}>
              {p.cap}
              {p.rest && <span className="jr-sc">{p.rest}</span>}
            </React.Fragment>
          )
        )}
      </h2>
    ) : (
      <Editable
        as="h2"
        className="jr-h"
        value={s.heading}
        editable={editable}
        placeholder="Section"
        fid={`${s.id}:h`}
        onCommit={(v) => edit((d) => {
          secAt(d, s.id).heading = v;
        })}
      />
    );

    let body: React.ReactNode = null;
    if (s.kind === "summary") {
      const ch = changes?.get(changeKey(s.id, undefined, "text"));
      if (!editable && !s.text && !ch) return null;
      body = ch ? (
        <p className="jr-text"><span className="cv-del">{ch.before[0]}</span> <span className="cv-add">{ch.after[0]}</span></p>
      ) : (
        <Editable as="p" className="jr-text" multiline value={s.text ?? ""} editable={editable} placeholder="A short summary of who you are and what you do best…" fid={`${s.id}:text`}
          onCommit={(v) => edit((d) => {
            secAt(d, s.id).text = v;
          })} />
      );
    } else if (s.kind === "skills") {
      const groups = s.groups ?? [];
      if (!editable && !groups.some((g) => g.items.length)) return null;
      body = (
        <div className="jr-skills">
          {groups.map((g, gi) => {
            const ch = changes?.get(changeKey(s.id, undefined, "skills"));
            const changed = ch && g.items.join("|") === ch.after.join("|");
            if (!editable && !g.items.length) return null;
            return (
              <div key={gi} className={[editable ? "cv-hover cv-line" : "", changed ? "cv-chg" : ""].join(" ")}>
                <b>
                  <Editable value={g.group} editable={editable} placeholder="Group" fid={`${s.id}:g:${gi}`}
                    onCommit={(v) => edit((d) => {
                      secAt(d, s.id).groups![gi].group = v;
                    })} />
                </b>
                :{" "}
                <Editable value={g.items.join(", ")} editable={editable} placeholder="Skill, skill, skill" fid={`${s.id}:gi:${gi}`}
                  onCommit={(v) => edit((d) => {
                    secAt(d, s.id).groups![gi].items = v.split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean);
                  })} />
                {editable && (
                  <div className="cv-tools cv-tools-right">
                    <Tool label="Move up" disabled={gi === 0} onClick={() => edit((d) => move(secAt(d, s.id).groups!, gi, -1))}>{ICON.up}</Tool>
                    <Tool label="Move down" disabled={gi === groups.length - 1} onClick={() => edit((d) => move(secAt(d, s.id).groups!, gi, 1))}>{ICON.down}</Tool>
                    <Tool label="Remove group" danger onClick={() => edit((d) => {
                      secAt(d, s.id).groups!.splice(gi, 1);
                    })}>{ICON.x}</Tool>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      );
    } else {
      const entries = s.entries ?? [];
      const lines = s.lines ?? [];
      const ch = changes?.get(changeKey(s.id, undefined, "lines"));
      if (!editable && !entries.length && !lines.length && !ch) return null;
      body = (
        <>
          {entries.length > 0 && <ul className="jr-list">{entries.map((e, ei) => entry(s, e, ei, entries.length))}</ul>}
          {ch ? (
            <ul className="jr-lines">
              {ch.after.map((l, li) => <li key={`a${li}`} className={ch.before.includes(l) ? "" : "cv-add"}>{l}</li>)}
              {ch.before.filter((l) => !ch.after.includes(l)).map((l, li) => <li key={`d${li}`} className="cv-del">{l}</li>)}
            </ul>
          ) : (lines.length > 0 || (editable && s.kind === "other" && !entries.length)) ? (
            <ul className="jr-lines">
              {(lines.length ? lines : [""]).map((l, li) => (
                <li key={`${s.id}:l:${li}`}>
                  <Editable value={l} editable={editable} placeholder="One line per item…" fid={`${s.id}:l:${li}`}
                    onCommit={(v) => edit((d) => {
                      const sec = secAt(d, s.id);
                      sec.lines = [...(sec.lines ?? [])];
                      sec.lines[li] = v;
                      sec.lines = sec.lines.filter((x, xi) => x || xi === li);
                    })}
                    onSplit={(before, after) => {
                      requestFocus(`${s.id}:l:${li + 1}`, "start");
                      edit((d) => {
                        const sec = secAt(d, s.id);
                        sec.lines = [...(sec.lines ?? [""])];
                        sec.lines.splice(li, 1, before, after);
                      });
                    }}
                    onRemove={() => {
                      if (li > 0) requestFocus(`${s.id}:l:${li - 1}`);
                      edit((d) => {
                        secAt(d, s.id).lines?.splice(li, 1);
                      });
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </>
      );
    }
    return (
      <section key={s.id} className={["jr-section", editable ? "cv-hover cv-sec" : ""].join(" ")}>
        {tools}
        {heading}
        {body}
      </section>
    );
  };

  const contact = doc.contact.length ? doc.contact : editable ? [""] : [];
  return (
    <div className="jr-page" ref={pageRef}>
      <style>{CV_CSS}</style>
      <header className="jr-head">
        <Editable as="h1" className="jr-name" value={doc.name} editable={editable} placeholder="Your Name" fid="name"
          onCommit={(v) => edit((d) => {
            d.name = v;
          })} />
        {contact.length > 0 && (
          <div className="jr-contact">
            {contact.map((c, i) => {
              const href = contactHref(c);
              return (
                <React.Fragment key={i}>
                  {i > 0 && <span className="jr-sep">|</span>}
                  {editable ? (
                    <Editable value={c} editable placeholder="email · phone · link" fid={`contact:${i}`}
                      onCommit={(v) => edit((d) => {
                        d.contact = [...(d.contact.length ? d.contact : [""])];
                        d.contact[i] = v;
                        d.contact = d.contact.filter(Boolean);
                      })}
                      onSplit={(before, after) => {
                        requestFocus(`contact:${i + 1}`, "start");
                        edit((d) => {
                          d.contact = [...(d.contact.length ? d.contact : [""])];
                          d.contact.splice(i, 1, before, after);
                        });
                      }}
                      onRemove={() => {
                        if (i > 0) requestFocus(`contact:${i - 1}`);
                        edit((d) => {
                          d.contact.splice(i, 1);
                        });
                      }}
                    />
                  ) : href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer">{contactLabel(c)}</a>
                  ) : (
                    c
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}
      </header>
      {doc.sections.map(section)}
    </div>
  );
};

/** Editor-only styles (never printed). */
export const CV_EDITOR_CSS = `
.cv-sheet{width:210mm;min-height:297mm;padding:12.7mm 12.7mm 12mm;background:#fff;position:relative;
  box-shadow:0 0 0 1px rgba(17,17,26,.06),0 2px 6px -2px rgba(17,17,26,.08),0 24px 60px -24px rgba(30,40,70,.28);border-radius:3px;}
.cv-break{position:absolute;left:0;right:0;height:0;border-top:1px dashed rgba(30,91,255,.45);pointer-events:none;}
.cv-break>span{position:absolute;right:8px;top:-9px;font:600 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;color:#1E5BFF;background:#fff;padding:2px 5px;border-radius:5px;box-shadow:0 0 0 1px rgba(30,91,255,.25);}
.cv-ed{outline:none;border-radius:2px;transition:background-color .12s ease,box-shadow .12s ease;cursor:text;}
.cv-ed:hover{background:rgba(30,91,255,.055);}
.cv-ed:focus{background:rgba(30,91,255,.08);box-shadow:0 0 0 1.5px rgba(30,91,255,.55);}
.cv-ed:empty::before{content:attr(data-ph);color:#A3A3AD;font-style:italic;font-weight:400;}
span.cv-ed:empty{display:inline-block;min-width:3em;}
.jr-row>span:empty{display:none;}
.cv-hover{position:relative;}
.cv-tools{position:absolute;top:0;display:flex;flex-direction:column;gap:2px;opacity:0;pointer-events:none;transition:opacity .12s ease;z-index:2;}
.cv-tools-right{left:calc(100% + 6px);}
.cv-tools-left{right:calc(100% + 6px);top:2px;}
.cv-hover:hover>.cv-tools,.cv-hover:focus-within>.cv-tools{opacity:1;pointer-events:auto;}
.cv-tool{width:22px;height:22px;display:flex;align-items:center;justify-content:center;border-radius:7px;background:#fff;color:#5C5C66;
  box-shadow:0 0 0 1px rgba(17,17,26,.09),0 2px 6px -2px rgba(17,17,26,.18);font-family:system-ui;}
.cv-tool:hover{color:#0B0B0C;background:#F4F4F6;}
.cv-tool:disabled{opacity:.35;pointer-events:none;}
.cv-tool-danger:hover{color:#DC2626;background:#FEF2F2;}
.cv-add{background:rgba(16,185,129,.16);box-shadow:inset 0 -1px 0 rgba(16,185,129,.55);border-radius:2px;}
.cv-del{color:#B91C1C;text-decoration:line-through;text-decoration-thickness:1px;opacity:.75;}
.cv-chg{background:rgba(30,91,255,.08);border-radius:2px;}
.jr-bullets>li.cv-del::before,.jr-bullets>li.cv-add::before{color:#000;}
`;
