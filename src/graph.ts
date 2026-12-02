import type { Plan } from "./plan.ts";
import type { Report } from "./pass.ts";

type Picture = Plan | Report;
const card = 248,
  gap = 28,
  step = 126,
  margin = 24;
const xml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
const short = (value: string, length: number) =>
  Array.from(value).length > length
    ? Array.from(value)
        .slice(0, length - 1)
        .join("") + "…"
    : value;
const text = (x: number, y: number, value: string, style: string) =>
  `<text x="${x}" y="${y}" class="${style}">${xml(value)}</text>`;

function section(picture: Picture) {
  if (picture.diagnostics.length)
    throw Error(
      picture.diagnostics
        .map((d) => `${d.file}:${d.line} ${d.message}`)
        .join("\n"),
    );
  const live = "rows" in picture;
  const name = live ? picture.epic : picture.name;
  const rows = new Map(live ? picture.rows.map((r) => [r.task, r]) : []);
  const pending = new Map(
    (live ? picture.rows.map((r) => r.definition) : picture.tasks).map((t) => [
      t.id,
      t,
    ]),
  );
  const layers: Plan["tasks"][] = [];
  while (pending.size) {
    const level = [...pending.values()].filter((t) =>
      t.requires.every((id) => !pending.has(id)),
    );
    if (!level.length)
      throw Error(`Cannot draw cyclic prerequisites in ${name}.`);
    layers.push(level);
    for (const t of level) pending.delete(t.id);
  }
  const width =
    Math.max(1, ...layers.map((l) => l.length)) * (card + gap) -
    gap +
    2 * margin;
  const points = new Map<string, { x: number; y: number }>();
  const links: string[] = [],
    nodes: string[] = [];
  for (const [i, level] of layers.entries())
    for (const [j, t] of level.entries()) {
      const x =
          (width - level.length * (card + gap) + gap) / 2 + j * (card + gap),
        y = 58 + i * step;
      points.set(t.id, { x, y });
      for (const id of t.requires) {
        const from = points.get(id);
        if (!from) throw Error(`Missing prerequisite ${id} for ${t.id}.`);
        const start = from.x + card / 2,
          end = x + card / 2,
          bottom = from.y + 92,
          mid = bottom + (y - bottom) / 2;
        links.push(
          `<path d="M${start} ${bottom} C${start} ${mid} ${end} ${mid} ${end} ${y - 2}" marker-end="url(#arrow)"/>`,
        );
      }
      const r = rows.get(t.id),
        kind = r?.phase.kind,
        owner = r?.phase.owner;
      const status = r?.artifact
        ? "Landed"
        : (kind?.replaceAll("-", " ") ??
          (t.manual
            ? "Human sign-off"
            : t.checked
              ? "Checked in draft"
              : "Planned"));
      const accent = r?.artifact
        ? "#14735c"
        : r?.notice
          ? "#a52932"
          : t.manual || kind?.startsWith("human")
            ? "#915e10"
            : "#386ba2";
      const title = t.title.replace(/\s*\(\*\*MANUAL\*\*\)\s*$/, "");
      const split = title.length > 28 ? title.lastIndexOf(" ", 28) : -1;
      const first = split > 0 ? title.slice(0, split) : short(title, 28);
      const second = split > 0 ? short(title.slice(split + 1), 28) : "";
      const detail = [t.id, t.spec, title, status, owner, r?.phase.next]
        .filter(Boolean)
        .join(" · ");
      const link = r?.artifact?.url ?? r?.pullUrl;
      const body = `<g><title>${xml(detail)}</title><rect x="${x}" y="${y}" width="${card}" height="92" rx="8" fill="white" stroke="#b9c8d4"/><rect x="${x + 1}" y="${y + 10}" width="4" height="70" rx="2" fill="${accent}"/>${text(x + 13, y + 19, short(t.id, 32), "id")}${text(x + 13, y + 42, first, "title")}${text(x + 13, y + 59, second, "title")}${text(x + 13, y + 80, short([status, owner].filter(Boolean).join(" · "), 34), "meta")}</g>`;
      nodes.push(
        link?.startsWith("https://github.com/")
          ? `<a href="${xml(link)}">${body}</a>`
          : body,
      );
    }
  const summary = live
    ? `${picture.done ? "Complete" : "Live"} · ${rows.size} tasks`
    : `Draft · ${points.size} tasks`;
  const header =
    text(margin, 25, name, "epic") + text(margin, 45, summary, "meta");
  const waits = live ? picture.waits : [];
  const footer = waits
    .map(
      (w, i) =>
        `<g><title>${xml(w.phase.next)}</title>${text(margin, layers.length * step + 56 + i * 21, short(`${w.task} · ${w.phase.kind} · ${w.phase.owner}`, Math.floor((width - 2 * margin) / 7)), "meta")}</g>`,
    )
    .join("");
  return {
    width: Math.max(width, Math.min(80, name.length) * 13 + 2 * margin),
    height: layers.length * step + 50 + waits.length * 21,
    body:
      header +
      `<g fill="none" stroke="#788c9c" stroke-width="1.5">${links.join("")}</g>` +
      nodes.join("") +
      footer,
  };
}

export function graph(pictures: Picture[]) {
  const sections = pictures.map(section);
  let height = 0;
  const content = sections.map((s) => {
    const top = height;
    height += s.height;
    return `<g transform="translate(0 ${top})">${s.body}</g>`;
  });
  if (!sections.length) {
    height = 60;
    content.push(text(margin, 35, "No active epics", "epic"));
  }
  const width = Math.max(300, ...sections.map((s) => s.width));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="heading"><title id="heading">${xml(pictures.map((p) => ("epic" in p ? p.epic : p.name)).join(", ") || "Epic dependencies")}</title><style>text{font-family:system-ui,sans-serif;fill:#192e42}.epic{font-size:20px;font-weight:650}.title{font-size:14px;font-weight:600}.meta,.id{font-size:12px;fill:#455e70}.id{font-family:monospace}</style><defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8z" fill="#788c9c"/></marker></defs><rect width="100%" height="100%" fill="#f5f8fa"/>${content.join("\n")}</svg>`;
}
