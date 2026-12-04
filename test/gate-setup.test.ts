import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PERMISSIONS,
  USES,
  blocked,
  created,
  gateSetup,
  manifest,
  olderMajor,
  page,
  slugFor,
  type Deps,
  type Run,
  type SetupOptions,
} from "../src/gate-setup.ts";

// GP6.1, GP8.2, GP10: `avoozl gate setup` against a fake gh that keeps
// GitHub's state in memory. Nothing here reaches GitHub.
const KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nfixture\n-----END RSA PRIVATE KEY-----\n";
const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const template = read("templates/gate/avoozl.yml"),
  hopTemplate = read("templates/gate/avoozl-hop.yml");

type Ruleset = {
  id: number;
  name: string;
  target: string;
  source_type: string;
  conditions: { ref_name: { include: string[] } };
  rules: { type: string; parameters?: Record<string, unknown> }[];
};
type FakeRepo = {
  owner: string;
  type: "User" | "Organization";
  base: string;
  /** Files by branch, then path. */
  files: Record<string, Record<string, string>>;
  vars: Record<string, string>;
  env?: { custom: boolean; policies: string[]; secret?: string };
  workflows: { name: string; path: string }[];
  actions: { enabled: boolean; allowed_actions: string };
  selected?: { github_owned_allowed: boolean; patterns_allowed: string[] };
  pulls: { number: number; head: string; sha: string; open: boolean }[];
  statuses: Record<string, { context: string; creator: { login: string } }[]>;
  rulesets: Ruleset[];
};
type World = {
  repos: Record<string, FakeRepo>;
  app?: { id: number; slug: string; owner: string };
  installs: { repos: string[] }[];
  /** gh's real OAuth login: no installation list, and no private App by slug. */
  oauth?: true;
};

const toolkit = (...repos: string[]) =>
  JSON.stringify({
    repositories: Object.fromEntries(
      repos.map((r, i) => [
        `r${i}`,
        { repository: r, base: "main", checks: ["test"] },
      ]),
    ),
  });
function repo(full: string, policy?: string, type: FakeRepo["type"] = "User") {
  return {
    owner: full.split("/")[0],
    type,
    base: "main",
    files: {
      main: policy ? { ".github/avoozl-toolkit.json": policy } : {},
    },
    vars: {},
    workflows: [{ name: "Test", path: ".github/workflows/test.yml" }],
    actions: { enabled: true, allowed_actions: "all" },
    pulls: [],
    statuses: {},
    rulesets: [],
  } as FakeRepo;
}
function world(...repos: [string, FakeRepo][]): World {
  return { repos: Object.fromEntries(repos), installs: [] };
}

