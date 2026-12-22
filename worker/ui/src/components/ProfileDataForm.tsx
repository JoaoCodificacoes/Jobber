import React, { useState } from "react";
import { safeUrl } from "../lib/sanitize";

interface EducationRow {
  school: string;
  degree: string;
  location: string;
  startDate: string;
  endDate: string;
  present: boolean;
}

interface ExperienceRow {
  role: string;
  company: string;
  location: string;
  startDate: string;
  endDate: string;
  present: boolean;
  stack: string;
  bullets: string;
}

interface ProjectRow {
  name: string;
  location: string;
  stack: string;
  bullets: string;
}

interface SkillGroupRow {
  group: string;
  items: string;
}

interface FormState {
  name: string;
  email: string;
  phone: string;
  city: string;
  country: string;
  summary: string;
  links: string[];
  education: EducationRow[];
  experience: ExperienceRow[];
  projects: ProjectRow[];
  skills: SkillGroupRow[];
}

const DEFAULT_SKILL_GROUPS = ["Languages", "Frameworks", "Tools", "Other"];

function splitDates(raw: unknown): { startDate: string; endDate: string; present: boolean } {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { startDate: "", endDate: "", present: false };
  const parts = s.split(/\s*(?:–|—|\bto\b|\s-\s)\s*/i).map((p) => p.trim());
  if (parts.length >= 2) {
    const end = parts.slice(1).join(" – ");
    const present = /^(present|current|now|ongoing)$/i.test(end);
    return { startDate: parts[0], endDate: present ? "" : end, present };
  }
  return { startDate: s, endDate: "", present: false };
}

function joinDates(startDate: string, endDate: string, present: boolean): string {
  const a = startDate.trim();
  const b = present ? "Present" : endDate.trim();
  if (a && b) return `${a} – ${b}`;
  return a || b;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean);
}

