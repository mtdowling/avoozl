import { GitHubHttpError, type GitHub } from "./github.ts";
import { parseBoard, type Projects } from "./policy.ts";
import type { Journal } from "./state.ts";

interface Found {
  url: string;
  title: string;
  public: boolean;
}
// §D3: one read gives the owner's ID, the shared board's ID and the owner's
// boards whose title holds the epic's name.
const READ = `query EpicBoard($login: String!, $number: Int!, $title: String!) {
  repositoryOwner(login: $login) {
    id
    ... on ProjectV2Owner {
      projectV2(number: $number) { id }
      projectsV2(first: 100, query: $title) { nodes { id url title public } }
    }
  }
}`;
const COPY = `mutation($project: ID!, $owner: ID!, $title: String!) {
  copyProjectV2(input: { projectId: $project, ownerId: $owner, title: $title, includeDraftIssues: false }) {
    projectV2 { id url }
  }
}`;
const VISIBILITY = `mutation($project: ID!, $public: Boolean!) {
  updateProjectV2(input: { projectId: $project, public: $public }) {
    projectV2 { id public }
  }
}`;
/**
 * A board's ID and visibility, or null when its owner has no such board.
 * GitHub fails a whole request for one bad board, so each board is read on
 * its own.
 */
function readBoard(hub: GitHub, url: string) {
  const b = parseBoard(url)!;
  return (
    hub.api<{
      data: {
        b0: { projectV2?: { id: string; public: boolean } | null } | null;
      };
    }>("graphql", "POST", {
      query: `query BoardVisibility($l0: String!, $n0: Int!) {
  b0: repositoryOwner(login: $l0) { ... on ProjectV2Owner { projectV2(number: $n0) { id public } } }
}`,
      variables: { l0: b.owner, n0: b.number },
    }).data.b0?.projectV2 ?? null
  );
}
/** The board an epic's items go on besides the shared board, if any. */
export const epicBoardUrl = (p: Projects, state: Journal) =>
  p.epics[state.epic] ?? state.epicBoard;
/**
 * PJ2.2, PJ1.5: the boards item sync writes, the shared board and the
 * epic's board. A private tracker writes only to a board that read private.
 */
export const syncBoards = (p: Projects, state: Journal, secret: boolean) =>
  [...new Set([p.board, epicBoardUrl(p, state)])].filter(
    (u): u is string => !!u && (!secret || state.boardChecks?.[u] === false),
  );
const projectsError = (e: unknown) =>
  e instanceof GitHubHttpError ||
  (e instanceof Error && e.message.startsWith("GraphQL: "));
/** GitHub's answer for a board that was deleted or can't be seen. */
const boardGone = (e: unknown) =>
  e instanceof Error &&
  e.message.startsWith("GraphQL: Could not resolve to a ProjectV2");
/**
 * PJ1.5, PJ2.5, PJ2.6: on a writing pass, keeps the epic's boards safe and
 * gives the epic its own board.
 *
 * In a private tracker, each board in the policy or recorded for the epic
 * is read until it reads private, and one Needs you row names each that is
 * public. A board that read private isn't read again. shortcut: a board a
 * person makes public later is caught only by a later read, such as the
 * item sync's field read.
 *
 * With `epicBoards` on and no board named or recorded, the pass records a
 * board titled exactly after the epic, or copies the shared board under its
 * owner and records the copy. It then sets the copy to the board
 * visibility, and retries that write on each pass until GitHub takes it.
 */
