import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import type { Assignment, Attempt, LensReview } from "./state.ts";
export interface HostResult {
  state: "accepted" | "unknown" | "not-started" | "failed";
  id?: string;
  detail?: string;
  wait?: "running" | "human";
  pullUrl?: string;
  publication?: "publish-branch" | "open-pull";
}
/** IF2.2, §D4: why a `stop` asks a run to stop, and the tasks it waits on. */
export interface StopReason {
  reason: "command" | "prerequisite" | "removed" | "revised";
  waiting?: string[];
}
export interface Worker {
  call(
    operation:
      | "dispatch"
      | "lookup"
      | "repair"
      | "stop"
      | "publish-branch"
      | "open-pull"
      | "review",
    assignment: Assignment,
    run?: string,
    feedback?: Attempt["repair"],
    review?: LensReview,
    stop?: StopReason,
  ): HostResult;
}

// The host supplies a trusted executable outside the candidate checkout.
export function externalWorker(executable: string): Worker {
  if (!isAbsolute(executable))
    throw Error("Supply an absolute path to the external runner executable.");
  return {
    call(operation, assignment, run, feedback, review, stop) {
      const reply = spawnSync(executable, [], {
        input: JSON.stringify({
          version: 1,
          operation,
          assignment,
          run,
          feedback,
          review,
          ...stop,
        }),
        encoding: "utf8",
        timeout: 60000,
        stdio: ["pipe", "pipe", "inherit"],
        maxBuffer: 1024 * 1024,
      });
      // The pass records errors in Git. Keep executable paths and stderr with the host.
      if (reply.error || reply.status !== 0)
        throw Error(
          "External runner did not acknowledge the request. Check the runner logs.",
        );
      let result;
      try {
        result = JSON.parse(reply.stdout);
      } catch {
        throw Error("External runner returned invalid JSON.");
      }
      if (
        !result ||
        !["accepted", "unknown", "not-started", "failed"].includes(
          result.state,
        ) ||
        (result.state === "accepted" &&
          (typeof result.id !== "string" || !result.id.trim()))
      ) {
        throw Error("Invalid external runner acknowledgement.");
      }
      return {
        state: result.state,
        id: typeof result.id === "string" ? result.id : undefined,
        detail: typeof result.detail === "string" ? result.detail : undefined,
        wait: result.wait === "human" ? "human" : "running",
        publication: ["publish-branch", "open-pull"].includes(
          result.publication,
        )
          ? result.publication
          : undefined,
        pullUrl:
          typeof result.pullUrl === "string" ? result.pullUrl : undefined,
      };
    },
  };
}
