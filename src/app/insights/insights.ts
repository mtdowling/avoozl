// The Insights view's numbers: what Avoozl already keeps.
// Task timing comes from the local telemetry store (telemetry_spans and
// telemetry_points). Reads only, and calls no GitHub API.
import { STAGES } from "../telemetry/stages.ts";
import { fail } from "../store/store.ts";

const DAY = 24 * 60 * 60 * 1000;
export const RANGES = Object.freeze([7, 30, 90]);

// The range in days: 7, 30 or 90, 30 when unset.
export function insightsDays(value: unknown): number {
  const days = value === undefined || value === null ? 30 : Number(value);
  if (!RANGES.includes(days)) fail("Pick a range of 7, 30 or 90 days.", 400);
  return days;
}

export interface InsightsFilter {
  days: number;
  spec?: string | null;
  repo?: string | null;
  now?: number;
}

const since = ({ days, now = Date.now() }: InsightsFilter) =>
  new Date(now - days * DAY).toISOString();

// The WHERE clause for one table's rows in range: `column` is the time the
// range applies to.
function scope(filter: InsightsFilter, column: string, extra: string[] = []) {
  const clauses = [...extra, `${column} >= ?`],
    args: unknown[] = [since(filter)];
  if (filter.spec) {
    clauses.push("spec = ?");
    args.push(filter.spec);
  }
  if (filter.repo) {
    clauses.push("repo = ?");
    args.push(filter.repo);
  }
  return { where: clauses.join(" AND "), args };
}

// The value at quantile `q` of sorted `values`, or null.
const quantile = (values: number[], q: number) =>
  values.length ? values[Math.max(0, Math.ceil(q * values.length) - 1)] : null;

// One day per entry, oldest first, ending today (UTC).
function dayKeys({ days, now = Date.now() }: InsightsFilter) {
  return Array.from({ length: days }, (_, i) =>
    new Date(now - (days - 1 - i) * DAY).toISOString().slice(0, 10),
  );
}

// Finished tasks per day, lead time per task, time per stage, review rounds
// and rework, from the telemetry tables of `db`. `titleOf` names a task for
// its lead time bar; a task the store no longer has gets no title.
export function telemetryInsights(
  db: any,
  filter: InsightsFilter,
  titleOf: (taskId: string) => string | null | undefined = () => null,
) {
  const points = (name: string) => {
    const { where, args } = scope(filter, "at", ["name = ?"]);
    return db
      .prepare(
        `SELECT task_id AS taskId, spec, repo, at, value FROM telemetry_points WHERE ${where} ORDER BY at`,
      )
      .all(name, ...args);
  };
  const perDay = new Map<string, number>();
  for (const row of points("avoozl.tasks.finished")) {
    const day = row.at.slice(0, 10);
    perDay.set(day, (perDay.get(day) ?? 0) + row.value);
  }
  const lead = points("avoozl.task.lead_time").map((row: any) => ({
      taskId: row.taskId,
      title: titleOf(row.taskId) || null,
      spec: row.spec ?? null,
      at: row.at,
      seconds: row.value,
    })),
    sorted = lead
      .map((row: any) => row.seconds)
      .sort((a: number, b: number) => a - b);

  const stage = scope(filter, "started_at", [
    "parent_span_id IS NOT NULL",
    "stage IS NOT NULL",
    "ended_at IS NOT NULL",
  ]);
  const stageRows = db
    .prepare(
      `SELECT stage, SUM((julianday(ended_at) - julianday(started_at)) * 86400) AS seconds,
         COUNT(*) AS spans, COUNT(DISTINCT task_id) AS tasks
       FROM telemetry_spans WHERE ${stage.where} GROUP BY stage`,
    )
    .all(...stage.args);
  const stages = STAGES.map((name: string) => {
    const row = stageRows.find((r: any) => r.stage === name);
    return row
      ? {
          stage: name,
          seconds: Math.max(0, Math.round(row.seconds)),
          spans: row.spans,
          tasks: row.tasks,
        }
      : null;
  }).filter(Boolean);

  const review = scope(filter, "started_at", ["stage = 'review'"]);
  const rounds: number[] = db
    .prepare(
      `SELECT task_id AS taskId, COUNT(*) AS rounds FROM telemetry_spans WHERE ${review.where} GROUP BY task_id`,
    )
    .all(...review.args)
    .map((row: any) => row.rounds);
  const root = scope(filter, "ended_at", ["parent_span_id IS NULL"]);
  const roots = db
    .prepare(
      `SELECT COUNT(*) AS finished, COALESCE(SUM(attempts > 1), 0) AS reworked,
         COALESCE(SUM(first_pass = 1), 0) AS firstPass, COALESCE(SUM(first_pass IS NOT NULL), 0) AS judged
       FROM telemetry_spans WHERE ${root.where}`,
    )
    .get(...root.args);

  return {
    finished: dayKeys(filter).map((day) => ({
      day,
      count: perDay.get(day) ?? 0,
    })),
    leadTime: {
      tasks: lead,
      median: quantile(sorted, 0.5),
      p85: quantile(sorted, 0.85),
    },
    stages,
    review: {
      tasks: rounds.length,
      average: rounds.length
        ? Math.round((rounds.reduce((a, b) => a + b, 0) / rounds.length) * 10) /
          10
        : null,
      rounds: [
        { label: "1", tasks: rounds.filter((n) => n === 1).length },
        { label: "2", tasks: rounds.filter((n) => n === 2).length },
        { label: "3+", tasks: rounds.filter((n) => n >= 3).length },
      ],
    },
    rework: {
      finished: roots.finished,
      reworked: roots.reworked,
      firstPass: roots.firstPass,
      judged: roots.judged,
    },
  };
}

// The specs and repositories the telemetry store names, for the filters.
export function telemetryNames(db: any) {
  const names = (column: string) =>
    db
      .prepare(
        `SELECT DISTINCT ${column} AS name FROM telemetry_spans WHERE ${column} IS NOT NULL ORDER BY ${column}`,
      )
      .all()
      .map((row: any) => row.name);
  return { specs: names("spec"), repos: names("repo") };
}
