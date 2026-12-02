// Operations of one feature: name, class, MCP policy and handler.
import { loopFile, machineLoop } from "../tick/loop.ts";
import { canaryNeedsYou } from "../tick/canary.ts";

// Rows read from tables an older read-only database may lack: none there.
function readable<T>(store: { readOnly: boolean }, rows: () => T[]) {
  try {
    return rows();
  } catch (error) {
    if (!store.readOnly) throw error;
    return [];
  }
}
import { applyActivity } from "../../activity.ts";
import { captureTask } from "../../capture.ts";
import { dispatchMcp } from "../../mcp.ts";
import { digest, queryTasks, statusComplete } from "../../model.ts";
import { requireDistinctTask, resolveTaskId } from "../../task-identity.ts";
import { COMPLETIONS } from "../../work-model.ts";
import { isPlanInventory, taskSignals } from "../../workbench-model.ts";
import {
  callerName,
  DEFAULT_RETENTION_DAYS,
  listActivity,
  withGithubRepositories,
} from "../store/activity-log.ts";
import {
  matchingAgentInstructions,
  toggleAgentInstruction,
} from "../agents/agent-instructions.ts";
import { describeWorkspace } from "../api/client.ts";
import { settleConflicts } from "../delivery/conflict-actions.ts";
import {
  busyTaskIds,
  readyCandidates,
  startNow,
} from "../delivery/delivery.ts";
import { diskNeedsYou } from "../workspace/disk-space.ts";
import { updateNeedsYou } from "../plugins/plugin-updates.ts";
import { resolveDecision } from "../api/direct-links.ts";
import { machineLinks } from "../tick/crews.ts";
import { withWorkLock } from "../git/git.ts";
import { paceNeedsYou } from "../github/github-pacer.ts";
import { flowPaceNeedsYou } from "../flow/pace.ts";
import { rateNeedsYou } from "../github/github-rate.ts";
import { credentialsNeedsYou } from "../github/github-credentials.ts";
import { notificationsNeedsYou } from "../tick/notifications.ts";
import { listHarnessDefinitions } from "../executors/harness-definitions.ts";
import { highlightLanguages } from "../settings/highlight-languages.ts";
import { landingNeedsYou } from "../epics/integration-head.ts";
import { pluginCheckNeedsYou } from "../plugins/plugin-checks.ts";
import { pluginApprovalNeedsYou } from "../plugins/plugins.ts";
import { lineNeedsYou } from "../flow/flow-line.ts";
import { contextNeedsYou } from "../workers/epic-context.ts";
import {
  phaseNeedsYou,
  requiredCheckNeedsYou,
} from "../plugins/check-stages.ts";
import { syncNeedsYou } from "../epics/integration-sync.ts";
import { graphMermaid, graphText, storeGraph } from "../specs/graph.ts";
import { integrationNeedsYou } from "../specs/integration-base.ts";
import { claimsNeedsYou, closedPullNeedsYou } from "../workers/claims.ts";
import { lanesNeedsYou } from "../sessions/lane-sessions.ts";
import {
  completeManual,
  reopenManual,
  validateManualCompletion,
} from "../tasks/manual-tasks.ts";
import {
  runBeforeManualDone,
  validateManualTasks,
} from "../tasks/manual-task-command.ts";
import { needsKirocrewItems } from "../tick/needs-kirocrew.ts";
import { droppedBriefNeedsYou } from "../delivery/dropped-briefs.ts";
import { scopeNeedsYou } from "../delivery/feedback-answers.ts";
import {
  idleNeedsYou,
  unreadNeedsYou,
  untakenNeedsYou,
  unreportedNeedsYou,
  unconfirmedNeedsYou,
} from "../tick/stalled-work.ts";
import { needsHarnessItems } from "../tick/needs-harness.ts";
import { engineNeedsYou } from "../tick/engine.ts";
import { addItemContext } from "../api/needs-you-context.ts";
import {
  claimedOrNone,
  kiroCrewSessions,
  refuseCycle,
  refuseGateBypass,
  refuseSpecText,
  reviewRoles,
  validationAt,
} from "../api/operation-support.ts";
import {
  activityView,
  chatContext,
  conflictsView,
  graphView,
  helpMessage,
  liveTaskRows,
  taskDetailView,
  withGraphState,
} from "../api/page-views.ts";
import { conversationSettings } from "../settings/repository-settings.ts";
import { fail } from "../store/store.ts";
import { WORKSPACE_LOCK, readDeliveryPolicy } from "../tick/tick.ts";
import { loadLayeredConfig } from "../settings/layered-config.ts";
import { workspaceRepositories } from "../workspace/workspace-repositories.ts";
import { randomUUID } from "node:crypto";
import {
  notOnMcp,
  routed,
  audited,
  destructive,
} from "../api/operation-policy.ts";
import type { OperationCall, Operations, Plan } from "../api/operations.ts";
import type { Store } from "../store/store.ts";
import type { Task } from "../../types.ts";
import type { SpecFolder } from "../specs/spec-plans.ts";
import type { McpMessage } from "../../mcp.ts";

