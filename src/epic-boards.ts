import { GitHubHttpError, type GitHub } from "./github.ts";
import { parseBoard, type Projects } from "./policy.ts";
import type { Journal } from "./state.ts";

interface Found {
  url: string;
  title: string;
  public: boolean;
}
// §D3: one read gives the owner's ID, the shared board's ID and visibility,
// and the owner's boards whose title holds the epic's name.
const READ = `query($login: String!, $number: Int!, $title: String!) {
  repositoryOwner(login: $login) {
    id
    ... on ProjectV2Owner {
      projectV2(number: $number) { id public }
      projectsV2(first: 100, query: $title) { nodes { url title public } }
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
    projectV2 { id }
  }
}`;
/** The board an epic's items go on besides the shared board, if any. */
export const epicBoardUrl = (p: Projects, state: Journal) =>
  p.epics[state.epic] ?? state.epicBoard;
const projectsError = (e: unknown) =>
  e instanceof GitHubHttpError ||
  (e instanceof Error && e.message.startsWith("GraphQL: "));
/**
 * PJ2.5, PJ2.6, PJ1.5: gives the epic its own board on a writing pass.
 * It records a board with exactly the epic's title, or else copies the
 * shared board under its owner, sets the copy to the board visibility and
 * records it. Returns the pass's actions, and the Needs you text when the
 * shared or found board is public in a private tracker.
 */
export function epicBoard(
  hub: GitHub,
  p: Projects,
  state: Journal,
  secret: boolean,
  save: () => void,
): { actions: string[]; wait?: string } {
  if (!p.epicBoards || epicBoardUrl(p, state)) return { actions: [] };
  const shared = parseBoard(p.board)!,
    title = state.epic,
    leak = (url: string) =>
      `${url} is public, but the tracker ${state.tracking} is private, so Avoozl writes nothing to it. Make the board private, or name another board in the tracker policy.`;
  try {
    const owner = hub.api<{
      data: {
        repositoryOwner: {
          id: string;
          projectV2: { id: string; public: boolean } | null;
          projectsV2: { nodes: Found[] };
        } | null;
      };
    }>("graphql", "POST", {
      query: READ,
      variables: { login: shared.owner, number: shared.number, title },
    }).data.repositoryOwner;
    if (!owner?.projectV2)
      return { actions: [`GitHub has no board ${p.board} to copy.`] };
    // shortcut: reads the first 100 boards whose title holds the epic's
    // name; page through them when an owner has more.
    const found = owner.projectsV2.nodes.find((n) => n.title === title);
    if (found) {
      state.epicBoard = found.url;
      save();
      return {
        actions: [`Recorded the board ${found.url} for ${title}`],
        ...(found.public && secret ? { wait: leak(found.url) } : {}),
      };
    }
    // PJ1.5: a public shared board in a private tracker gets no copy.
    if (owner.projectV2.public && secret)
      return { actions: [], wait: leak(p.board) };
    const copy = hub.api<{
      data: { copyProjectV2: { projectV2: { id: string; url: string } } };
    }>("graphql", "POST", {
      query: COPY,
      variables: { project: owner.projectV2.id, owner: owner.id, title },
    }).data.copyProjectV2.projectV2;
    // shortcut: a copy whose visibility write fails isn't recorded, so the
    // next pass finds it by title and records it as it is, unchanged.
    hub.api("graphql", "POST", {
      query: VISIBILITY,
      variables: { project: copy.id, public: !secret },
    });
    state.epicBoard = copy.url;
    save();
    return {
      actions: [
        `Created the ${secret ? "private" : "public"} board ${copy.url} for ${title}`,
      ],
    };
  } catch (e) {
    if (!projectsError(e)) throw e;
    return {
      actions: [
        `GitHub refused the board for ${title}: ${(e as Error).message}`,
      ],
    };
  }
}
