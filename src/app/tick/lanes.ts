// Lanes (design §4.26, R6.3, R88.5): the long-lived sessions
// this machine runs at once. `lanes.local` worker lanes default to 3 and
// `lanes.reviewers` reviewer lanes to as many as the worker lanes (at most
// 8), so a done task never queues behind another task's review, in the
// machine file (~/.config/avoozl/config.json); `lanes` in .avoozl.json is
// still read as old input. A ready task beyond the free lanes waits for the
// next tick.
type Lanes = { local: number; reviewers: number };
const LIMITS: Lanes = { local: 32, reviewers: 8 };
// The reviewer lanes a machine gets for `local` worker lanes.
export const reviewersFor = (local: number) =>
  Math.min(local, LIMITS.reviewers);
export const DEFAULT_LANES: Readonly<Lanes> = Object.freeze({
  local: 3,
  reviewers: reviewersFor(3),
});

// `lanes`, validated, with defaults. Throws on a bad value.
export function validateLanes(value: unknown, where = "lanes"): Lanes {
  if (value === undefined) return { ...DEFAULT_LANES };
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error(`${where} must be an object.`);
  for (const key of Object.keys(value))
    if (!Object.hasOwn(LIMITS, key))
      throw Error(`${where}.${key} is not a setting; use local or reviewers.`);
  const given = value as Partial<Record<keyof Lanes, unknown>>,
    out = { ...DEFAULT_LANES };
  for (const key of Object.keys(LIMITS) as (keyof Lanes)[]) {
    const max = LIMITS[key],
      count =
        given[key] !== undefined
          ? given[key]
          : key === "reviewers"
            ? reviewersFor(out.local)
            : DEFAULT_LANES[key];
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > max
    )
      throw Error(`${where}.${key} must be a whole number 0–${max}.`);
    out[key] = count;
  }
  return out;
}
