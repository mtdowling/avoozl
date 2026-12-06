// GP10, D8: `avoozl gate setup` gives a repo its own private App and a
// caller of the released gate workflow. It reads everything first, plans
// the writes in D8's order, and with --preview lists them and makes none.
// The App's private key goes from GitHub's reply to a private temporary
// file and into each environment secret; it is never printed, logged or
// written to a checkout.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { GATE } from "./gate.ts";
import { policy } from "./policy.ts";

const ENVIRONMENT = "avoozl-gate";
const BRANCH = "avoozl/gate-setup";
const CALLER = ".github/workflows/avoozl.yml",
  HOP = ".github/workflows/avoozl-hop.yml",
  TOOLKIT = ".github/avoozl-toolkit.json";
const RULESET = "Avoozl gate";

/**
 * GP6.1: what the reusable workflow's token steps ask for, each at its
 * highest level. A test keeps it equal to the workflow.
 */
export const PERMISSIONS = {
  statuses: "write",
  contents: "write",
  pull_requests: "write",
  issues: "write",
  checks: "read",
  actions: "read",
  metadata: "read",
} as const;

/**
 * GP10.6: the actions and reusable workflow a caller runs. A test keeps it
 * equal to the reusable workflow's `uses` lines.
 */
export const USES = [
  "mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0",
  "actions/create-github-app-token@v3",
  "actions/checkout@v6",
  "actions/setup-node@v6",
  "actions/upload-artifact@v4",
];

/** The App's name for an owner; GitHub derives the slug from it. */
const appName = (owner: string) => `Avoozl gate (${owner})`;
export const slugFor = (owner: string) =>
  appName(owner)
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "-")
    .replace(/^-|-$/g, "");

/** GP6.1: a private App with no webhook and only the workflow's permissions. */
export function manifest(repo: string, redirect: string) {
  const [owner] = repo.split("/");
  return {
    name: appName(owner),
    url: `https://github.com/${repo}`,
    public: false,
    redirect_url: redirect,
    hook_attributes: { url: `https://github.com/${repo}`, active: false },
    default_events: [],
    default_permissions: { ...PERMISSIONS },
  };
}

/** D8: the App creation form for a user or an organization. */
const newAppUrl = (owner: string, org: boolean) =>
  org
    ? `https://github.com/organizations/${owner}/settings/apps/new`
    : "https://github.com/settings/apps/new";

const attribute = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A page that posts the manifest to GitHub's App creation form. */
export function page(
  m: ReturnType<typeof manifest>,
  state: string,
  form = newAppUrl("", false),
) {
  const action = `${form}?state=${state}`;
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

const run: Run = (args, options = {}) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    input: options.input,
    stdio: [options.stdin ?? "pipe", "pipe", "pipe"],
  });

/** Opens `url` in a browser when this machine has a known opener. */
function browse(url: string) {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open"]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", '""']
        : ["xdg-open"];
  try {
    execFileSync(command, [...args, url], { stdio: "ignore" });
  } catch {}
}

