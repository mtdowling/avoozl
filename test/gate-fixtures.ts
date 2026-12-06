import type { GitHub, QueuedCommit } from "../src/github.ts";
import type { UpdateCandidate } from "../src/branch-updates.ts";
import { Ledger } from "../src/state.ts";
import { Evaluation, type Gate, type Pull } from "../src/gate.ts";
import { runPass, type Context } from "../src/pass.ts";
import { Forge, branch, pull, settings, setup, slug } from "./epic-fixtures.ts";

export const other = (
  number: number,
  sha: string,
  ref = `topic-${number}`,
): Pull => ({
  number,
  state: "open",
  draft: false,
  html_url: `https://github.com/${slug}/pull/${number}`,
  head: { ref, sha },
  base: { ref: "main" },
  user: { login: "bob" },
});

// The fixture forge, plus the PR list, statuses and status writes the gate
// reads and makes.
export class GateForge extends Forge {
  others: Pull[] = [];
  statuses = new Map<
    string,
    {
      context: string;
      state: string;
      description: string;
      created_at: string;
    }[]
  >();
  posts: string[] = [];
  /** Each PR's base by number, for a stacked PR; `main` otherwise. */
  bases = new Map<number, string>();
  private asPull(): Pull[] {
    return [...this.pulls].map(([ref, p]) => ({
      number: p.number,
      state: p.open ? "open" : "closed",
      draft: p.draft,
      html_url: p.url,
      head: { ref, sha: p.head },
      base: { ref: this.bases.get(p.number) ?? "main" },
      user: { login: "driver" },
    }));
  }
  private all() {
    return [...this.asPull(), ...this.others];
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const one = /\/pulls\/(\d+)$/.exec(endpoint);
    if (one && method === "GET")
      return structuredClone(this.all().find((p) => p.number === +one[1])) as T;
    const status = /\/statuses\/([^/]+)$/.exec(endpoint);
    if (status && method === "POST") {
      const s = input as {
        state: string;
        context: string;
        description: string;
      };
      this.posts.push(`${status[1]} ${s.state} ${s.description}`);
      this.statuses.set(status[1], [
        { ...s, created_at: `2026-01-01T13:0${this.posts.length}:00Z` },
        ...(this.statuses.get(status[1]) ?? []),
      ]);
      return null as T;
    }
    return super.api<T>(endpoint, method, input);
  }
  /** MQ4.2: queue entries by base, for bases whose rules require the gate. */
  queue = new Map<string, QueuedCommit[]>();
  override queueGated(_repo: string, base: string) {
    return this.queue.has(base);
  }
  override mergeQueue(_repo: string, base: string) {
    return structuredClone(this.queue.get(base) ?? []);
  }
  override list<T>(endpoint: string): T[] {
    if (endpoint.endsWith("/pulls?state=open"))
      return structuredClone(
        this.all().filter((p) => p.state === "open"),
      ) as T[];
    const status = /\/commits\/([^/]+)\/statuses$/.exec(endpoint);
    if (status)
      return structuredClone(this.statuses.get(status[1]) ?? []) as T[];
    return super.list<T>(endpoint);
  }
}

// CS5: design is claimed by a remote worker whose PR #11 passes `test`.
// `ended` makes a lookup say the worker ended its turn.
export function green(p = { ...settings, tasks: {} }) {
  const { c } = setup(),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = p;
  delete c.session;
  const lookup = { ended: false };
  c.worker = {
    call: (operation) => ({
      state: "accepted",
      id: "run",
      ...(operation === "lookup" && lookup.ended
        ? { wait: "human" as const }
        : {}),
    }),
  };
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design"));
  return { c, hub, lookup };
}
// GP2.1: a read-only pass with no worker, session or --land.
export function gate(c: Context, hub: GitHub = c.hub): Gate {
  return {
    hub,
    repo: slug,
    policy: c.policy,
    epics: () => {
      const updates: UpdateCandidate[] = [];
      const read = {
        ...c,
        worker: undefined,
        session: undefined,
        land: undefined,
        onUpdateCandidate: (u: UpdateCandidate) => updates.push(u),
      };
      return [
        { report: runPass(read, false), state: c.ledger.read().state, updates },
      ];
    },
  };
}
export const verdict = (c: Context, n = 11) =>
  new Evaluation(gate(c)).verdict(n)!;
