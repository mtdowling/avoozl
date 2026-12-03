import { BOT_LINE } from "./github-api.ts";
import type { GitHub } from "./github.ts";
import type { Leaf } from "./plan.ts";

export interface ThreadComment {
  id: number;
  body: string;
  user: { login: string; type?: string } | null;
  /** The App that posted the comment. No user can set it. */
  performed_via_github_app?: { id: number } | null;
}
/** CS1: a counted command that names a worker task of the thread's spec. */
export interface Command {
  word: "steer" | "stop" | "resume";
  task: string;
  author: string;
  id: number;
  url: string;
}
/** CS2.5: every assignment and repair round carries this rule. */
export const commentRule =
  "Never start a PR or issue comment with /avoozl. Only a person posts Avoozl commands.";
const words = ["steer", "stop", "resume"] as const;

/** CS1.2: the trimmed first line, when it starts with `/avoozl` and a space or its end. */
export function commandLine(body: string) {
  const line = body.split(/\r?\n/, 1)[0].trim();
  return /^\/avoozl(?:\s|$)/.test(line) ? line : undefined;
}

/**
 * CS1.3-CS1.5, CS4.1: the command a line names, or why Avoozl refuses it.
 * `tasks` are the tasks of the spec that owns the thread.
 */
export function parseCommand(body: string, tasks: Leaf[], spec: string) {
  const line = commandLine(body)!,
    [, word, id, ...extra] = line.split(/\s+/);
  const refuse = (refusal: string) => ({ line, refusal });
  if (!word) return refuse("It names no command word.");
  if (!(words as readonly string[]).includes(word))
    return refuse(`\`${word}\` is not a command. Use steer, stop or resume.`);
  if (!id) return refuse("It names no task.");
  if (extra.length) return refuse("It has words after the task ID.");
  if (
    word === "steer" &&
    !body
      .split(/\r?\n/)
      .slice(1)
      .some((l) => l.trim())
  )
    return refuse("A steer needs input on the lines after the command.");
  const task = tasks.find(
    (t) => !t.manual && !t.linked && (t.key === id || t.id === id),
  );
  if (!task) return refuse(`\`${id}\` is not a worker task of \`${spec}\`.`);
  return {
    line,
    word: word as Command["word"],
    task: task.id,
    refusal: undefined,
  };
}

const refusedMark = (id: number) => `<!-- avoozl:refused ${id} -->`;
/** GP9.3: the last line of the App's receipt for command comment `id`. */
export const acceptedMark = (id: number, word: string, task: string) =>
  `<!-- avoozl:accepted ${id} ${word} ${task} -->`;
const answerLine = /^<!-- avoozl:(?:accepted|refused) (\d+)[ -]/,
  acceptedLine = /^<!-- avoozl:accepted (\d+) (steer|stop|resume) (\S+) -->$/;
const fromApp = (c: ThreadComment, app: number | undefined) =>
  app !== undefined && c.performed_via_github_app?.id === app;
const lastLine = (body: string) => body.trimEnd().split(/\r?\n/).at(-1) ?? "";

export interface Thread {
  /** The repository that holds the thread: the tracker or a destination. */
  repo: string;
  /** The spec issue or task PR number. */
  number: number;
  /** The thread's GitHub URL, which comment links extend. */
  url: string;
  spec: string;
  tasks: Leaf[];
}

/**
 * CS2: each comment, in ID order, that a writer other than the runner
 * posted as a command, with its parse. It makes no write.
 */
export function commandComments(
  thread: Thread,
  comments: ThreadComment[],
  o: { runner: string; writer: (repo: string, login: string) => boolean },
) {
  return [...comments]
    .sort((a, b) => a.id - b.id)
    .flatMap((c) => {
      const login = c.user?.login;
      if (
        !login ||
        // GP9.3: no bot's comment is a command.
        c.user?.type === "Bot" ||
        login.endsWith("[bot]") ||
        c.body.startsWith(BOT_LINE) ||
        c.body.includes("<!-- avoozl") ||
        !commandLine(c.body) ||
        login.toLowerCase() === o.runner.toLowerCase() ||
        !o.writer(thread.repo, login)
      )
        return [];
      return [
        {
          c,
          login,
          url: `${thread.url}#issuecomment-${c.id}`,
          parsed: parseCommand(c.body, thread.tasks, thread.spec),
        },
      ];
    });
}

/**
 * GP9.3: answers once, in ID order, each counted command in the thread the
 * App hasn't answered: a receipt for a good command, the refusal for a bad
 * one. `app` is the App whose comments are answers, and `finished` says
 * whether a task's state records a landing. Returns what it posted.
 */
export function answerThread(
  hub: GitHub,
  thread: Thread,
  comments: ThreadComment[],
  o: {
    runner: string;
    writer: (repo: string, login: string) => boolean;
    app: number;
    finished: (task: string) => boolean;
  },
) {
  const answered = new Set(
    comments.flatMap((c) => {
      const m = fromApp(c, o.app) && answerLine.exec(lastLine(c.body));
      return m ? [+m[1]] : [];
    }),
  );
  const posted: { url: string; word?: string; refusal?: string }[] = [];
  for (const { c, url, parsed } of commandComments(thread, comments, o)) {
    if (answered.has(c.id)) continue;
    let refusal = parsed.refusal;
    // CS4.2: a landed task takes no steer or stop.
    if (
      parsed.refusal === undefined &&
      parsed.word !== "resume" &&
      o.finished(parsed.task)
    )
      refusal = `\`${parsed.task}\` already landed.`;
    const said =
      parsed.refusal === undefined && refusal === undefined
        ? [
            `Avoozl accepted this command for \`${parsed.task}\`.`,
            acceptedMark(c.id, parsed.word, parsed.task),
          ]
        : [`Avoozl refused this command. ${refusal}`, refusedMark(c.id)];
    hub.api(`repos/${thread.repo}/issues/${thread.number}/comments`, "POST", {
      body: [said[0], "", `> ${parsed.line}`, "", url, said[1]].join("\n"),
    });
    posted.push(
      parsed.refusal === undefined && refusal === undefined
        ? { url, word: parsed.word }
        : { url, refusal },
    );
  }
  return posted;
}

/**
 * GP9.4: the commands the App's receipts above `mark` accepted, in receipt
 * order, each with its receipt's ID. A command deleted before its receipt
 * is read counts for nothing.
 */
export function receipts(
  thread: { url: string },
  comments: ThreadComment[],
  app: number | undefined,
  mark?: number,
) {
  return comments
    .filter((r) => r.id > (mark ?? 0) && fromApp(r, app))
    .sort((a, b) => a.id - b.id)
    .flatMap((r) => {
      const m = acceptedLine.exec(lastLine(r.body)),
        c = m && comments.find((x) => x.id === +m[1]);
      if (!m || !c?.user) return [];
      const command: Command = {
        word: m[2] as Command["word"],
        task: m[3],
        author: c.user.login,
        id: c.id,
        url: `${thread.url}#issuecomment-${c.id}`,
      };
      return [{ receipt: r.id, command }];
    });
}