// Manual tasks (§4.16).
async function taskManualCompleteHandler(
  this: Operations,
  { name, input, context }: OperationCall,
) {
  const store = this.store;

  const taskId = resolveTaskId(this.read(), String(input.taskId ?? "")),
    by = callerName(context, this.operator || "person");
  if (name !== "task.manual.complete")
    return reopenManual(store, { taskId }, { by });
  const workspaceRoot = this.workspaceRoot,
    { choice } = validateManualCompletion(store, { ...input, taskId }),
    manualTasks =
      choice === "done" && workspaceRoot
        ? loadLayeredConfig({ workspaceRoot }).config.manualTasks
        : undefined;
  // Without a command, Done is recorded at once, as it was before, even
  // while a tick holds the workspace lock.
  if (!workspaceRoot || !validateManualTasks(manualTasks).beforeDone)
    return completeManual(store, { ...input, taskId }, { by });
  try {
    return await withWorkLock(store, WORKSPACE_LOCK, async () => {
      await runBeforeManualDone(manualTasks, { workspaceRoot, taskId });
      return completeManual(store, { ...input, taskId }, { by });
    });
  } catch (error) {
    if ((error as { contention?: boolean }).contention)
      fail(
        "A tick is running, and manualTasks.beforeDone waits for it. Mark it done again in a moment.",
        409,
      );
    throw error;
  }
}

function taskArchiveHandler(
  this: Operations,
  { name, input, expectedRevision }: OperationCall,
) {
  const store = this.store;
  return store.mutate(
    (name === "task.archive" ? "Archive " : "Restore ") + input.id,
    (data) => {
      const task = data.tasks.find((item) => item.id === input.id);
      if (!task) fail("Task not found.", 404);
      if (name === "task.archive") {
        // Why it was archived, such as "plan removed" (Requirement 59.4:
        // a plan is done when each task is done or archived with a reason).
        if (input.reason !== undefined) {
          if (
            typeof input.reason !== "string" ||
            !input.reason.trim() ||
            input.reason.length > 200 ||
            /[\r\n]/.test(input.reason)
          )
            fail("reason is one line of 1–200 characters.");
          task.archivedReason = input.reason.trim();
        }
        const at = new Date().toISOString();
        task.archivedAt = task.archivedAt || at;
        task.updatedAt = at;
        return task;
      }
      delete task.archivedReason;
      task.archivedAt = null;
      task.updatedAt = new Date().toISOString();
      return task;
    },
    expectedRevision,
  );
}

// Whether any task is ready; an older read-only database that lacks the
// session tables has none to start.
// The request fields task.update reads; each is checked before use.
interface TaskUpdateInput {
  id: string;
  create?: boolean;
  title?: string;
  distinctReason?: string;
  requires?: (string | { task: string; condition: string })[];
  sequence?: string[];
  integration?: {
    commit: string;
    at: string;
    branch: string;
    repo: string;
    evidence: string[];
  };
  needsReview?: boolean;
  [key: string]: unknown;
}

function hasReady(store: Store) {
  try {
    return readyCandidates(store).length > 0;
  } catch (error) {
    if (!store.readOnly) throw error;
    return false;
  }
}

