import { integrate, type FinalLine } from "../src/integration.ts";
import { policy, type Destination } from "../src/policy.ts";
import type { PullFact } from "../src/github.ts";
import type { Journal } from "../src/state.ts";
import { Forge, now, pull, slug } from "./epic-fixtures.ts";

/** One task landed on `develop`, whose final PR into `main` is `final`. */
export function final(over: Record<string, unknown> = {}, task = {}) {
  const p = policy({
    specsPath: "specs",
    specsBranch: "trunk",
    runner: "driver",
    repositories: {
      sdk: {
        repository: slug,
        base: "develop",
        checks: ["test"],
        method: "squash",
        landing: "auto",
        ...task,
      },
    },
    integrations: { sdk: { base: "main", checks: ["ci"], ...over } },
  });
  const hub = new Forge();
  hub.branches.set("develop", "frozen");
  hub.branches.set("main", "main-1");
  const proof = {
    task: "design",
    head: "task-head",
    repository: slug,
    commit: "task-merge",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  const state: Journal = {
    version: 1,
    epic: "mapping",
    tracking: slug,
    specIssues: {},
    tasks: {
      design: {
        finished: proof,
        attempt: {
          assignment: {
            task: "design",
            start: "claim-start",
            destination: p.repositories.sdk,
          } as never,
          session: "one",
          host: "local",
        },
      },
    },
  };
  const facts = pull("integrate", {
    number: 30,
    url: `https://github.com/${slug}/pull/30`,
    branch: "develop",
    head: "frozen",
  });
  hub.pulls.set("develop", facts);
  const merged: string[] = [];
  hub.merge = (d: Destination, q: PullFact) => {
    merged.push(`${d.method} ${q.head}`);
  };
  const run = (o: { at?: string; line?: FinalLine } = {}) =>
    integrate(
      hub,
      p,
      state,
      new Map([["design", proof]]),
      true,
      () => {},
      true,
      o.at ?? now,
      true,
      o.line,
    )[0];
  return { hub, state, facts, merged, run };
}

/** Calls `made` with each PR a pass opens on `hub`, as GitHub creates it. */
export function onPullCreate(
  hub: Forge,
  made: (body: Record<string, string>) => void,
) {
  const api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", body?: unknown): T => {
    if (endpoint !== `repos/${slug}/pulls` || method !== "POST")
      return api<T>(endpoint, method, body);
    made(body as Record<string, string>);
    return null as T;
  };
}