export function epicBoard(
  hub: GitHub,
  p: Projects,
  state: Journal,
  secret: boolean,
  save: () => void,
): { actions: string[]; wait?: string } {
  const actions: string[] = [],
    title = state.epic,
    checks: Record<string, boolean> = { ...state.boardChecks },
    leaks = () =>
      [p.board, epicBoardUrl(p, state)].filter(
        (u, i, all): u is string =>
          !!u && all.indexOf(u) === i && secret && checks[u] === true,
      ),
    result = () => {
      if (Object.keys(checks).length) state.boardChecks = checks;
      save();
      const shown = leaks();
      return shown.length
        ? {
            actions,
            wait: `${shown.join(" and ")} ${shown.length > 1 ? "are" : "is"} public, but the tracker ${state.tracking} is private, so Avoozl writes nothing to ${shown.length > 1 ? "them" : "it"}. Make ${shown.length > 1 ? "each board" : "the board"} private, or name another board in the tracker policy.`,
          }
        : { actions };
    };
  try {
    // PJ1.5: only a private tracker's boards can show what they shouldn't.
    const unread = [p.board, epicBoardUrl(p, state)].filter(
      (u, i, all): u is string =>
        !!u && all.indexOf(u) === i && secret && checks[u] !== false,
    );
    // A board GitHub refuses to read keeps no check, so it is read again
    // next pass and hides no other board's row.
    for (const url of unread)
      try {
        checks[url] = !!readBoard(hub, url)?.public;
      } catch (e) {
        if (!projectsError(e)) throw e;
        actions.push(
          `GitHub refused to read the board ${url}: ${(e as Error).message}`,
        );
      }
    // PJ2.5: a copy whose visibility write failed gets it again, unless the
    // policy names the epic's board instead.
    if (!p.epics[state.epic] && state.epicBoard && state.epicBoardUnset) {
      let b;
      try {
        b = readBoard(hub, state.epicBoard);
      } catch (e) {
        if (!boardGone(e)) throw e;
        b = null;
      }
      if (!b) {
        // A deleted copy is forgotten, so it fails no later pass.
        actions.push(`Forgot the deleted board ${state.epicBoard}`);
        delete state.epicBoard;
        delete state.epicBoardUnset;
      } else if (b.public !== !secret) setVisibility(b.id);
      else delete state.epicBoardUnset;
      return result();
    }
    if (
      !p.epicBoards ||
      epicBoardUrl(p, state) ||
      (secret && checks[p.board] !== false)
    )
      return result();
    const shared = parseBoard(p.board)!,
      owner = hub.api<{
        data: {
          repositoryOwner: {
            id: string;
            projectV2: { id: string } | null;
            projectsV2: { nodes: Found[] };
          } | null;
        };
      }>("graphql", "POST", {
        query: READ,
        variables: { login: shared.owner, number: shared.number, title },
      }).data.repositoryOwner;
    if (!owner?.projectV2) {
      actions.push(`GitHub has no board ${p.board} to copy.`);
      return result();
    }
    // shortcut: reads the first 100 boards whose title holds the epic's
    // name; page through them when an owner has more.
    const found = owner.projectsV2.nodes.find((n) => n.title === title);
    if (found) {
      state.epicBoard = found.url;
      if (secret) checks[found.url] = found.public;
      actions.push(`Recorded the board ${found.url} for ${title}`);
      return result();
    }
    hub.spaceMutation();
    const copy = hub.api<{
      data: { copyProjectV2: { projectV2: { id: string; url: string } } };
    }>("graphql", "POST", {
      query: COPY,
      variables: { project: owner.projectV2.id, owner: owner.id, title },
    }).data.copyProjectV2.projectV2;
    // PJ2.6: the copy is recorded before its visibility is set, so a lost
    // visibility write is retried on this board and makes no second one.
    state.epicBoard = copy.url;
    state.epicBoardUnset = true;
    save();
    actions.push(`Created the board ${copy.url} for ${title}`);
    setVisibility(copy.id);
    return result();
  } catch (e) {
    if (!projectsError(e)) throw e;
    actions.push(
      `GitHub refused the board for ${title}: ${(e as Error).message}`,
    );
    return result();
  }
  function setVisibility(id: string) {
    hub.spaceMutation();
    const shown = hub.api<{
      data: { updateProjectV2: { projectV2: { public: boolean } } };
    }>("graphql", "POST", {
      query: VISIBILITY,
      variables: { project: id, public: !secret },
    }).data.updateProjectV2.projectV2.public;
    // Only the visibility GitHub reports is recorded.
    if (shown !== !secret) return;
    delete state.epicBoardUnset;
    if (secret) checks[state.epicBoard!] = false;
    actions.push(
      `Set the board ${state.epicBoard} to ${secret ? "private" : "public"}`,
    );
  }
}