/** Waits on 127.0.0.1 for GitHub's redirect and returns its code. */
export function created(
  repo: string,
  form: string,
  show: (url: string) => void,
): Promise<string> {
  const state = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/") {
        const { port } = server.address() as { port: number };
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(
          page(manifest(repo, `http://127.0.0.1:${port}/created`), state, form),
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

export type SetupOptions = {
  repo: string;
  preview?: boolean;
  /** GP10.3: the App's key, for a repo added after the App exists. */
  key?: string;
  require?: boolean;
  yes?: boolean;
};
export type Deps = {
  gh: Run;
  log: (line: string) => void;
  /** Whether a person can answer a question in this terminal. */
  terminal: boolean;
  ask: (question: string) => Promise<boolean>;
  open: (url: string) => void;
  /** Runs the manifest flow and returns GitHub's code. */
  create: (repo: string, form: string) => Promise<string>;
};

/** Whether a person can answer a question in this terminal. */
export const isTerminal = () => !!process.stdin.isTTY && !!process.stdout.isTTY;
/** Asks `question` in the terminal; true when the person types y or yes. */
export async function askYes(question: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

function defaults(log: (line: string) => void): Deps {
  return {
    gh: run,
    log,
    terminal: isTerminal(),
    ask: askYes,
    open: browse,
    create: (repo, form) =>
      created(repo, form, (url) => {
        log(`Open ${url} and click Create GitHub App.`);
        browse(url);
      }),
  };
}

type Triggers = Record<string, string[]>;
/** The `on:` events of a workflow with their activity types; [] means all. */
function triggers(yaml: string): Triggers {
  const out: Triggers = {},
    lines = yaml.split("\n");
  let i = lines.findIndex((l) => /^on:\s*$/.test(l)) + 1;
  let event = "",
    inTypes = false;
  for (; i > 0 && i < lines.length; i++) {
    const l = lines[i].replace(/\s+#.*$/, "");
    if (!l.trim() || l.trimStart().startsWith("#")) continue;
    if (!l.startsWith(" ")) break;
    const m = /^( +)([\w-]+):\s*(.*)$/.exec(l),
      item = /^ +- +(.+)$/.exec(l);
    if (m && m[1].length === 2) {
      event = m[2];
      out[event] = [];
      inTypes = false;
    } else if (m && m[2] === "types") {
      inTypes = !m[3];
      if (m[3])
        out[event] = m[3]
          .replace(/^\[|]$/g, "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
    } else if (m) inTypes = false;
    else if (item && inTypes) out[event].push(item[1].trim());
  }
  return out;
}

/** GP8.2: each trigger or activity type `have` lacks from `want`. */
function missingTriggers(want: Triggers, have: Triggers) {
  const out: string[] = [];
  for (const [event, types] of Object.entries(want))
    if (!(event in have)) out.push(event);
    else if (have[event].length)
      for (const t of types)
        if (!have[event].includes(t)) out.push(`${event} ${t}`);
  return out;
}

type ActionsPermissions = { enabled: boolean; allowed_actions?: string };
type Selected = {
  github_owned_allowed?: boolean;
  patterns_allowed?: string[];
};
/** GP10.6: the entries of `USES` that the repo's Actions settings block. */
export function blocked(
  repo: string,
  settings: ActionsPermissions,
  selected: Selected | undefined,
) {
  if (!settings.enabled) return [...USES];
  const own = repo.split("/")[0].toLowerCase();
  return USES.filter((uses) => {
    const owner = uses.split("/")[0].toLowerCase();
    if (settings.allowed_actions === "local_only") return owner !== own;
    if (settings.allowed_actions !== "selected") return false;
    if (owner === own) return false;
    if (owner === "actions" && selected?.github_owned_allowed) return false;
    const plain = uses.replace(/@.*$/, "");
    return !(selected?.patterns_allowed ?? []).some((p) => {
      const glob = new RegExp(
        `^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
        "i",
      );
      return glob.test(uses) || (!p.includes("@") && glob.test(plain));
    });
  });
}

/** The caller template's major, such as 0 for `@v0`. */
const majorOf = (yaml: string) =>
  /avoozl-gate\.yml@v(\d+)\b/.exec(yaml)?.[1] ?? null;

/** D9: the note for a caller on an older major than `current`, if any. */
export function olderMajor(repo: string, caller: string, current: string) {
  const m = majorOf(caller),
    major = majorOf(current);
  return m && major && +m < +major
    ? `${repo}'s ${CALLER} calls the gate at @v${m}, an older major than @v${major}.`
    : null;
}

const template = (name: string) =>
  readFileSync(
    new URL(`../templates/gate/${name}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");

/** D7: the caller template filled in for one repo. */
function caller(
  base: string,
  workflows: string[],
  inputs: { tracker: string; repositories: string; destinations: string },
) {
  const quote = (s: string) => (/^[\w .()-]+$/.test(s) ? s : JSON.stringify(s));
  const value = (s: string) => (s ? s : '""');
  return template("avoozl.yml")
    .replaceAll("__DEFAULT_BRANCH__", base)
    .replaceAll(
      "__CI_WORKFLOWS__, ",
      workflows.map((w) => `${quote(w)}, `).join(""),
    )
    .replaceAll("__TRACKER__", value(inputs.tracker))
    .replaceAll("__REPOSITORIES__", value(inputs.repositories))
    .replaceAll("__DESTINATIONS__", value(inputs.destinations));
}

type Repo = {
  name: string;
  base: string;
  private: boolean;
  owner: { login: string; type: string };
};
/** A planned write, or with `note` a step that only reports. */
type Write = {
  what: string;
  run: () => void | Promise<void>;
  note?: true;
};
type Rule = { type: string; parameters?: Record<string, unknown> };
type Ruleset = {
  id: number;
  name: string;
  target?: string;
  source_type?: string;
  enforcement?: string;
  conditions?: { ref_name?: { include?: string[] } };
  rules?: Rule[];
};

/**
 * Runs setup for `o.repo` and, for a tracker, each destination its policy
 * names. Tests pass fake `deps`.
 */
export async function gateSetup(o: SetupOptions, d: Partial<Deps> = {}) {
  const deps: Deps = { ...defaults(d.log ?? console.log), ...d };
  const { gh, log } = deps;
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo))
    throw Error("Give --repo OWNER/REPO.");
  if (o.yes && !o.require) throw Error("Use --yes with --require.");
  const get = <T>(path: string): T | undefined => {
    try {
      return JSON.parse(gh(["api", path]) || "null") as T;
    } catch (e) {
      if (/HTTP 404|Not Found/.test((e as Error).message)) return undefined;
      throw e;
    }
  };
  const send = (method: string, path: string, body: object) =>
    gh(["api", "-X", method, path, "--input", "-"], {
      input: JSON.stringify(body),
    });
  const file = (repo: string, path: string, ref: string) => {
    const f = get<{ content: string }>(
      `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    );
    return f && Buffer.from(f.content, "base64").toString("utf8");
  };
  const repoOf = (full: string): Repo => {
    const r = get<Repo & { default_branch: string; full_name: string }>(
      `repos/${full}`,
    );
    if (!r)
      throw Error(`Could not read ${full}. Check the name and your gh login.`);
    return { ...r, name: r.full_name, base: r.default_branch };
  };

  // Read the tracker's policy: each destination it names is set up too.
  const tracker = repoOf(o.repo),
    owner = tracker.owner.login;
  const text = file(tracker.name, TOOLKIT, tracker.base);
  if (text === undefined)
    throw Error(
      `${tracker.name} has no ${TOOLKIT} on ${tracker.base}. Commit it first, or run setup on the tracker that names ${tracker.name}.`,
    );
  const p = policy({ specsBranch: tracker.base, ...JSON.parse(text) });
  const named = [
    ...new Set(
      Object.values(p.repositories).map((r) => r.repository.toLowerCase()),
    ),
  ];
  // GP8.4: a private App installs only on the account that owns it.
  const foreign = named.filter((r) => r.split("/")[0] !== owner.toLowerCase());
  if (foreign.length)
    throw Error(
      `${foreign.join(", ")} ${foreign.length > 1 ? "are" : "is"} under another owner than ${tracker.name}. The tracker and its destinations need one owner, since a private App installs only on its owner's account.`,
    );
  const others = named.filter((r) => r !== tracker.name.toLowerCase());
  const repos = [tracker, ...others.map(repoOf)];
  const shortName = (r: Repo) => r.name.split("/")[1];

  // The App: the one this owner's setup created, found by its slug, or the
  // one a repo's AVOOZL_APP_ID names.
  const vars = new Map(
    repos.map((r) => [
      r.name,
      get<{ value: string }>(`repos/${r.name}/actions/variables/AVOOZL_APP_ID`)
        ?.value,
    ]),
  );
  const found = get<{ id: number; slug: string; owner: { login: string } }>(
    `apps/${slugFor(owner)}`,
  );
  if (found && found.owner.login.toLowerCase() !== owner.toLowerCase())
    throw Error(
      `The App name ${appName(owner)} belongs to ${found.owner.login}. Rename or delete that App first.`,
    );
  const known = [...vars.values()].find(Boolean);
  let app: { id: number; slug: string } | undefined = found
    ? { id: found.id, slug: found.slug }
    : known
      ? { id: +known, slug: slugFor(owner) }
      : undefined;
  type Installs = {
    installations: {
      id: number;
      app_id: number;
      app_slug: string;
      account: { login: string };
      repository_selection: string;
    }[];
  };
  // A gh login is an OAuth token, which GitHub refuses to list installations
  // for (HTTP 403), so coverage is then unknown.
  let unknown = false;
  const listed = (() => {
    try {
      return get<Installs>("user/installations?per_page=100");
    } catch (e) {
      if (!/HTTP 403/.test((e as Error).message)) throw e;
      unknown = true;
    }
  })();
  const installs = listed?.installations ?? [];
  const install = () =>
    app &&
    installs.find(
      (i) =>
        i.app_id === app!.id &&
        i.account.login.toLowerCase() === owner.toLowerCase(),
    );
  if (app && install()) app.slug = install()!.app_slug;
  let covered = new Set<string>();
  const inst = install();
  if (inst?.repository_selection === "all")
    covered = new Set(repos.map((r) => r.name.toLowerCase()));
  else if (inst)
    covered = new Set(
      (
        get<{ repositories: { full_name: string }[] }>(
          `user/installations/${inst.id}/repositories?per_page=100`,
        )?.repositories ?? []
      ).map((r) => r.full_name.toLowerCase()),
    );

  const writes: Write[] = [],
    notes: string[] = [];
  // Holds the key file while writes run; set once the App exists.
  let keyFile = o.key;
  let tempDir: string | undefined;
  const creating = !app;
  if (creating) {
    const form = newAppUrl(owner, tracker.owner.type === "Organization");
    writes.push({
      what: `Create the App ${appName(owner)} at ${form}`,
      run: async () => {
        const code = await deps.create(tracker.name, form);
        // GP6.2: the conversion's reply holds the key; nothing of it is
        // printed.
        const made = JSON.parse(
          gh(["api", "-X", "POST", `/app-manifests/${code}/conversions`]),
        ) as { id: number; slug: string; pem: string };
        app = { id: made.id, slug: made.slug };
        tempDir = mkdtempSync(join(tmpdir(), "avoozl-gate-key-"));
        keyFile = join(tempDir, "key.pem");
        writeFileSync(keyFile, made.pem, { mode: 0o600 });
      },
    });
  }

  // Per repo: the environment, its policy, the secret, then the variable.
  for (const r of repos) {
    const env = `repos/${r.name}/environments/${ENVIRONMENT}`;
    const e = get<{
      deployment_branch_policy: {
        protected_branches: boolean;
        custom_branch_policies: boolean;
      } | null;
    }>(env);
    const custom =
      e?.deployment_branch_policy?.custom_branch_policies === true &&
      !e.deployment_branch_policy.protected_branches;
    if (!custom)
      writes.push({
        what: `Create the ${ENVIRONMENT} environment on ${r.name}, deployable only from chosen branches`,
        run: () => {
          send("PUT", env, {
            deployment_branch_policy: {
              protected_branches: false,
              custom_branch_policies: true,
            },
          });
        },
      });
    const policies = custom
      ? (get<{ branch_policies: { name: string }[] }>(
          `${env}/deployment-branch-policies`,
        )?.branch_policies ?? [])
      : [];
    const extra = policies.filter((b) => b.name !== r.base);
    if (extra.length)
      throw Error(
        `${ENVIRONMENT} on ${r.name} also allows ${extra.map((b) => b.name).join(", ")}; remove it first.`,
      );
    if (!policies.length)
      writes.push({
        what: `Let only ${r.base} deploy to ${ENVIRONMENT} on ${r.name}`,
        run: () => {
          gh([
            "api",
            "-X",
            "POST",
            `${env}/deployment-branch-policies`,
            "-f",
            `name=${r.base}`,
            "-f",
            "type=branch",
          ]);
        },
      });
    const secret = !!e && !!get(`${env}/secrets/AVOOZL_APP_KEY`);
    if (creating || !secret) {
      if (!creating && !o.key)
        throw Error(
          `${r.name} has no AVOOZL_APP_KEY. Generate a private key at https://github.com/settings/apps/${app!.slug} and pass it with --key FILE.`,
        );
      writes.push({
        what: `Store the App's key as AVOOZL_APP_KEY in ${r.name}'s ${ENVIRONMENT} environment`,
        run: () => {
          const fd = openSync(keyFile!, "r");
          try {
            gh(
              [
                "secret",
                "set",
                "AVOOZL_APP_KEY",
                "--env",
                ENVIRONMENT,
                "--repo",
                r.name,
              ],
              { stdin: fd },
            );
          } finally {
            closeSync(fd);
          }
        },
      });
    }
    // The variable goes last: the caller runs only once it is set.
    if (creating || vars.get(r.name) !== String(app!.id))
      writes.push({
        what: `Set the variable AVOOZL_APP_ID on ${r.name}`,
        run: () => {
          gh([
            "variable",
            "set",
            "AVOOZL_APP_ID",
            "--body",
            String(app!.id),
            "--repo",
            r.name,
          ]);
        },
      });
  }

  // GP10.4: the install URL comes after the secrets, before the callers.
  const uncovered = repos
    .filter((r) => !covered.has(r.name.toLowerCase()))
    .map((r) => r.name)
    .join(", ");
  if (uncovered)
    writes.push({
      note: true,
      what: unknown
        ? `Print the install URL for ${uncovered}, since your gh login can't list the App's installations`
        : `Print the install URL for ${uncovered}`,
      run: () => {
        const url = `https://github.com/apps/${app!.slug}/installations/new`;
        if (!unknown) log(`Install the App on ${uncovered}: ${url}`);
        else
          log(
            `Your gh login can't list the App's installations. Check that the App is installed on ${uncovered}: ${url}`,
          );
        // A rerun with unknown coverage only names the URL.
        if (!unknown || creating) deps.open(url);
      },
    });

  // GP10.5, GP10.6, GP8.2: one caller PR per repo, and what blocks a caller.
  const want = {
    caller: triggers(template("avoozl.yml")),
    hop: triggers(template("avoozl-hop.yml")),
  };
  const major = majorOf(template("avoozl.yml"));
  for (const r of repos) {
    const settings = get<ActionsPermissions>(
      `repos/${r.name}/actions/permissions`,
    );
    if (settings) {
      const selected =
        settings.allowed_actions === "selected"
          ? get<Selected>(
              `repos/${r.name}/actions/permissions/selected-actions`,
            )
          : undefined;
      for (const uses of blocked(r.name, settings, selected))
        notes.push(`${r.name}'s Actions settings don't allow ${uses}.`);
    }
    const have = {
      caller: file(r.name, CALLER, r.base),
      hop: file(r.name, HOP, r.base),
    };
    if (have.caller !== undefined) {
      for (const t of missingTriggers(want.caller, triggers(have.caller)))
        notes.push(`${r.name}'s ${CALLER} lacks the trigger ${t}.`);
      const older = olderMajor(r.name, have.caller, template("avoozl.yml"));
      if (older) notes.push(older);
    }
    if (have.hop !== undefined)
      for (const t of missingTriggers(want.hop, triggers(have.hop)))
        notes.push(`${r.name}'s ${HOP} lacks the trigger ${t}.`);
    const files: [string, () => string][] = [];
    if (have.caller === undefined)
      files.push([
        CALLER,
        () => {
          const workflows = (
            get<{ workflows: { name: string; path: string }[] }>(
              `repos/${r.name}/actions/workflows?per_page=100`,
            )?.workflows ?? []
          )
            .filter((w) => !/^\.github\/workflows\/avoozl/.test(w.path))
            .map((w) => w.name);
          const isTracker = r === tracker;
          return caller(r.base, workflows, {
            tracker: isTracker ? "" : tracker.name,
            repositories: isTracker ? "" : shortName(tracker),
            destinations: isTracker
              ? repos.slice(1).map(shortName).join(",")
              : "",
          });
        },
      ]);
    if (have.hop === undefined)
      files.push([HOP, () => template("avoozl-hop.yml")]);
    if (!files.length) continue;
    const open = get<{ html_url: string }[]>(
      `repos/${r.name}/pulls?head=${encodeURIComponent(`${r.owner.login}:${BRANCH}`)}&state=open`,
    );
    if (open?.length) {
      notes.push(`Merge the caller PR ${open[0].html_url}.`);
      continue;
    }
    writes.push({
      what: `Open a PR on branch ${BRANCH} in ${r.name} that adds ${files.map(([f]) => f).join(" and ")}, pinned to @v${major}`,
      run: () => {
        if (!get(`repos/${r.name}/git/ref/heads/${BRANCH}`)) {
          const sha = get<{ object: { sha: string } }>(
            `repos/${r.name}/git/ref/heads/${r.base}`,
          )!.object.sha;
          send("POST", `repos/${r.name}/git/refs`, {
            ref: `refs/heads/${BRANCH}`,
            sha,
          });
        }
        for (const [path, content] of files)
          if (file(r.name, path, BRANCH) === undefined)
            send("PUT", `repos/${r.name}/contents/${path}`, {
              message: "Add the Avoozl gate caller",
              content: Buffer.from(content()).toString("base64"),
              branch: BRANCH,
            });
        const pr = JSON.parse(
          send("POST", `repos/${r.name}/pulls`, {
            title: "Add the Avoozl gate caller",
            head: BRANCH,
            base: r.base,
            body: `Adds the caller and hop workflows that run Avoozl's gate workflow at @v${major}, so the App posts ${GATE} on open PRs.`,
          }) || "{}",
        ) as { html_url?: string };
        if (pr.html_url) log(`Opened ${pr.html_url}.`);
      },
    });
  }

  // GP10.8: the ruleset rule, only once the App has posted the gate.
  const command = `avoozl gate setup --repo ${o.repo} --require`;
  const rules = o.require ? requireRules() : [];
  if (o.preview || deps.terminal) writes.push(...rules);
  function requireRules(): Write[] {
    const out: Write[] = [];
    for (const r of repos.filter((r) => named.includes(r.name.toLowerCase()))) {
      // With unknown coverage, the bot's posted gate below proves the install.
      if (!app || creating || (!unknown && !covered.has(r.name.toLowerCase())))
        throw Error(
          `Install the App on ${r.name} and let it post ${GATE} before --require.`,
        );
      const bot = `${app.slug}[bot]`;
      const pulls =
        get<{ head: { sha: string } }[]>(
          `repos/${r.name}/pulls?state=all&per_page=30`,
        ) ?? [];
      const posted = pulls.some((pr) =>
        (
          get<{ context: string; creator?: { login: string } | null }[]>(
            `repos/${r.name}/commits/${pr.head.sha}/statuses?per_page=100`,
          ) ?? []
        ).some((s) => s.context === GATE && s.creator?.login === bot),
      );
      if (!posted)
        throw Error(
          `${bot} hasn't posted ${GATE} on ${r.name} yet. Open a PR there, wait for the gate, then rerun with --require.`,
        );
      const full = (
        get<Ruleset[]>(`repos/${r.name}/rulesets?per_page=100`) ?? []
      )
        .filter(
          (s) => s.target === "branch" && s.source_type !== "Organization",
        )
        .map((s) => get<Ruleset>(`repos/${r.name}/rulesets/${s.id}`)!)
        .find((s) =>
          (s.conditions?.ref_name?.include ?? []).some((ref) =>
            ["~DEFAULT_BRANCH", "~ALL", `refs/heads/${r.base}`].includes(ref),
          ),
        );
      const existing = full?.rules?.find(
        (x) => x.type === "required_status_checks",
      );
      const checks =
        (existing?.parameters?.required_status_checks as
          | { context: string; integration_id?: number }[]
          | undefined) ?? [];
      if (
        existing?.parameters?.strict_required_status_checks_policy === true &&
        checks.some((c) => c.context === GATE && c.integration_id === app!.id)
      )
        continue;
      // GP7.1: the gate from the App, with strict checks on.
      const rule: Rule = {
        type: "required_status_checks",
        parameters: {
          do_not_enforce_on_create: false,
          ...existing?.parameters,
          strict_required_status_checks_policy: true,
          required_status_checks: [
            ...checks.filter((c) => c.context !== GATE),
            { context: GATE, integration_id: app.id },
          ],
        },
      };
      const what = full
        ? `Require ${GATE} from ${app.slug} (App ${app.id}), with strict checks, in ruleset "${full.name}" (${full.id}) on ${r.name}:${r.base}`
        : `Create ruleset "${RULESET}" on ${r.name}:${r.base} requiring ${GATE} from ${app.slug} (App ${app.id}), with strict checks`;
      out.push({
        what,
        run: async () => {
          if (!o.yes && !(await deps.ask(`${what}? [y/N] `))) {
            log(`Left the rulesets on ${r.name} as they are.`);
            return;
          }
          if (full)
            send("PUT", `repos/${r.name}/rulesets/${full.id}`, {
              rules: [
                ...(full.rules ?? []).filter(
                  (x) => x.type !== "required_status_checks",
                ),
                rule,
              ],
            });
          else
            send("POST", `repos/${r.name}/rulesets`, {
              name: RULESET,
              target: "branch",
              enforcement: "active",
              conditions: {
                ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] },
              },
              rules: [rule],
            });
          log(`Done: ${what}.`);
        },
      });
    }
    return out;
  }

  const changes = writes.filter((w) => !w.note).length;
  const held =
    rules.length && !deps.terminal
      ? `Without a terminal setup changes no ruleset. Run it in a terminal: ${command}`
      : undefined;
  if (o.preview) {
    let n = 0;
    for (const w of writes) log(w.note ? `   ${w.what}.` : `${++n}. ${w.what}`);
    if (!changes)
      log(`Setup on ${o.repo} is complete. It would make no write.`);
  } else
    try {
      for (const w of writes) {
        await w.run();
        if (!w.note && !rules.includes(w)) log(`Done: ${w.what}.`);
      }
    } finally {
      // GP10.3: a key from GitHub lives only in this private temporary file.
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    }
  for (const n of notes) log(n);
  if (held) log(held);
  if (!o.preview && !changes && !held)
    log(`Setup on ${o.repo} is complete. No write made.`);
}
