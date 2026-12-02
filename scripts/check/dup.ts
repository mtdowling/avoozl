// The whole source tree fits in one scan, including for a pull request.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { detectClonesAndStatistic } = createRequire(import.meta.url)(
  "jscpd",
) as typeof import("jscpd");

const baselinePath = new URL("./dup-baseline.json", import.meta.url);
const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const config = JSON.parse(
  readFileSync(new URL("../../.jscpd.json", import.meta.url), "utf8"),
);
const { clones, statistic } = await detectClonesAndStatistic({
  ...config,
  path: ["."],
  silent: true,
  reporters: [],
});
let duplicatedLines = 0;
for (const { duplicationA: a, duplicationB: b } of clones) {
  const sizes = [a, b]
    .map((s) => s.end.line - s.start.line)
    .filter((n) => n >= 0);
  duplicatedLines += sizes.length ? Math.min(...sizes) : 0;
  console.log(
    `${a.sourceId}:${a.start.line} matches ${b.sourceId}:${b.start.line}`,
  );
}
console.log(
  `${clones.length} clones, ${duplicatedLines} duplicate lines in ${statistic.total.sources} files.`,
);
if (
  !statistic.total.sources ||
  duplicatedLines > baseline.duplicatedLines ||
  (baseline.duplicatedLines === 0 && clones.length)
)
  process.exitCode = 1;
else if (
  process.argv.includes("--update") &&
  duplicatedLines < baseline.duplicatedLines
) {
  const percentage =
    Math.round((10000 * duplicatedLines) / statistic.total.lines) / 100;
  writeFileSync(
    baselinePath,
    JSON.stringify({ duplicatedLines, percentage }, null, 2) + "\n",
  );
}