type Call = { args: string[]; input?: string; stdin?: string };
const notFound = () => Error("gh: Not Found (HTTP 404)");
/** A fake gh over `w`: GETs read it, and every other call changes it. */
function fakeGh(w: World) {
  const calls: Call[] = [];
  const gh: Run = (args, options = {}) => {
    const stdin =
      options.stdin === undefined
        ? undefined
        : readFileSync(options.stdin, "utf8");
    calls.push({ args, input: options.input, stdin });
    const body = options.input ? JSON.parse(options.input) : undefined;
    if (args[0] === "secret") {
      w.repos[args[6]].env!.secret = stdin;
      return "";
    }
    if (args[0] === "variable") {
      w.repos[args[6]].vars[args[2]] = args[4];
      return "";
    }
    const method = args[1] === "-X" ? args[2] : "GET",
      path = method === "GET" ? args[1] : args[3];
    const url = new URL(path.replace(/^\//, ""), "https://api.test/");
    const parts = url.pathname.slice(1).split("/");
    const json = (v: unknown) => {
      if (v === undefined) throw notFound();
      return JSON.stringify(v);
    };
    if (parts[0] === "app-manifests") {
      assert.equal(method, "POST");
      w.app = { id: 42, slug: "avoozl-gate-example", owner: "example" };
      return json({ id: 42, slug: w.app.slug, pem: KEY });
    }
    if (parts[0] === "apps")
      return json(
        !w.oauth && w.app && w.app.slug === parts[1]
          ? { id: w.app.id, slug: w.app.slug, owner: { login: w.app.owner } }
          : undefined,
      );
    if (parts[0] === "user") {
      if (w.oauth)
        throw Error(
          "gh: You must authenticate with an access token authorized to a GitHub App in order to list installations (HTTP 403)",
        );
      const installs = w.installs.map((_, n) => ({
        id: n + 1,
        app_id: w.app!.id,
        app_slug: w.app!.slug,
        account: { login: w.app!.owner },
        repository_selection: "selected",
      }));
      if (parts.length === 2) return json({ installations: installs });
      return json({
        repositories: w.installs[+parts[2] - 1].repos.map((full_name) => ({
          full_name,
        })),
      });
    }
    const name = `${parts[1]}/${parts[2]}`,
      r = w.repos[name],
      rest = parts.slice(3).join("/");
    if (!r) throw notFound();
    if (!rest)
      return json({
        full_name: name,
        default_branch: r.base,
        private: false,
        owner: { login: r.owner, type: r.type },
      });
    const ref = url.searchParams.get("ref");
    if (rest.startsWith("contents/")) {
      const file = rest.slice("contents/".length);
      if (method === "PUT") {
        r.files[body.branch][file] = Buffer.from(
          body.content,
          "base64",
        ).toString();
        return "{}";
      }
      const text = r.files[ref!]?.[file];
      return json(
        text === undefined
          ? undefined
          : { content: Buffer.from(text).toString("base64") },
      );
    }
    if (rest === "actions/variables/AVOOZL_APP_ID")
      return json(
        r.vars.AVOOZL_APP_ID ? { value: r.vars.AVOOZL_APP_ID } : undefined,
      );
    if (rest === "environments/avoozl-gate") {
      if (method === "PUT") {
        r.env = {
          policies: [],
          ...r.env,
          custom: body.deployment_branch_policy.custom_branch_policies,
        };
        return "{}";
      }
      return json(
        r.env && {
          deployment_branch_policy: r.env.custom
            ? { protected_branches: false, custom_branch_policies: true }
            : null,
        },
      );
    }
    if (rest === "environments/avoozl-gate/deployment-branch-policies") {
      if (method === "POST") {
        r.env!.policies.push(args[5].replace("name=", ""));
        return "{}";
      }
      return json({
        branch_policies: r.env!.policies.map((n) => ({ name: n })),
      });
    }
    if (rest === "environments/avoozl-gate/secrets/AVOOZL_APP_KEY")
      return json(r.env?.secret ? { name: "AVOOZL_APP_KEY" } : undefined);
    if (rest === "actions/permissions") return json(r.actions);
    if (rest === "actions/permissions/selected-actions")
      return json(r.selected);
    if (rest === "actions/workflows") return json({ workflows: r.workflows });
    if (rest.startsWith("git/ref/heads/")) {
      const b = rest.slice("git/ref/heads/".length);
      return json(r.files[b] && { object: { sha: `${b}-sha` } });
    }
    if (rest === "git/refs") {
      r.files[body.ref.replace("refs/heads/", "")] = {
        ...r.files[r.base],
      };
      return "{}";
    }
    if (rest === "pulls" && method === "POST") {
      const number = r.pulls.length + 1;
      r.pulls.push({
        number,
        head: body.head,
        sha: `pr-${number}`,
        open: true,
      });
      return json({ html_url: `https://github.com/${name}/pull/${number}` });
    }
    if (rest === "pulls") {
      const head = url.searchParams.get("head")?.split(":")[1];
      return json(
        r.pulls
          .filter((p) => (head ? p.head === head && p.open : true))
          .map((p) => ({
            html_url: `https://github.com/${name}/pull/${p.number}`,
            head: { sha: p.sha },
          })),
      );
    }
    if (/^commits\/[^/]+\/statuses$/.test(rest))
      return json(r.statuses[parts[4]] ?? []);
    if (rest === "rulesets") {
      if (method === "POST") {
        r.rulesets.push({
          ...body,
          id: 100 + r.rulesets.length,
          source_type: "Repository",
        });
        return "{}";
      }
      return json(r.rulesets);
    }
    if (rest.startsWith("rulesets/")) {
      const s = r.rulesets.find((s) => s.id === +parts[4]);
      if (method === "PUT") {
        s!.rules = body.rules;
        return "{}";
      }
      return json(s);
    }
    throw Error(`The fake gh has no route for ${method} ${path}`);
  };
  /** The calls that change GitHub. */
  const writes = () =>
    calls.filter(
      (c) => c.args[0] !== "api" || (c.args[1] === "-X" && c.args[2] !== "GET"),
    );
  return { gh, calls, writes };
}

type Fake = ReturnType<typeof fakeGh>;
async function setup(
  w: World,
  o: Omit<SetupOptions, "repo"> & { repo?: string } = {},
  d: Partial<Deps> = {},
) {
  const fake: Fake = fakeGh(w),
    out: string[] = [],
    opened: string[] = [],
    forms: string[] = [],
    asked: string[] = [];
  await gateSetup(
    { repo: "example/widget", ...o },
    {
      gh: fake.gh,
      log: (s) => out.push(s),
      terminal: false,
      ask: async (q) => {
        asked.push(q);
        return true;
      },
      open: (url) => opened.push(url),
      create: async (_repo, form) => {
        forms.push(form);
        return "c0de";
      },
      ...d,
    },
  );
  return { ...fake, out, opened, forms, asked };
}
/** Each write as `METHOD path` or the gh command it ran. */
const shape = (c: Call) =>
  c.args[0] === "api"
    ? `${c.args[2]} ${c.args[3]}`
    : c.args.slice(0, 3).join(" ") + ` ${c.args.at(-1)}`;
const keyDirs = () =>
  readdirSync(tmpdir()).filter((f) => f.startsWith("avoozl-gate-key-"));
const noKey = (s: { calls: Call[]; out: string[] }) => {
  for (const c of s.calls) assert.ok(!c.args.join(" ").includes("PRIVATE KEY"));
  for (const line of s.out) assert.ok(!line.includes("PRIVATE KEY"));
};

const ENV = "repos/example/widget/environments/avoozl-gate";
const FIRST = [
  "POST /app-manifests/c0de/conversions",
  `PUT ${ENV}`,
  `POST ${ENV}/deployment-branch-policies`,
  "secret set AVOOZL_APP_KEY example/widget",
  "variable set AVOOZL_APP_ID example/widget",
  "POST repos/example/widget/git/refs",
  "PUT repos/example/widget/contents/.github/workflows/avoozl.yml",
  "PUT repos/example/widget/contents/.github/workflows/avoozl-hop.yml",
  "POST repos/example/widget/pulls",
];

for (const type of ["User", "Organization"] as const)
  test(`GP10.1, GP10.3, GP10.7: a first run on a${type === "User" ? " user" : "n organization"} repo makes D8's writes in order, prints no key, and a rerun makes none`, async () => {
    const w = world([
      "example/widget",
      repo("example/widget", toolkit("example/widget"), type),
    ]);
    const before = keyDirs();
    const first = await setup(w);
    assert.deepEqual(first.writes().map(shape), FIRST);
    assert.deepEqual(first.forms, [
      type === "User"
        ? "https://github.com/settings/apps/new"
        : "https://github.com/organizations/example/settings/apps/new",
    ]);
    // GP6.2: the main-only environment, and the key only on stdin.
    const widget = w.repos["example/widget"];
    assert.deepEqual(widget.env, {
      custom: true,
      policies: ["main"],
      secret: KEY,
    });
    assert.equal(widget.vars.AVOOZL_APP_ID, "42");
    noKey(first);
    assert.deepEqual(keyDirs(), before, "the key's temporary file is gone");
    // GP10.4: the install URL comes before the caller PR, and opens.
    const install =
      "https://github.com/apps/avoozl-gate-example/installations/new";
    assert.deepEqual(first.opened, [install]);
    const at = (s: string) => first.out.findIndex((l) => l.includes(s));
    assert.ok(at(`Install the App on example/widget: ${install}`) >= 0);
    assert.ok(
      at(install) < at("Opened https://github.com/example/widget/pull/1"),
    );
    // GP10.5: the caller on the setup branch, pinned to @v0, and main untouched.
    const files = widget.files["avoozl/gate-setup"];
    assert.match(
      files[".github/workflows/avoozl.yml"],
      /avoozl-gate\.yml@v0$/m,
    );
    assert.match(
      files[".github/workflows/avoozl.yml"],
      /workflows: \[Test, Avoozl hop]/,
    );
    assert.match(files[".github/workflows/avoozl.yml"], /branches: \[main]/);
    assert.match(files[".github/workflows/avoozl.yml"], /^ {6}tracker: ""$/m);
    assert.equal(files[".github/workflows/avoozl-hop.yml"], hopTemplate);
    assert.equal(widget.files.main[".github/workflows/avoozl.yml"], undefined);

    const second = await setup(w);
    assert.deepEqual(second.writes(), []);
    assert.ok(
      second.out.includes(
        "Merge the caller PR https://github.com/example/widget/pull/1.",
      ),
    );
    // The installation and the merge finish it.
    w.installs.push({ repos: ["example/widget"] });
    Object.assign(widget.files.main, files);
    widget.pulls[0].open = false;
    const third = await setup(w);
    assert.deepEqual(third.writes(), []);
    assert.deepEqual(third.opened, []);
    assert.deepEqual(third.out, [
      "Setup on example/widget is complete. No write made.",
    ]);
  });

test("GP10.7: --preview lists the same writes in order and makes none", async () => {
  const fresh = () =>
    world([
      "example/widget",
      repo("example/widget", toolkit("example/widget")),
    ]);
  const preview = await setup(fresh(), { preview: true });
  assert.deepEqual(preview.writes(), []);
  assert.deepEqual(preview.forms, []);
  assert.deepEqual(preview.opened, []);
  const listed = preview.out
    .filter((l) => /^\d+\. /.test(l))
    .map((l) => l.replace(/^\d+\. /, ""));
  const done = (await setup(fresh())).out
    .filter((l) => l.startsWith("Done: "))
    .map((l) => l.slice(6, -1));
  assert.deepEqual(listed, done);
  assert.equal(listed.length, 6);
  assert.match(
    listed[0],
    /^Create the App Avoozl gate \(example\) at https:\/\/github\.com\/settings\/apps\/new$/,
  );
  assert.ok(
    preview.out.includes("   Print the install URL for example/widget."),
  );
});

test("GP10.1, GP8.4: a tracker run sets up each destination, and another owner's is refused", async () => {
  const plans = toolkit("example/widget", "example/widget-docs");
  const w = world(
    ["example/widget-plans", repo("example/widget-plans", plans)],
    ["example/widget", repo("example/widget")],
    ["example/widget-docs", repo("example/widget-docs")],
  );
  const s = await setup(w, { repo: "example/widget-plans" });
  for (const name of [
    "example/widget-plans",
    "example/widget",
    "example/widget-docs",
  ]) {
    const r = w.repos[name];
    assert.equal(r.env?.secret, KEY, name);
    assert.equal(r.vars.AVOOZL_APP_ID, "42", name);
    assert.equal(r.pulls.length, 1, name);
  }
  noKey(s);
  // One App: created once, its key stored in each repo.
  assert.equal(
    s.writes().filter((c) => c.args.includes("/app-manifests/c0de/conversions"))
      .length,
    1,
  );
  const callerOf = (name: string) =>
    w.repos[name].files["avoozl/gate-setup"][".github/workflows/avoozl.yml"];
  assert.match(
    callerOf("example/widget-plans"),
    /^ {6}destinations: widget,widget-docs$/m,
  );
  assert.match(callerOf("example/widget-plans"), /^ {6}tracker: ""$/m);
  assert.match(
    callerOf("example/widget"),
    /^ {6}tracker: example\/widget-plans$/m,
  );
  assert.match(callerOf("example/widget"), /^ {6}repositories: widget-plans$/m);
  assert.match(callerOf("example/widget"), /^ {6}destinations: ""$/m);

  const foreign = world(
    [
      "example/widget-plans",
      repo("example/widget-plans", toolkit("example/widget", "other/gadget")),
    ],
    ["example/widget", repo("example/widget")],
  );
  const fake = fakeGh(foreign);
  await assert.rejects(
    gateSetup({ repo: "example/widget-plans" }, { gh: fake.gh, log: () => {} }),
    /other\/gadget is under another owner than example\/widget-plans/,
  );
  assert.deepEqual(fake.writes(), []);
});

test("D9: a caller on an older major is named", () => {
  const at = (major: number) =>
    template.replace("avoozl-gate.yml@v0", `avoozl-gate.yml@v${major}`);
  assert.equal(
    olderMajor("example/widget", at(0), at(1)),
    "example/widget's .github/workflows/avoozl.yml calls the gate at @v0, an older major than @v1.",
  );
  assert.equal(olderMajor("example/widget", template, template), null);
  assert.equal(olderMajor("example/widget", at(1), at(0)), null);
});

test("GP8.2, GP10.6: a caller missing a trigger and a blocked action are named", async () => {
  const caller = template
    .replace("  status:\n", "")
    .replace("types: [created, edited, deleted]", "types: [created]");
  const r = repo("example/widget", toolkit("example/widget"));
  r.files.main[".github/workflows/avoozl.yml"] = caller;
  r.files.main[".github/workflows/avoozl-hop.yml"] = hopTemplate.replace(
    "      - edited\n",
    "",
  );
  r.actions = { enabled: true, allowed_actions: "selected" };
  r.selected = {
    github_owned_allowed: false,
    patterns_allowed: ["mtdowling/*"],
  };
  const s = await setup(world(["example/widget", r]), { preview: true });
  const named = s.out.filter((l) => !/^\d+\. |^ {3}/.test(l));
  assert.deepEqual(named, [
    "example/widget's Actions settings don't allow actions/create-github-app-token@v3.",
    "example/widget's Actions settings don't allow actions/checkout@v6.",
    "example/widget's Actions settings don't allow actions/setup-node@v6.",
    "example/widget's Actions settings don't allow actions/upload-artifact@v4.",
    "example/widget's .github/workflows/avoozl.yml lacks the trigger status.",
    "example/widget's .github/workflows/avoozl.yml lacks the trigger issue_comment edited.",
    "example/widget's .github/workflows/avoozl.yml lacks the trigger issue_comment deleted.",
    "example/widget's .github/workflows/avoozl-hop.yml lacks the trigger pull_request edited.",
  ]);
  // An existing caller is left as it is: no caller PR is planned.
  assert.ok(s.out.every((l) => !l.includes("Open a PR")));
});

test("GP10.6: Actions settings block the reusable workflow unless a pattern allows it", () => {
  const off = { enabled: false, allowed_actions: "all" };
  assert.deepEqual(blocked("example/widget", off, undefined), USES);
  const local = { enabled: true, allowed_actions: "local_only" };
  assert.deepEqual(blocked("example/widget", local, undefined), USES);
  const selected = { enabled: true, allowed_actions: "selected" };
  assert.deepEqual(
    blocked("example/widget", selected, {
      github_owned_allowed: true,
      patterns_allowed: [],
    }),
    [USES[0]],
  );
  for (const pattern of [
    "mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0",
    "mtdowling/avoozl/*",
  ])
    assert.deepEqual(
      blocked("example/widget", selected, {
        github_owned_allowed: true,
        patterns_allowed: [pattern],
      }),
      [],
      pattern,
    );
  assert.deepEqual(
    blocked(
      "example/widget",
      { enabled: true, allowed_actions: "all" },
      undefined,
    ),
    [],
  );
});

/** A complete setup on example/widget, installed, whose App posted the gate. */
function complete(posted = true) {
  const w = world([
    "example/widget",
    repo("example/widget", toolkit("example/widget")),
  ]);
  const r = w.repos["example/widget"];
  w.app = { id: 42, slug: "avoozl-gate-example", owner: "example" };
  w.installs.push({ repos: ["example/widget"] });
  r.env = { custom: true, policies: ["main"], secret: KEY };
  r.vars.AVOOZL_APP_ID = "42";
  r.files.main[".github/workflows/avoozl.yml"] = template;
  r.files.main[".github/workflows/avoozl-hop.yml"] = hopTemplate;
  r.pulls.push({ number: 1, head: "feature", sha: "abc", open: true });
  if (posted)
    r.statuses.abc = [
      {
        context: "avoozl/gate",
        creator: { login: "avoozl-gate-example[bot]" },
      },
    ];
  r.rulesets.push({
    id: 7,
    name: "main",
    target: "branch",
    source_type: "Repository",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"] } },
    rules: [{ type: "deletion" }],
  });
  return w;
}

test("GP10.8: --require with no terminal changes no ruleset and prints the command", async () => {
  const w = complete();
  const s = await setup(w, { require: true, yes: true });
  assert.deepEqual(s.writes(), []);
  assert.deepEqual(s.asked, []);
  assert.deepEqual(s.out, [
    "Without a terminal setup changes no ruleset. Run it in a terminal: avoozl gate setup --repo example/widget --require",
  ]);
  assert.deepEqual(w.repos["example/widget"].rulesets[0].rules, [
    { type: "deletion" },
  ]);
});

test("GP7.1, GP10.8: --require asks in a terminal, naming the repo, ruleset and rule, then adds it", async () => {
  const w = complete();
  const s = await setup(w, { require: true }, { terminal: true });
  assert.deepEqual(s.asked, [
    'Require avoozl/gate from avoozl-gate-example (App 42), with strict checks, in ruleset "main" (7) on example/widget:main? [y/N] ',
  ]);
  assert.deepEqual(s.writes().map(shape), [
    "PUT repos/example/widget/rulesets/7",
  ]);
  assert.deepEqual(w.repos["example/widget"].rulesets[0].rules, [
    { type: "deletion" },
    {
      type: "required_status_checks",
      parameters: {
        do_not_enforce_on_create: false,
        strict_required_status_checks_policy: true,
        required_status_checks: [
          { context: "avoozl/gate", integration_id: 42 },
        ],
      },
    },
  ]);
  // Required now: a rerun asks nothing and writes nothing.
  const again = await setup(w, { require: true }, { terminal: true });
  assert.deepEqual([again.asked, again.writes()], [[], []]);
  // A no, and --yes, which skips only the question.
  const no = complete();
  const declined = await setup(
    no,
    { require: true },
    { terminal: true, ask: async () => false },
  );
  assert.deepEqual(declined.writes(), []);
  assert.ok(
    declined.out.includes("Left the rulesets on example/widget as they are."),
  );
  const yes = await setup(
    complete(),
    { require: true, yes: true },
    { terminal: true },
  );
  assert.deepEqual([yes.asked.length, yes.writes().length], [0, 1]);
});

test("GP10.8: --require refuses before the App has posted a gate status", async () => {
  const fake = fakeGh(complete(false));
  await assert.rejects(
    gateSetup(
      { repo: "example/widget", require: true, yes: true },
      { gh: fake.gh, log: () => {}, terminal: true, ask: async () => true },
    ),
    /avoozl-gate-example\[bot] hasn't posted avoozl\/gate on example\/widget yet/,
  );
  assert.deepEqual(fake.writes(), []);
});

test("GP10.4, GP10.7, GP10.8: a gh login that can't list installations still sets up, reruns with no write, and requires the gate", async () => {
  const w = world([
    "example/widget",
    repo("example/widget", toolkit("example/widget")),
  ]);
  w.oauth = true;
  const install =
    "https://github.com/apps/avoozl-gate-example/installations/new";
  const preview = await setup(w, { preview: true });
  assert.deepEqual(preview.writes(), []);
  assert.ok(
    preview.out.includes(
      "   Print the install URL for example/widget, since your gh login can't list the App's installations.",
    ),
  );
  const first = await setup(w);
  assert.deepEqual(first.writes().map(shape), FIRST);
  assert.deepEqual(first.opened, [install]);
  assert.ok(
    first.out.includes(
      `Your gh login can't list the App's installations. Check that the App is installed on example/widget: ${install}`,
    ),
  );
  // Installed and merged: the rerun names the URL, opens nothing and writes nothing.
  const widget = w.repos["example/widget"];
  Object.assign(widget.files.main, widget.files["avoozl/gate-setup"]);
  widget.pulls[0].open = false;
  const again = await setup(w);
  assert.deepEqual([again.writes(), again.opened], [[], []]);
  assert.ok(
    again.out.includes("Setup on example/widget is complete. No write made."),
  );
  // --require takes the App's posted gate as proof of the install.
  const done = complete();
  done.oauth = true;
  const s = await setup(done, { require: true, yes: true }, { terminal: true });
  assert.deepEqual(s.writes().map(shape), [
    "PUT repos/example/widget/rulesets/7",
  ]);
  const unposted = complete(false);
  unposted.oauth = true;
  await assert.rejects(
    setup(unposted, { require: true, yes: true }, { terminal: true }),
    /avoozl-gate-example\[bot] hasn't posted avoozl\/gate/,
  );
});

test("GP10.3: a repo added once the App exists takes its key from --key and leaves the file", async () => {
  const w = complete();
  w.repos["example/widget"].files.main[".github/avoozl-toolkit.json"] = toolkit(
    "example/widget",
    "example/widget-docs",
  );
  w.repos["example/widget-docs"] = repo("example/widget-docs");
  const fake = fakeGh(w);
  await assert.rejects(
    gateSetup({ repo: "example/widget" }, { gh: fake.gh, log: () => {} }),
    /example\/widget-docs has no AVOOZL_APP_KEY\. Generate a private key at https:\/\/github\.com\/settings\/apps\/avoozl-gate-example and pass it with --key FILE\./,
  );
  const dir = mkdtempSync(join(tmpdir(), "avoozl-key-test-"));
  try {
    const key = join(dir, "app.pem");
    writeFileSync(key, KEY);
    const s = await setup(w, { key });
    assert.deepEqual(s.writes().map(shape).slice(0, 4), [
      "PUT repos/example/widget-docs/environments/avoozl-gate",
      "POST repos/example/widget-docs/environments/avoozl-gate/deployment-branch-policies",
      "secret set AVOOZL_APP_KEY example/widget-docs",
      "variable set AVOOZL_APP_ID example/widget-docs",
    ]);
    assert.equal(w.repos["example/widget-docs"].env?.secret, KEY);
    assert.equal(readFileSync(key, "utf8"), KEY, "the --key file stays");
    noKey(s);
    assert.ok(
      s.out.includes(
        "Install the App on example/widget-docs: https://github.com/apps/avoozl-gate-example/installations/new",
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GP6.2: setup refuses an environment that allows another branch", async () => {
  const w = complete();
  w.repos["example/widget"].env!.policies.push("dev");
  const fake = fakeGh(w);
  await assert.rejects(
    gateSetup({ repo: "example/widget" }, { gh: fake.gh, log: () => {} }),
    /avoozl-gate on example\/widget also allows dev; remove it first\./,
  );
  assert.deepEqual(fake.writes(), []);
});

test("GP6.1, D8: the manifest asks for what the reusable workflow's tokens ask for, with no webhook", () => {
  const reusable = read(".github/workflows/avoozl-gate.yml");
  const level = { read: 1, write: 2 } as Record<string, number>;
  const asked: Record<string, string> = {};
  for (const [, name, value] of reusable.matchAll(
    /permission-([a-z-]+): ([a-z]+)/g,
  )) {
    const key = name.replaceAll("-", "_");
    if (!asked[key] || level[value] > level[asked[key]]) asked[key] = value;
  }
  const m = manifest("example/widget", "http://127.0.0.1:1/created");
  assert.deepEqual(m.default_permissions, asked);
  assert.deepEqual(PERMISSIONS, asked);
  assert.equal(m.public, false);
  assert.equal(m.hook_attributes.active, false);
  assert.deepEqual(m.default_events, []);
  assert.equal(slugFor("example"), "avoozl-gate-example");
  assert.match(
    page(m, "s"),
    /action="https:\/\/github\.com\/settings\/apps\/new\?state=s"/,
  );
  const source = read("src/gate-setup.ts");
  assert.doesNotMatch(source, /log\([^)]*(pem|made\)|conversion)/);
});

test("GP10.6: setup checks every action the reusable workflow and the caller use", () => {
  const reusable = read(".github/workflows/avoozl-gate.yml");
  const uses = [
    /uses: (mtdowling\/avoozl\/\S+)/.exec(template)![1],
    ...new Set(
      [...reusable.matchAll(/^ *(?:- )?uses: (\S+)/gm)].map((m) => m[1]),
    ),
  ];
  assert.deepEqual(USES, uses);
});

test("GP10.2: the setup page and its redirect stay on 127.0.0.1 and check the state", async () => {
  let shown!: (url: string) => void;
  const url = new Promise<string>((resolve) => (shown = resolve));
  const form = "https://github.com/organizations/example/settings/apps/new";
  const code = created("example/widget", form, shown);
  const base = new URL(await url);
  assert.equal(base.hostname, "127.0.0.1");
  const html = await (await fetch(base)).text();
  assert.ok(html.includes(`http://127.0.0.1:${base.port}/created`));
  assert.ok(html.includes(`action="${form}?state=`));
  const state = /apps\/new\?state=(\w+)/.exec(html)![1];
  const wrong = await fetch(new URL("/created?code=c0de&state=x", base));
  assert.equal(wrong.status, 400);
  await wrong.text();
  const right = await fetch(new URL(`/created?code=c0de&state=${state}`, base));
  assert.equal(right.status, 200);
  await right.text();
  assert.equal(await code, "c0de");
});

test("GP10.8: the epic skill leaves --require to a person", () => {
  assert.match(
    read("skill/avoozl-epic/SKILL.md"),
    /Never run `avoozl gate setup` with `--require`/,
  );
});
