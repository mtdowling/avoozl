// The early review pull request's body (pf-6.3, PF12.3, feedback routing
// §D13), kept apart so landing writes its done form with the same text.
//
// Avoozl owns the body up to and including its one marker. A person's text
// after the marker is kept on each edit. A body with no marker is a person's
// rewrite: Avoozl writes its part above it and adds the marker between.
import { defuseMentions, POSTED } from "../github/github-posted.ts";

export interface EarlyBodyInput {
  // `spec/task` as the body names it, or the opaque name of a private plan.
  name: string;
  title: string;
  number: number;
  commit: string;
  ready: string;
  underway: string;
  // The task's approved acceptance bullets, in order.
  acceptance: string[];
  // Their 1-based positions the checkpoint covers.
  criteria: number[];
  // Landing's `Closes` and `Part of` lines.
  closes: string[];
  done: boolean;
}

// What a checkpoint says when the worker gave no `underway`.
export const NOTHING_UNDERWAY = "Nothing noted.";

// The body's part Avoozl owns, with no marker.
export function earlyText(input: EarlyBodyInput) {
  const ready = new Set(input.criteria),
    lines = input.acceptance.map((bullet, index) =>
      input.done
        ? `- ${bullet}`
        : `- ${ready.has(index + 1) ? "Ready" : "Underway"}: ${bullet}`,
    );
  return defuseMentions(
    [
      `Early review of \`${input.name}\`: ${input.title}.`,
      `Checkpoint ${input.number}, commit ${input.commit.slice(0, 12)}. The task is ${input.done ? "done" : "in progress"}.`,
      "",
      "Ready to inspect:",
      input.ready,
      "",
      "Still underway:",
      input.underway || NOTHING_UNDERWAY,
      "",
      "Review against the approved acceptance:",
      ...lines,
      "",
      "Comments by writers reach the task's worker.",
      ...(input.closes.length ? ["", ...input.closes] : []),
    ].join("\n"),
  );
}

// The whole body: Avoozl's text, the marker, and whatever a person wrote
// after it (`current` is GitHub's body, or null for a new pull request).
export function earlyBody(input: EarlyBodyInput, current: string | null) {
  const mine = `${earlyText(input)}\n${POSTED}`,
    text = current ?? "",
    at = text.indexOf(POSTED);
  if (at >= 0) return mine + text.slice(at + POSTED.length);
  return text.trim() ? `${mine}\n\n${text}` : mine;
}

// A checkpoint as the body names it, for `avoozl rebuild`: its number, the
// 12 characters of its commit, what is ready, what is underway, and the
// positions of the acceptance lines marked `Ready`.
export function readEarlyBody(body: string | null | undefined) {
  const text = String(body ?? ""),
    head = /^Checkpoint (\d+), commit ([0-9a-f]{12})\./m.exec(text),
    ready = /^Ready to inspect:\n([\s\S]*?)\n\nStill underway:\n/m.exec(text),
    underway = /^Still underway:\n([\s\S]*?)\n\nReview against/m.exec(text),
    marks = /^Review against the approved acceptance:\n([\s\S]*?)\n\n/m
      .exec(text)?.[1]
      .split("\n");
  if (!head || !ready) return null;
  return {
    number: Number(head[1]),
    short: head[2],
    ready: ready[1],
    underway: underway?.[1] === NOTHING_UNDERWAY ? "" : (underway?.[1] ?? ""),
    criteria: (marks ?? []).flatMap((line, index) =>
      line.startsWith("- Ready: ") ? [index + 1] : [],
    ),
  };
}