function csvToArray(v: string): string[] {
  return v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function linesToArray(v: string): string[] {
  return v
    .split(/\r?\n/)
    .map((s) => s.replace(/^\s*[•\-*–·▪]\s*/, "").trim())
    .filter(Boolean);
}

function factsToForm(facts: Record<string, unknown> | null): FormState {
  const f = facts ?? {};
  const contact = (f.contact && typeof f.contact === "object" ? f.contact : {}) as Record<string, unknown>;
  const loc = (f.location && typeof f.location === "object" ? f.location : {}) as Record<string, unknown>;

  const linkList: string[] = [];
  if (Array.isArray(contact.links)) {
    linkList.push(...strArray(contact.links));
  }
  for (const [k, v] of Object.entries(contact)) {
    if (k === "email" || k === "phone" || k === "links") continue;
    if (typeof v === "string" && v.trim()) linkList.push(v.trim());
  }

  const eduRaw = Array.isArray(f.education) ? (f.education as Record<string, unknown>[]) : [];
  const education: EducationRow[] = eduRaw.map((e) => {
    const d = splitDates(e?.dates);
    return {
      school: str(e?.school),
      degree: str(e?.degree),
      location: str(e?.location),
      startDate: str(e?.startDate) || d.startDate,
      endDate: str(e?.endDate) || d.endDate,
      present: typeof e?.present === "boolean" ? e.present : d.present,
    };
  });

  const expRaw = Array.isArray(f.experience) ? (f.experience as Record<string, unknown>[]) : [];
  const experience: ExperienceRow[] = expRaw.map((e) => {
    const d = splitDates(e?.dates);
    return {
      role: str(e?.role ?? e?.title),
      company: str(e?.company ?? e?.employer),
      location: str(e?.location),
      startDate: str(e?.startDate) || d.startDate,
      endDate: str(e?.endDate) || d.endDate,
      present: typeof e?.present === "boolean" ? e.present : d.present,
      stack: strArray(e?.stack).join(", "),
      bullets: strArray(e?.bullets).join("\n"),
    };
  });

  const projRaw = Array.isArray(f.projects) ? (f.projects as Record<string, unknown>[]) : [];
  const projects: ProjectRow[] = projRaw.map((p) => ({
    name: str(p?.name),
    location: str(p?.location ?? p?.url),
    stack: strArray(p?.stack).join(", "),
    bullets: strArray(p?.bullets).join("\n"),
  }));

  const skills: SkillGroupRow[] = [];
  if (Array.isArray(f.skills)) {
    const flat = strArray(f.skills);
    if (flat.length) skills.push({ group: "Skills", items: flat.join(", ") });
  } else if (f.skills && typeof f.skills === "object") {
    for (const [group, items] of Object.entries(f.skills as Record<string, unknown>)) {
      skills.push({ group, items: strArray(items).join(", ") });
    }
  }
  if (skills.length === 0) {
    for (const group of DEFAULT_SKILL_GROUPS) skills.push({ group, items: "" });
  }

  return {
    name: str(f.name),
    email: str(contact.email),
    phone: str(contact.phone),
    city: str(loc.city),
    country: str(loc.country),
    summary: str(f.summary_signal),
    links: linkList,
    education,
    experience,
    projects,
    skills,
  };
}

function formToFacts(
  form: FormState,
  baseFacts: Record<string, unknown> | null
): Record<string, unknown> {
  // Preserve extra unknown fields (e.g. level, certifications), but drop stale
  // `sections` because draft.ts prioritizes `sections` over experience/education/projects.
  const preserved: Record<string, unknown> = { ...(baseFacts ?? {}) };
  delete preserved.sections;

  const baseLoc =
    preserved.location && typeof preserved.location === "object"
      ? (preserved.location as Record<string, unknown>)
      : {};

  const skillsObj: Record<string, string[]> = {};
  for (const row of form.skills) {
    const key = row.group.trim();
    const items = csvToArray(row.items);
    if (key && items.length) skillsObj[key] = items;
  }

  return {
    ...preserved,
    name: form.name.trim(),
    contact: {
      email: form.email.trim(),
      phone: form.phone.trim(),
      links: form.links.map((l) => l.trim()).filter(Boolean),
    },
    location: {
      ...baseLoc,
      city: form.city.trim(),
      country: form.country.trim(),
    },
    summary_signal: form.summary.trim(),
    education: form.education
      .filter((e) => e.school.trim() || e.degree.trim())
      .map((e) => ({
        school: e.school.trim(),
        degree: e.degree.trim(),
        location: e.location.trim(),
        dates: joinDates(e.startDate, e.endDate, e.present),
      })),
    experience: form.experience
      .filter((e) => e.role.trim() || e.company.trim() || e.bullets.trim())
      .map((e) => ({
        role: e.role.trim(),
        company: e.company.trim(),
        location: e.location.trim(),
        dates: joinDates(e.startDate, e.endDate, e.present),
        stack: csvToArray(e.stack),
        bullets: linesToArray(e.bullets),
      })),
    projects: form.projects
      .filter((p) => p.name.trim() || p.bullets.trim())
      .map((p) => ({
        name: p.name.trim(),
        location: p.location.trim(),
        stack: csvToArray(p.stack),
        bullets: linesToArray(p.bullets),
      })),
    skills: skillsObj,
  };
}

const INPUT_CLS =
  "w-full bg-well focus:bg-surface border border-transparent focus:border-primary rounded-xl px-3 py-2 text-xs sm:text-sm text-ink placeholder:text-ink-faint outline-none transition-colors";
const LABEL_CLS = "block text-xs-tight font-medium text-ink-muted mb-1";

export function hasSavedFacts(facts: Record<string, unknown> | null): boolean {
  if (!facts || typeof facts !== "object") return false;
  const f = factsToForm(facts);
  return Boolean(
    f.name.trim() ||
      f.email.trim() ||
      f.phone.trim() ||
      f.summary.trim() ||
      f.links.some((l) => l.trim()) ||
      f.education.some((e) => e.school.trim() || e.degree.trim()) ||
      f.experience.some((e) => e.role.trim() || e.company.trim() || e.bullets.trim()) ||
      f.projects.some((p) => p.name.trim() || p.bullets.trim()) ||
      f.skills.some((s) => csvToArray(s.items).length > 0)
  );
}

export const ProfileDataSummary: React.FC<{ facts: Record<string, unknown> }> = ({ facts }) => {
  const f = factsToForm(facts);
  const location = [f.city.trim(), f.country.trim()].filter(Boolean).join(", ");
  const skillGroups = f.skills
    .map((s) => ({ group: s.group.trim() || "Skills", items: csvToArray(s.items) }))
    .filter((s) => s.items.length > 0);
  const eduList = f.education.filter((e) => e.school.trim() || e.degree.trim());
  const expList = f.experience.filter((e) => e.role.trim() || e.company.trim() || e.bullets.trim());
  const projList = f.projects.filter((p) => p.name.trim() || p.bullets.trim());

  return (
    <div className="space-y-6">
      {/* Basics */}
      <div className="space-y-2.5">
        <div className="text-sm font-semibold text-ink">{f.name.trim() || "Unnamed profile"}</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
          {f.email.trim() && <span>{f.email.trim()}</span>}
          {f.phone.trim() && <span>{f.phone.trim()}</span>}
          {location && <span>{location}</span>}
        </div>
        {f.summary.trim() && (
          <p className="text-xs sm:text-sm text-ink-2 leading-relaxed">{f.summary.trim()}</p>
        )}
        {f.links.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-0.5">
            {f.links.map((raw, i) => {
              const trimmed = raw.trim();
              if (!trimmed) return null;
              const href = safeUrl(trimmed);
              const label = trimmed.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
              return href !== "#" ? (
                <a
                  key={i}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs-tight font-medium px-2.5 py-1 rounded-full bg-well hover:bg-well-hover text-accent"
                >
                  {label} ↗
                </a>
              ) : (
                <span key={i} className="text-xs-tight px-2.5 py-1 rounded-full bg-well text-ink-3">
                  {label}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Education */}
      {eduList.length > 0 && (
        <div className="space-y-2.5 pt-4 border-t border-line/[0.08]">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Education</h3>
          <div className="space-y-2">
            {eduList.map((e, i) => {
              const dates = joinDates(e.startDate, e.endDate, e.present);
              return (
                <div
                  key={i}
                  className="rounded-2xl bg-surface-subtle/70 border border-line/[0.08] px-4 py-3 flex flex-wrap items-baseline justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink">{e.school || e.degree}</div>
                    {e.school && e.degree && (
                      <div className="text-xs text-ink-2 mt-0.5">{e.degree}</div>
                    )}
                    {e.location.trim() && (
                      <div className="text-xs-tight text-ink-muted mt-0.5">{e.location.trim()}</div>
                    )}
                  </div>
                  {dates && <span className="mono text-xs-tight text-ink-muted shrink-0">{dates}</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Experience */}
      {expList.length > 0 && (
        <div className="space-y-2.5 pt-4 border-t border-line/[0.08]">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Experience</h3>
          <div className="space-y-2.5">
            {expList.map((e, i) => {
              const dates = joinDates(e.startDate, e.endDate, e.present);
              const stack = csvToArray(e.stack);
              const bullets = linesToArray(e.bullets);
              return (
                <div
                  key={i}
                  className="rounded-2xl bg-surface-subtle/70 border border-line/[0.08] px-4 py-3 space-y-2"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink">
                        {e.role || e.company}
                        {e.role && e.company && (
                          <span className="font-normal text-ink-3"> &middot; {e.company}</span>
                        )}
                      </div>
                      {e.location.trim() && (
                        <div className="text-xs-tight text-ink-muted">{e.location.trim()}</div>
                      )}
                    </div>
                    {dates && <span className="mono text-xs-tight text-ink-muted shrink-0">{dates}</span>}
                  </div>
                  {stack.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {stack.map((t) => (
                        <span
                          key={t}
                          className="mono text-2xs px-2 py-0.5 rounded-full bg-well text-ink-3"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  {bullets.length > 0 && (
                    <ul className="list-disc list-inside space-y-1 text-xs text-ink-2 leading-relaxed">
                      {bullets.map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Projects */}
      {projList.length > 0 && (
        <div className="space-y-2.5 pt-4 border-t border-line/[0.08]">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Projects</h3>
          <div className="space-y-2.5">
            {projList.map((p, i) => {
              const stack = csvToArray(p.stack);
              const bullets = linesToArray(p.bullets);
              return (
                <div
                  key={i}
                  className="rounded-2xl bg-surface-subtle/70 border border-line/[0.08] px-4 py-3 space-y-2"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="text-sm font-semibold text-ink">{p.name}</div>
                    {p.location.trim() && (
                      <span className="mono text-xs-tight text-ink-muted truncate max-w-full">
                        {p.location.trim()}
                      </span>
                    )}
                  </div>
                  {stack.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {stack.map((t) => (
                        <span
                          key={t}
                          className="mono text-2xs px-2 py-0.5 rounded-full bg-well text-ink-3"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  {bullets.length > 0 && (
                    <ul className="list-disc list-inside space-y-1 text-xs text-ink-2 leading-relaxed">
                      {bullets.map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Skills */}
      {skillGroups.length > 0 && (
        <div className="space-y-2.5 pt-4 border-t border-line/[0.08]">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Skills</h3>
          <div className="space-y-2">
            {skillGroups.map((g, i) => (
              <div key={i} className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-ink mr-1">{g.group}:</span>
                {g.items.map((item) => (
                  <span
                    key={item}
                    className="mono text-2xs px-2.5 py-0.5 rounded-full bg-well text-ink-2"
                  >
                    {item}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

interface ProfileDataFormProps {
  initialFacts: Record<string, unknown> | null;
  saving: boolean;
  onSave: (facts: Record<string, unknown>) => Promise<void>;
  onCancel?: () => void;
}

export const ProfileDataForm: React.FC<ProfileDataFormProps> = ({
  initialFacts,
  saving,
  onSave,
  onCancel,
}) => {
  const [form, setForm] = useState<FormState>(() => factsToForm(initialFacts));
  const [localError, setLocalError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError("");
    const payload = formToFacts(form, initialFacts);
    const hasAnything =
      Boolean(payload.name) ||
      (payload.education as unknown[]).length > 0 ||
      (payload.experience as unknown[]).length > 0 ||
      (payload.projects as unknown[]).length > 0 ||
      Object.keys(payload.skills as Record<string, unknown>).length > 0;
    if (!hasAnything) {
      setLocalError("Add at least your name or one education, experience, project, or skill entry.");
      return;
    }
    await onSave(payload);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Basics */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Basics</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={LABEL_CLS}>Full name</label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Eduardo Pedrosa"
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label className={LABEL_CLS}>Email</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              placeholder="you@example.com"
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label className={LABEL_CLS}>Phone</label>
            <input
              type="tel"
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              placeholder="+351 ..."
              className={INPUT_CLS}
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className={LABEL_CLS}>City</label>
              <input
                type="text"
                value={form.city}
                onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
                placeholder="Lisbon"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Country</label>
              <input
                type="text"
                value={form.country}
                onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
                placeholder="Portugal"
                className={INPUT_CLS}
              />
            </div>
          </div>
        </div>

        <div>
          <label className={LABEL_CLS}>Short bio / summary (optional)</label>
          <textarea
            rows={2}
            value={form.summary}
            onChange={(e) => setForm((f) => ({ ...f, summary: e.target.value }))}
            placeholder="Brief factual overview of your background and focus areas…"
            className={INPUT_CLS}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs-tight font-medium text-ink-muted">
              Links (LinkedIn, GitHub, portfolio)
            </span>
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, links: [...f.links, ""] }))}
              className="press px-2.5 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink"
            >
              + Add link
            </button>
          </div>
          {form.links.map((link, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <input
                type="url"
                value={link}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    links: f.links.map((l, i) => (i === idx ? e.target.value : l)),
                  }))
                }
                placeholder="https://github.com/username"
                className={INPUT_CLS}
              />
              <button
                type="button"
                aria-label="Remove link"
                onClick={() =>
                  setForm((f) => ({ ...f, links: f.links.filter((_, i) => i !== idx) }))
                }
                className="press px-2.5 py-2 rounded-xl bg-well hover:bg-danger-soft text-xs font-semibold text-danger shrink-0"
              >
                &times;
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Education */}
      <div className="space-y-3 pt-4 border-t border-line/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Education</h3>
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                education: [
                  ...f.education,
                  { school: "", degree: "", location: "", startDate: "", endDate: "", present: false },
                ],
              }))
            }
            className="press px-3 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink"
          >
            + Add school / university
          </button>
        </div>

        {form.education.length === 0 && (
          <p className="text-xs text-ink-faint">No education entries added yet.</p>
        )}

        {form.education.map((edu, idx) => (
          <div key={idx} className="rounded-2xl border border-line/[0.08] bg-surface-subtle/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Education #{idx + 1}</span>
              <button
                type="button"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    education: f.education.filter((_, i) => i !== idx),
                  }))
                }
                className="text-xs-tight font-medium text-danger hover:underline"
              >
                Remove
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>School / University</label>
                <input
                  type="text"
                  value={edu.school}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      education: f.education.map((r, i) => (i === idx ? { ...r, school: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Instituto Superior Técnico"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Degree / Course</label>
                <input
                  type="text"
                  value={edu.degree}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      education: f.education.map((r, i) => (i === idx ? { ...r, degree: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. BSc in Computer Science"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Location</label>
                <input
                  type="text"
                  value={edu.location}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      education: f.education.map((r, i) => (i === idx ? { ...r, location: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Lisbon, PT"
                  className={INPUT_CLS}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={LABEL_CLS}>Start date</label>
                  <input
                    type="text"
                    value={edu.startDate}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        education: f.education.map((r, i) => (i === idx ? { ...r, startDate: e.target.value } : r)),
                      }))
                    }
                    placeholder="Sep 2021"
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLS}>End date</label>
                  <input
                    type="text"
                    disabled={edu.present}
                    value={edu.present ? "Present" : edu.endDate}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        education: f.education.map((r, i) => (i === idx ? { ...r, endDate: e.target.value } : r)),
                      }))
                    }
                    placeholder="Jun 2025"
                    className={`${INPUT_CLS} disabled:opacity-60`}
                  />
                </div>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-ink-3 cursor-pointer">
              <input
                type="checkbox"
                checked={edu.present}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    education: f.education.map((r, i) => (i === idx ? { ...r, present: e.target.checked } : r)),
                  }))
                }
                className="accent-primary"
              />
              Currently studying here
            </label>
          </div>
        ))}
      </div>

      {/* Experience */}
      <div className="space-y-3 pt-4 border-t border-line/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Experience</h3>
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                experience: [
                  ...f.experience,
                  {
                    role: "",
                    company: "",
                    location: "",
                    startDate: "",
                    endDate: "",
                    present: false,
                    stack: "",
                    bullets: "",
                  },
                ],
              }))
            }
            className="press px-3 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink"
          >
            + Add experience
          </button>
        </div>

        {form.experience.length === 0 && (
          <p className="text-xs text-ink-faint">No work experience entries added yet.</p>
        )}

        {form.experience.map((exp, idx) => (
          <div key={idx} className="rounded-2xl border border-line/[0.08] bg-surface-subtle/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Experience #{idx + 1}</span>
              <button
                type="button"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    experience: f.experience.filter((_, i) => i !== idx),
                  }))
                }
                className="text-xs-tight font-medium text-danger hover:underline"
              >
                Remove
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Role / Title</label>
                <input
                  type="text"
                  value={exp.role}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      experience: f.experience.map((r, i) => (i === idx ? { ...r, role: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Software Engineer Intern"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Company</label>
                <input
                  type="text"
                  value={exp.company}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      experience: f.experience.map((r, i) => (i === idx ? { ...r, company: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Acme"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Location</label>
                <input
                  type="text"
                  value={exp.location}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      experience: f.experience.map((r, i) => (i === idx ? { ...r, location: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Lisbon / Remote"
                  className={INPUT_CLS}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={LABEL_CLS}>Start date</label>
                  <input
                    type="text"
                    value={exp.startDate}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        experience: f.experience.map((r, i) => (i === idx ? { ...r, startDate: e.target.value } : r)),
                      }))
                    }
                    placeholder="Jun 2024"
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLS}>End date</label>
                  <input
                    type="text"
                    disabled={exp.present}
                    value={exp.present ? "Present" : exp.endDate}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        experience: f.experience.map((r, i) => (i === idx ? { ...r, endDate: e.target.value } : r)),
                      }))
                    }
                    placeholder="Sep 2024"
                    className={`${INPUT_CLS} disabled:opacity-60`}
                  />
                </div>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-ink-3 cursor-pointer">
              <input
                type="checkbox"
                checked={exp.present}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    experience: f.experience.map((r, i) => (i === idx ? { ...r, present: e.target.checked } : r)),
                  }))
                }
                className="accent-primary"
              />
              Current role
            </label>
            <div>
              <label className={LABEL_CLS}>Technologies used (comma-separated)</label>
              <input
                type="text"
                value={exp.stack}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    experience: f.experience.map((r, i) => (i === idx ? { ...r, stack: e.target.value } : r)),
                  }))
                }
                placeholder="TypeScript, Go, PostgreSQL"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>What you did (one point per line)</label>
              <textarea
                rows={3}
                value={exp.bullets}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    experience: f.experience.map((r, i) => (i === idx ? { ...r, bullets: e.target.value } : r)),
                  }))
                }
                placeholder={"Built REST endpoints for ...\nReduced query latency by ..."}
                className={INPUT_CLS}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Projects */}
      <div className="space-y-3 pt-4 border-t border-line/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Projects</h3>
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                projects: [...f.projects, { name: "", location: "", stack: "", bullets: "" }],
              }))
            }
            className="press px-3 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink"
          >
            + Add project
          </button>
        </div>

        {form.projects.length === 0 && (
          <p className="text-xs text-ink-faint">No projects added yet.</p>
        )}

        {form.projects.map((proj, idx) => (
          <div key={idx} className="rounded-2xl border border-line/[0.08] bg-surface-subtle/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Project #{idx + 1}</span>
              <button
                type="button"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    projects: f.projects.filter((_, i) => i !== idx),
                  }))
                }
                className="text-xs-tight font-medium text-danger hover:underline"
              >
                Remove
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>Project name</label>
                <input
                  type="text"
                  value={proj.name}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      projects: f.projects.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. Distributed Cache"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>Link or context (optional)</label>
                <input
                  type="text"
                  value={proj.location}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      projects: f.projects.map((r, i) => (i === idx ? { ...r, location: e.target.value } : r)),
                    }))
                  }
                  placeholder="e.g. github.com/you/repo"
                  className={INPUT_CLS}
                />
              </div>
            </div>
            <div>
              <label className={LABEL_CLS}>Stack (comma-separated)</label>
              <input
                type="text"
                value={proj.stack}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    projects: f.projects.map((r, i) => (i === idx ? { ...r, stack: e.target.value } : r)),
                  }))
                }
                placeholder="Rust, Tokio, Docker"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>Highlights (one point per line)</label>
              <textarea
                rows={2}
                value={proj.bullets}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    projects: f.projects.map((r, i) => (i === idx ? { ...r, bullets: e.target.value } : r)),
                  }))
                }
                placeholder="Implemented ..."
                className={INPUT_CLS}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Skills */}
      <div className="space-y-3 pt-4 border-t border-line/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Skills</h3>
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                skills: [...f.skills, { group: "", items: "" }],
              }))
            }
            className="press px-3 py-1 rounded-full bg-well hover:bg-well-hover text-xs-tight font-semibold text-ink"
          >
            + Add group
          </button>
        </div>

        <div className="space-y-2.5">
          {form.skills.map((row, idx) => (
            <div key={idx} className="grid grid-cols-1 sm:grid-cols-[10rem_1fr_auto] gap-2 items-center">
              <input
                type="text"
                aria-label="Skill group name"
                value={row.group}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    skills: f.skills.map((r, i) => (i === idx ? { ...r, group: e.target.value } : r)),
                  }))
                }
                placeholder="Category"
                className={INPUT_CLS}
              />
              <input
                type="text"
                aria-label="Skills in group"
                value={row.items}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    skills: f.skills.map((r, i) => (i === idx ? { ...r, items: e.target.value } : r)),
                  }))
                }
                placeholder="Comma-separated skills…"
                className={INPUT_CLS}
              />
              {form.skills.length > 1 && (
                <button
                  type="button"
                  aria-label="Remove skill group"
                  onClick={() =>
                    setForm((f) => ({ ...f, skills: f.skills.filter((_, i) => i !== idx) }))
                  }
                  className="press px-2.5 py-2 rounded-xl bg-well hover:bg-danger-soft text-xs font-semibold text-danger"
                >
                  &times;
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {localError && <div className="text-xs font-medium text-danger">{localError}</div>}

      <div className="flex flex-wrap items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="cobalt-btn px-5 py-2.5 rounded-full text-xs font-semibold"
        >
          {saving ? "Saving…" : "Save profile data"}
        </button>
        {onCancel && (
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="press px-4 py-2.5 rounded-full bg-well hover:bg-well-hover text-xs font-semibold text-ink-3 hover:text-ink disabled:opacity-40"
          >
            Cancel
          </button>
        )}
        <span className="text-xs-tight text-ink-faint">
          Stored privately in your account; nothing is published.
        </span>
      </div>
    </form>
  );
};
