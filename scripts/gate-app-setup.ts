// Creates the private GitHub App that posts avoozl/gate, then stores its ID
// and key for the gate workflow. Run it yourself: it needs your GitHub
// sign-in in the browser and gh. The private key goes from gh's reply to a
// private temporary file and into an environment secret; it is never
// printed, logged or written to the checkout.
//
//   node scripts/gate-app-setup.ts [--repo OWNER/REPO]
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const ENVIRONMENT = "avoozl-gate";

/** GP6.1: the App manifest, with read access and status writes only. */
export function manifest(repo: string, redirect: string) {
  const [owner] = repo.split("/");
  return {
    name: `Avoozl gate (${owner})`,
    url: `https://github.com/${repo}`,
    public: false,
    redirect_url: redirect,
    hook_attributes: { url: `https://github.com/${repo}`, active: false },
    default_events: [],
    default_permissions: {
      statuses: "write",
      contents: "read",
      pull_requests: "write",
      issues: "write",
      checks: "read",
      actions: "read",
      metadata: "read",
    },
  };
}

const attribute = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A page that posts the manifest to GitHub's App creation form. */
export function page(m: ReturnType<typeof manifest>, state: string) {
  const action = `https://github.com/settings/apps/new?state=${state}`;
  return `<!doctype html>
<meta charset="utf-8">
<title>Create the Avoozl gate App</title>
<form id="f" action="${attribute(action)}" method="post">
<input type="hidden" name="manifest" value="${attribute(JSON.stringify(m))}">
<p>Sending you to GitHub to create <b>${attribute(m.name)}</b>.</p>
<button>Continue to GitHub</button>
</form>
<script>document.getElementById("f").submit()</script>
`;
}

type Options = { input?: string; stdin?: number };
/** Runs gh with `args` and returns its output; tests pass a fake. */
export type Run = (args: string[], options?: Options) => string;

function run(args: string[], options: Options = {}) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input: options.input,
    stdio: [options.stdin ?? "pipe", "pipe", "pipe"],
  });
}

function announce(url: string) {
  console.log(`Open ${url} and click Create GitHub App.`);
  if (process.platform === "darwin")
    try {
      execFileSync("open", [url]);
    } catch {}
}

/** Waits on 127.0.0.1 for GitHub's redirect and returns its code. */
export function created(repo: string, show = announce): Promise<string> {
  const state = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        const { port } = server.address() as { port: number };
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(
          page(manifest(repo, `http://127.0.0.1:${port}/created`), state),
        );
        return;
      }
      const code = url.searchParams.get("code");
      if (url.pathname !== "/created" || !code) {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        res.statusCode = 400;
        res.end("This redirect is not from this setup run.");
        return;
      }
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("The App exists. Return to the terminal.");
      server.close();
      if (/^[\w-]+$/.test(code)) resolve(code);
      else reject(Error("GitHub returned an unexpected code."));
    });
    // Loopback only: the page and the redirect never leave this machine.
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      show(`http://127.0.0.1:${port}/`);
    });
    server.on("error", reject);
  });
}

async function main() {
  const { values } = parseArgs({
    options: { repo: { type: "string", default: "mtdowling/avoozl" } },
  });
  const repo = values.repo!;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("Give --repo OWNER/REPO.");
  store(repo, await created(repo));
}

/**
 * Exchanges the manifest code, then stores the App's ID and key. Tests pass
 * a fake `gh` and `log`.
 */
export function store(
  repo: string,
  code: string,
  gh: Run = run,
  log = console.log,
) {
  // GP6.2: the conversion's reply holds the key; nothing of it is printed.
  const app = JSON.parse(
    gh(["api", "-X", "POST", `/app-manifests/${code}/conversions`]),
  ) as { id: number; slug: string; pem: string };
  // GP6.2: the environment and its main-only branch policy exist before
  // the key does.
  const env = `repos/${repo}/environments/${ENVIRONMENT}`;
  gh(["api", "-X", "PUT", env, "--input", "-"], {
    input: JSON.stringify({
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    }),
  });
  const policies = JSON.parse(
    gh(["api", `${env}/deployment-branch-policies`]),
  ) as { branch_policies: { name: string; type?: string }[] };
  for (const p of policies.branch_policies)
    if (p.name !== "main")
      throw Error(`${ENVIRONMENT} also allows ${p.name}; remove it first.`);
  if (!policies.branch_policies.length)
    gh([
      "api",
      "-X",
      "POST",
      `${env}/deployment-branch-policies`,
      "-f",
      "name=main",
      "-f",
      "type=branch",
    ]);
  const dir = mkdtempSync(join(tmpdir(), "avoozl-gate-key-"));
  try {
    const file = join(dir, "key.pem");
    writeFileSync(file, app.pem, { mode: 0o600 });
    const fd = openSync(file, "r");
    try {
      gh(
        [
          "secret",
          "set",
          "AVOOZL_APP_KEY",
          "--env",
          ENVIRONMENT,
          "--repo",
          repo,
        ],
        { stdin: fd },
      );
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The variable goes last: the workflow runs only once it is set.
  gh([
    "variable",
    "set",
    "AVOOZL_APP_ID",
    "--body",
    String(app.id),
    "--repo",
    repo,
  ]);
  log(
    `Created the App ${app.slug} (ID ${app.id}), the ${ENVIRONMENT} environment for main, its AVOOZL_APP_KEY secret and the AVOOZL_APP_ID variable.`,
  );
  log(
    `Install it on ${repo}: https://github.com/apps/${app.slug}/installations/new`,
  );
}

/**
 * Whether `argv1` starts this module. Both sides resolve symlinks, so
 * `node /tmp/gate-app-setup.ts` runs on macOS, where /tmp links to
 * /private/tmp.
 */
export function isMain(argv1 = process.argv[1], url = import.meta.url) {
  try {
    return !!argv1 && realpathSync(argv1) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

if (isMain())
  main().catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  });
