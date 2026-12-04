import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

test("--version and -v print the package version", () => {
  for (const flag of ["--version", "-v"])
    assert.equal(
      execFileSync(process.execPath, [cli, flag], { encoding: "utf8" }),
      `${version}\n`,
    );
});