export const entries = [
  {
    name: "client.describe",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      const store = this.store;
      return describeWorkspace(store);
    },
  },

  {
    name: "highlight.languages",
    class: "observe",
    github: "check-in",
    policy: notOnMcp("App page rendering only."),
    handler(this: Operations, {}: OperationCall) {
      return highlightLanguages(this.workspaceRoot);
    },
  },

  {
    name: "activity.recent",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;
      return activityView(store, this.read(), input);
    },
  },
  // The activity log (§4.19).
  {
    name: "activity.list",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      let all: Task[] = [];
      try {
        all = this.read().tasks;
      } catch {}
      const page = withGithubRepositories(
          store,
          listActivity(store, input),
          all,
        ),
        tasks = new Set(all.map((task) => task.id));
      return {
        ...page,
        items: page.items.map((row) =>
          row.targetId && tasks.has(row.targetId)
            ? { ...row, task: true }
            : row,
        ),
        retentionDays: this.workspaceRoot
          ? this.settingsFile().readActivitySettings().retentionDays
          : DEFAULT_RETENTION_DAYS,
      };
    },
  },

  {
    name: "activity.settings.get",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      return this.settingsFile().readActivitySettings();
    },
  },

  {
    name: "activity.settings.update",
    class: "protect",
    github: "check-in",
    policy: audited,
    handler(this: Operations, { input, context }: OperationCall) {
      const written = this.settingsFile().updateActivitySettings(input);
      this.configuration?.reload();
      return written;
    },
  },

  {
    name: "task.start",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;
      return startNow(store, input, {
        policy: readDeliveryPolicy(this.workspaceRoot),
      });
    },
  },

  {
    name: "chat.context",
    class: "observe",
    github: "check-in",
    policy: notOnMcp("App page rendering only."),
    handler(this: Operations, { input }: OperationCall) {
      // Ask for help (§8.9): the page's own words and settings.
      if (input.purpose === "help") return { message: helpMessage(input) };
      return chatContext(this.store, this.read(), input);
    },
  },

  {
    name: "graph.view",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      // Draft spec folders, display only; none when specs cannot be read.
      let folders: { name: string; spec: SpecFolder | null }[] = [];
      try {
        folders = this.specHomes().homes.map(({ spec }) => ({
          name: spec.name,
          spec,
        }));
      } catch {
        // No spec roots in this mode.
      }
      // The one graph builder's text and Mermaid, which the
      // CLI and plans_graph print. An older read-only database that lacks
      // session tables gets the view alone.
      let printed: { text?: string; mermaid?: string } = {};
      try {
        const graph = storeGraph(store, {
          scope: typeof input.spec === "string" ? input.spec : null,
          linked: this.linkedSpecs(),
          ready: new Set(readyCandidates(store).map((task) => task.id)),
          busy: busyTaskIds(store),
          complete: (status) => statusComplete(store.read(), status),
        });
        printed = {
          text: graphText(graph),
          mermaid: graphMermaid(graph, { state: true }),
        };
      } catch (error) {
        if (!store.readOnly) throw error;
      }
      return { ...graphView(store, this.read(), input, folders), ...printed };
    },
  },

  {
    name: "conflicts.view",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      const data = this.read(),
        view = conflictsView(store, data);
      // A workspace a conductor drove waits for a person (WP1.3).
      if (readDeliveryPolicy(this.workspaceRoot).delivery?.crewModeHeld)
        view.items.push({
          kind: "needs-human",
          reason: "crew-mode",
          id: "crew-mode",
          taskId: null,
          title: "The tick does not start this workspace yet",
          detail:
            'This workspace\'s .avoozl.json still says "runner": "crew-mode", from before the tick started every task. Avoozl starts nothing here until you let the tick run it.',
          hash: this.settingsFile().readFile().hash,
        });
      // Ready tasks wait while this machine has no loop.
      if (!machineLoop(loopFile(this.configDirectory)) && hasReady(store))
        view.items.push({
          kind: "needs-human",
          reason: "autopilot-off",
          id: "autopilot-off",
          taskId: null,
          title: "Autopilot is off on this machine, so ready tasks wait.",
          detail:
            "Turn it on in Settings › Autopilot, or run avoozl next --claim.",
        });
      view.items.push(...landingNeedsYou(store), ...lineNeedsYou(store, data));
      view.items.push(...pluginApprovalNeedsYou(this.pluginOptions));
      view.items.push(...pluginCheckNeedsYou(store), ...contextNeedsYou(store));
      view.items.push(...phaseNeedsYou(store));
      view.items.push(...requiredCheckNeedsYou(store));
      view.items.push(...syncNeedsYou(store), ...integrationNeedsYou(store));
      view.items.push(...claimsNeedsYou(store), ...closedPullNeedsYou(store));
      view.items.push(...lanesNeedsYou(store));
      view.items.push(
        ...unreadNeedsYou(store),
        ...idleNeedsYou(store),
        ...untakenNeedsYou(store),
        // An older read-only database may lack these rows' tables.
        ...readable(store, () => [
          ...unreportedNeedsYou(store),
          ...canaryNeedsYou(store),
        ]),
        ...unconfirmedNeedsYou(store),
        ...droppedBriefNeedsYou(store),
        ...scopeNeedsYou(store),
      );
      view.items.push(...diskNeedsYou(store));
      view.items.push(...updateNeedsYou(store, this.pluginOptions));
      view.items.push(...rateNeedsYou(store));
      view.items.push(...credentialsNeedsYou(store));
      view.items.push(...paceNeedsYou(store), ...notificationsNeedsYou(store));
      view.items.push(...flowPaceNeedsYou(store));
      // A role waiting on Kiro Crew on a machine with none, with this
      // machine's approved harnesses for Run on (NK8.2).
      view.items.push(
        ...needsKirocrewItems(
          store,
          listHarnessDefinitions(this.configDirectory)
            .filter((d) => d.approved)
            .map((d) => d.name),
        ),
      );
      view.items.push(...needsHarnessItems(store), ...engineNeedsYou(store));
      view.items = liveTaskRows(data, view.items);
      addItemContext(store, data, view.items);
      // A notice's link (direct-links D3): which item it names, marked so the
      // page opens it even when filters would hide it. Reads only.
      if (input?.decision !== undefined) {
        const { item, ...target } = resolveDecision(
          store.list("app_notifications"),
          view.items,
          String(input.decision),
        );
        if (item) item.linked = true;
        view.target = target;
      }
      return view;
    },
  },
  {
    name: "task.manual.complete",
    class: "protect",
    github: "check-in",
    policy: audited,
    handler: taskManualCompleteHandler,
  },
  {
    name: "task.manual.reopen",
    class: "protect",
    github: "check-in",
    policy: audited,
    handler: taskManualCompleteHandler,
  },
  {
    name: "task.detail",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      const data = this.read(),
        detail = this.detail(String(input.id)),
        plan = detail.planId ? store.get<Plan>("plans", detail.planId) : null;
      return taskDetailView(store, data, detail, {
        plan: plan && !plan.deletedAt ? plan : null,
        approved: Boolean(plan && this.planApproved(plan)),
        destinations: {
          standalone: this.kirocrewAbsent,
          links: machineLinks(),
        },
      });
    },
  },
  {
    name: "task.change.preview",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      return this.previewTaskChange(input);
    },
  },

  {
    name: "conflicts.settle",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return settleConflicts(store, input, expectedRevision);
    },
  },

  {
    name: "state",
    class: "observe",
    github: "check-in",
    policy: notOnMcp(
      "Whole-database read; plans_view and plans_task read what a session needs.",
    ),
    handler(this: Operations, {}: OperationCall) {
      return this.read();
    },
  },
  // The one conversation setting still in effect: auto-archive on acceptance.
  {
    name: "conversations.settings.get",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      const store = this.store;
      return conversationSettings(store);
    },
  },

  {
    name: "conversations.settings.update",
    class: "protect",
    github: "check-in",
    policy: audited,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;
      return this.configuration
        ? this.configuration.updateConversationSettings(input).settings
        : store.transaction(() => {
            if (typeof input.autoArchiveCompleted !== "boolean")
              fail("Choose whether completed conversations auto-archive.");
            const settings = {
              autoArchiveCompleted: input.autoArchiveCompleted,
            };
            store.setMeta("conversationSettings", settings);
            return settings;
          });
    },
  },

  {
    name: "query",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      // Each row says the state the page shows for it, beside its status.
      const data = this.read();
      return queryTasks(data, {
        scope: "all",
        ...input,
        claimed: claimedOrNone(store),
      }).map(withGraphState(store, data));
    },
  },

  {
    name: "task.get",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;
      return withGraphState(store, this.read())(this.detail(String(input.id)));
    },
  },

  {
    name: "report.save",
    class: "draft",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        "Save report " + String(input.title || ""),
        (data) => {
          if (
            input.id !== undefined &&
            (typeof input.id !== "string" ||
              !/^report-[a-z0-9-]{4,80}$/.test(input.id))
          )
            fail("Invalid report id.");
          if (
            typeof input.title !== "string" ||
            !input.title.trim() ||
            input.title.length > 160
          )
            fail("Report title must contain 1–160 characters.");
          if (
            input.view !== undefined &&
            (typeof input.view !== "string" ||
              !["overview", "tasks", "epics", "graph", "documents"].includes(
                input.view,
              ))
          )
            fail("Unknown report view.");
          if (
            input.filters !== undefined &&
            (!input.filters ||
              typeof input.filters !== "object" ||
              Array.isArray(input.filters))
          )
            fail("Report filters must be an object.");
          // Request input, an object or absent as checked above.
          const given = (input.filters || {}) as Record<string, unknown>,
            filters: Record<string, unknown> = {};
          for (const key of [
            "query",
            "scopes",
            "work",
            "statuses",
            "epics",
            "tracks",
            "tags",
            "activity",
            "historical",
          ]) {
            if (!Object.hasOwn(given, key)) continue;
            const value = given[key];
            if (
              key === "historical"
                ? typeof value !== "boolean"
                : key === "query"
                  ? typeof value !== "string" || value.length > 2000
                  : !Array.isArray(value) ||
                    value.length > 500 ||
                    value.some(
                      (item) => typeof item !== "string" || item.length > 2000,
                    )
            )
              fail("Invalid report filter " + key + ".");
            filters[key] = structuredClone(value);
          }
          const saved = (data.savedSearches ??= []);
          const now = new Date().toISOString(),
            existing = input.id
              ? saved.find((item) => item.id === input.id)
              : null,
            record = {
              id: existing?.id || "report-" + randomUUID().slice(0, 12),
              title: input.title.trim(),
              view: input.view || existing?.view || "tasks",
              filters,
              createdAt: existing?.createdAt || now,
              updatedAt: now,
            };
          if (input.id && !existing) fail("Saved report not found.", 404);
          if (existing) saved[saved.indexOf(existing)] = record;
          else saved.push(record);
          return record;
        },
        expectedRevision,
      );
    },
  },

  {
    name: "report.delete",
    class: "draft",
    github: "check-in",
    policy: destructive,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        "Delete report " + input.id,
        (data) => {
          if (typeof input.id !== "string") fail("Invalid report id.");
          const existing = data.savedSearches?.find(
            (item) => item.id === input.id,
          );
          if (!existing) fail("Saved report not found.", 404);
          data.savedSearches = (data.savedSearches ?? []).filter(
            (item) => item.id !== input.id,
          );
          return existing;
        },
        expectedRevision,
      );
    },
  },

  {
    name: "agent.instructions.source",
    class: "observe",
    github: "check-in",
    policy: notOnMcp("App page rendering only."),
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      // The source a sync recorded in the snapshot JSON.
      const source = store.read().agentInstructionSource as
          | { path?: string; hash?: string }
          | undefined,
        snapshot = store.getMeta<{
          path?: string;
          hash?: string;
          sources?: { repositoryId?: string }[];
        }>("agentInstructionSourceSnapshot");
      if (!source)
        fail("No .avoozl.json instructions have been synchronized.", 404);
      if (
        !snapshot ||
        snapshot.path !== source.path ||
        snapshot.hash !== source.hash
      )
        fail(
          "The synchronized .avoozl.json snapshot is unavailable. Sync it again.",
          409,
        );
      if (input.repositoryId !== undefined) {
        const selected = snapshot.sources?.find(
          (entry) => entry.repositoryId === input.repositoryId,
        );
        if (!selected)
          fail(
            "No .avoozl.json instructions were synchronized for that repository.",
            404,
          );
        return selected;
      }
      return snapshot;
    },
  },

  {
    name: "agent.instructions.toggle",
    class: "protect",
    github: "check-in",
    policy: audited,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        (input.enabled ? "Enable " : "Disable ") +
          "agent instruction " +
          input.id,
        (data) =>
          toggleAgentInstruction(
            data,
            String(input.id),
            Boolean(input.enabled),
          ),
        expectedRevision,
      );
    },
  },
  {
    name: "task.archive",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler: taskArchiveHandler,
  },
  {
    name: "task.unarchive",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler: taskArchiveHandler,
  },

  {
    name: "trash",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      const store = this.store;
      return {
        plans: store
          .list("plans")
          .filter((p) => p.deletedAt)
          .slice(-100)
          .map((p) => ({ id: p.id, title: p.title })),
      };
    },
  },

  {
    name: "task.sessions",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      const task = this.read().tasks.find((t) => t.id === input.id);
      if (!task) fail("Task not found.", 404);
      return kiroCrewSessions(store, task.id).map((session) => ({
        id: session.slot,
        taskId: task.id,
        title: `${session.role} attempt ${session.attempt}`,
        state: session.status,
        provider: "kiro-crew",
        url: session.url,
      }));
    },
  },

  {
    name: "document.get",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const doc = this.read().documents[String(input.id)];
      if (!doc) fail("Document not found.", 404);
      return doc;
    },
  },

  {
    name: "task.capture",
    class: "draft",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        "Capture prompt",
        (data) => captureTask(data, input),
        expectedRevision,
      );
    },
  },

  {
    name: "intent.submit",
    class: "execute",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      return this.submitIntent(input, expectedRevision);
    },
  },

  {
    name: "intent.get",
    class: "draft",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      const receipt = store.get("receipts", "intent:" + input.submissionId);
      if (!receipt) fail("Submission not found.", 404);
      return this.intentResult(receipt);
    },
  },

  {
    name: "task.update",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler(this: Operations, call: OperationCall) {
      const store = this.store,
        { expectedRevision } = call,
        // Request input, checked field by field below.
        input = call.input as TaskUpdateInput;

      const reviewers = reviewRoles(readDeliveryPolicy(this.workspaceRoot));
      return store.mutate(
        "Update " + input.id,
        (data) => {
          let found = data.tasks.find((t) => t.id === input.id);
          if (!found) {
            if (!input.create || !/^[a-z][a-z0-9-]{2,80}$/.test(input.id || ""))
              fail("Task not found.", 404);
            requireDistinctTask(data, { ...input, id: input.id });
            found = {
              id: input.id,
              title: "",
              scope: "catalog",
              kind: "task",
              status: "planned",
              track: "catalog",
              tags: [],
            };
            data.tasks.push(found);
          }
          const task = found;
          refuseGateBypass(data, task, input, reviewers);
          refuseSpecText(store, task, input);
          if (
            input.title &&
            (input.title !== task.title || input.distinctReason)
          ) {
            const candidates = requireDistinctTask(data, {
              ...input,
              id: task.id,
            });
            const reason = input.distinctReason?.trim();
            if (reason)
              task.distinctFrom = {
                ...task.distinctFrom,
                ...Object.fromEntries(candidates.map((t) => [t.id, reason])),
              };
          }
          for (const key of [
            "title",
            "summary",
            "status",
            "phase",
            "track",
            "tags",
            "notes",
            "nextAction",
            "acceptance",
            "owner",
            "overview",
            "rank",
            "needsReview",
            "evidence",
            "resources",
            "kind",
            "route",
            "completion",
            "repository",
            "parent",
          ])
            if (Object.hasOwn(input, key)) task[key] = input[key];
          // A task's epic is its plan's (Requirement 59.2): only a stale
          // value from before that rule may be cleared, with epic: null.
          if (Object.hasOwn(input, "epic")) {
            if (input.epic !== null)
              fail(
                "A task names no epic: its plan does. Send epic: null to clear an old value.",
              );
            delete task.epic;
          }
          if (input.kind === "epic")
            fail('kind "epic" is not a task kind: write "package".');
          if (task.phase === null) delete task.phase;
          else if (
            task.phase !== undefined &&
            (!task.phase ||
              typeof task.phase !== "object" ||
              typeof task.phase.id !== "string" ||
              !/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(task.phase.id) ||
              typeof task.phase.title !== "string" ||
              !task.phase.title.trim() ||
              task.phase.title.length > 240 ||
              Object.keys(task.phase).some(
                (key) => !["id", "title"].includes(key),
              ))
          )
            fail("phase is {id, title}, or null for No phase.");
          // Authority changes only through projection or taking a task back.
          if (Object.hasOwn(input, "authority"))
            fail("Authority changes only through projection.", 409);
          // A title is checked when it is set. A row imported before the
          // limit keeps its long title through edits of other fields.
          if (
            (Object.hasOwn(input, "title") || input.create) &&
            (typeof task.title !== "string" ||
              !task.title.trim() ||
              task.title.length > 240)
          )
            fail("Title must contain 1–240 characters.");
          for (const key of [
            "summary",
            "notes",
            "nextAction",
            "owner",
            "repository",
            "parent",
          ])
            if (task[key] !== undefined && typeof task[key] !== "string")
              fail(key + " must be text.");
          for (const key of ["tags", "acceptance", "evidence", "resources"])
            if (
              task[key] !== undefined &&
              (!Array.isArray(task[key]) ||
                task[key].some((v) => typeof v !== "string"))
            )
              fail(key + " must be a list of strings.");
          if (!(data.tracks ?? []).some((t) => t.id === task.track))
            fail("Unknown track.");
          if (input.requires !== undefined) {
            // Each entry is a task ID, or {task, condition} naming the
            // completion level the dependency must reach (design §4.3).
            if (
              !Array.isArray(input.requires) ||
              input.requires.some(
                (x) =>
                  typeof x !== "string" &&
                  (typeof x?.task !== "string" ||
                    !COMPLETIONS.includes(x.condition)),
              )
            )
              fail(
                "Requires must contain task IDs or {task, condition} with a known completion.",
              );
            data.edges = data.edges.filter(
              (e) => e.to !== task.id || e.kind !== "requires",
            );
            const conditions = new Map();
            for (const entry of input.requires) {
              const from = resolveTaskId(
                data,
                typeof entry === "string" ? entry : entry.task,
              );
              if (!conditions.has(from) || typeof entry !== "string")
                conditions.set(
                  from,
                  typeof entry === "string" ? undefined : entry.condition,
                );
            }
            for (const [from, condition] of conditions)
              data.edges.push({
                id: `${from}:requires:${task.id}`,
                from,
                to: task.id,
                kind: "requires",
                ...(condition ? { condition } : {}),
                reason: "Authored task dependency.",
              });
          }
          if (input.sequence !== undefined) {
            // Order-only prerequisites: task IDs this task runs after.
            if (
              !Array.isArray(input.sequence) ||
              input.sequence.some((x) => typeof x !== "string")
            )
              fail("Sequence must contain task IDs.");
            data.edges = data.edges.filter(
              (e) => e.to !== task.id || e.kind !== "sequence",
            );
            for (const from of new Set(
              input.sequence.map((x) => resolveTaskId(data, x)),
            ))
              data.edges.push({
                id: `${from}:sequence:${task.id}`,
                from,
                to: task.id,
                kind: "sequence",
                reason: "Authored task order.",
              });
          }
          if (input.requires !== undefined || input.sequence !== undefined)
            refuseCycle(data, task.id);
          if (Object.hasOwn(input, "integration")) {
            const receipt = input.integration;
            if (
              !receipt ||
              typeof receipt !== "object" ||
              Array.isArray(receipt) ||
              typeof receipt.commit !== "string" ||
              typeof receipt.at !== "string" ||
              !/^[a-f0-9]{7,64}$/i.test(receipt.commit || "") ||
              !Number.isFinite(Date.parse(receipt.at)) ||
              Date.parse(receipt.at) > Date.now() + 60000 ||
              typeof receipt.branch !== "string" ||
              !receipt.branch.trim() ||
              receipt.branch.length > 240 ||
              typeof receipt.repo !== "string" ||
              !receipt.repo.trim() ||
              receipt.repo.length > 1000 ||
              !Array.isArray(receipt.evidence) ||
              !receipt.evidence.length ||
              receipt.evidence.some(
                (e) => typeof e !== "string" || !e.trim() || e.length > 2000,
              )
            )
              fail(
                "Integration requires a commit, landing time, branch, repository and evidence.",
              );
            task.integration = {
              commit: receipt.commit,
              at: new Date(receipt.at).toISOString(),
              branch: receipt.branch,
              repo: receipt.repo,
              evidence: [...new Set(receipt.evidence)],
              recordedAt: new Date().toISOString(),
            };
            task.evidence = [
              ...new Set([...(task.evidence || []), ...receipt.evidence]),
            ];
          }
          task.statusAuthority = "database";
          task.updatedAt = new Date().toISOString();
          task.needsReview = input.needsReview ?? false;
          return task;
        },
        expectedRevision,
      );
    },
  },

  {
    name: "activity",
    class: "execute",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        "Report activity",
        (data) => applyActivity(data, input),
        expectedRevision,
      );
    },
  },

  {
    name: "document.update",
    class: "draft",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;
      return store.mutate(
        "Edit " + input.id,
        (data) => {
          const doc = data.documents[String(input.id)];
          if (!doc) fail("Document not found.", 404);
          if (doc.hash !== input.expectedHash) fail("Document changed.", 409);
          if (typeof input.text !== "string" || input.text.length > 1000000)
            fail("Document text is required.");
          const oldHash = doc.hash;
          doc.text = input.text;
          doc.hash = digest(input.text);
          doc.modifiedAt = new Date().toISOString();
          store.db
            .prepare(
              "INSERT INTO outbox(id,path,text,expected_hash) VALUES (?,?,?,?)",
            )
            .run(randomUUID(), doc.path, doc.text, oldHash);
          return doc;
        },
        expectedRevision,
      );
    },
  },

  {
    name: "task.accept",
    class: "protect",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input, expectedRevision }: OperationCall) {
      const store = this.store;

      // Acceptance evidence that already exists should not have to be retyped:
      // a validated run recorded what ran, against which commit, and with
      // what exit code. A caller with something further to say still can.
      const autoArchive = conversationSettings(store).autoArchiveCompleted,
        task = store.mutate(
          "Accept " + input.id,
          (data) => {
            const task = data.tasks.find((t) => t.id === input.id);
            if (!task) fail("Task not found.", 404);
            if (!task.integration && !input.componentOnly)
              fail("Record integration before whole-head acceptance.");
            const given =
                typeof input.evidence === "string" ? input.evidence.trim() : "",
              recorded = given ? null : validationAt(store, data, task);
            task.acceptanceEvidence = {
              at: new Date().toISOString(),
              evidence: given || recorded?.summary || "",
              ...(recorded?.evidenceIds.length
                ? { derivedFrom: recorded.evidenceIds }
                : {}),
              ...(this.operator ? { acceptedBy: this.operator } : {}),
              componentOnly: Boolean(input.componentOnly),
            };
            task.status = input.componentOnly ? "implemented" : "accepted";
            if (!input.componentOnly && autoArchive)
              task.archivedAt = task.archivedAt || task.acceptanceEvidence.at;
            return task;
          },
          expectedRevision,
        );
      return task;
    },
  },

  {
    name: "handoff",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const task = this.detail(String(input.id));
      return {
        task,
        design: task.documents,
        prerequisites: task.relationships
          .filter((e) => e.to === task.id)
          .map((e) => this.read().tasks.find((t) => t.id === e.from)),
        evidence: task.evidenceRecords,
        nextAction: task.nextAction,
        agentInstructions: matchingAgentInstructions(
          this.read(),
          "task.implement",
          task,
        ),
        policy:
          "Task evidence, integration and acceptance are separate. Preserve existing worktrees and do not open GitHub issues. Work discovered while implementing has three dispositions: in scope for this task, do it and record the evidence here, which is the normal case; related to this plan but out of scope, record one cited proposed fact with plan.propose for extraction review; needing a different design, write a new plan draft and tell the user. Filing anything is the exception; do not capture discoveries as new request tasks.",
      };
    },
  },

  {
    name: "queue",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      const data = this.read(),
        ready = queryTasks(data, {
          scope: "all",
          ...input,
          repositories: workspaceRepositories(store).map((entry) => entry.id),
          claimed: claimedOrNone(store),
          q: [input.q, "ready:true"].filter(Boolean).join(" "),
        });
      const ranked = ready
        .map((t) => ({
          ...t,
          unblocks: data.edges.filter(
            (e) =>
              ["requires", "sequence"].includes(e.kind) &&
              e.from === t.id &&
              !statusComplete(
                data,
                data.tasks.find((x) => x.id === e.to)?.status,
              ),
          ).length,
        }))
        .sort((a, b) => b.unblocks - a.unblocks);
      const visible = data.tasks.filter((t) => !isPlanInventory(data, t)),
        blocked = visible
          .map((t) => ({ task: t, signals: taskSignals(data, t) }))
          .filter(
            ({ task, signals }) =>
              !signals.complete &&
              (task.status === "blocked" || signals.blockers.length),
          ),
        taskMap = new Map(data.tasks.map((t) => [t.id, t]));
      return {
        summary: {
          ready: ranked.length,
          blocked: blocked.length,
        },
        blocked: blocked.slice(0, 40).map(({ task, signals }) => ({
          id: task.id,
          title: task.title,
          nextAction: task.nextAction,
          summary: task.summary,
          blockers: signals.blockers.map((id) => ({
            id,
            title: taskMap.get(id)?.title || id,
            status: taskMap.get(id)?.status,
          })),
        })),
        ready: ranked.slice(
          0,
          Math.max(1, Math.min(100, Number(input.limit) || 40)),
        ),
        readyTotal: ranked.length,
        integrations: store
          .list("integration")
          .filter((i) => i.state === "ready"),
      };
    },
  },

  {
    name: "legacy.mcp",
    class: "protect",
    github: "check-in",
    policy: notOnMcp(
      "The MCP server's own protocol methods (initialize, ping, view resources) in src/mcp.mjs.",
    ),
    handler(this: Operations, { input }: OperationCall) {
      // Request input: dispatchMcp checks the message before reading it.
      return dispatchMcp(input.message as McpMessage, {
        versionHeader:
          typeof input.versionHeader === "string"
            ? input.versionHeader
            : undefined,
      });
    },
  },
];
