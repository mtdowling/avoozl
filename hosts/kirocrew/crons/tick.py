"""The avoozl-tick script cron (machine-server MS12, design D5).

Kiro Crew lets only the cron that opened a chat control it, so this cron does
the three things only it can: open and bind each chat a completed tick
released, send each released message, and set trust mode again on the chats
it owns. ``plans_maintain tick`` with ``cron: true`` records the session
statuses it read, returns those released intents, and starts the next machine
tick without waiting for repository work. With nothing to do it raises Skip,
so it stays silent.

Every ``plans_*`` tool takes its arguments wrapped as ``{"input": {...}}``.
"""

import json
import importlib.util
from pathlib import Path

try:
    from kiro_crew.cron_script import Skip
except ImportError:  # Outside Kiro Crew (tests): the same flow-control contract.

    class Skip(Exception):
        """Abort this tick silently."""


try:
    from kiro_crew import __version__ as _KIROCREW_VERSION
except ImportError:  # Outside Kiro Crew (tests).
    _KIROCREW_VERSION = None


# Kiro Crew registers an app's MCP servers as ``<app>:<server>``.
AVOOZL = "avoozl:avoozl"


def _json(text):
    """Parse a tool's text result, or return the text when it is not JSON."""
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return text


def plans(ctx, tool, action, args=None):
    return _json(ctx.call_tool(AVOOZL, tool, {"action": action, "input": args or {}}))


# The provider adapter is app-local; no system Python package is required.
_spec = importlib.util.spec_from_file_location(
    "avoozl_kirocrew_executor",
    Path(__file__).resolve().parents[1] / "executors" / "kirocrew.py",
)
_executor = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_executor)


def run(ctx):
    executor = _executor.KiroCrewExecutor(
        ctx, lambda binding: plans(ctx, "plans_session", "bind", binding)
    )
    args = {"cron": True, **executor.observations()}
    # The version this cron runs in: a change starts the report canary.
    if _KIROCREW_VERSION:
        args["kirocrewVersion"] = _KIROCREW_VERSION
    intents = plans(ctx, "plans_maintain", "tick", args)
    if not isinstance(intents, dict) or intents.get("skipped"):
        raise Skip()

    # A gateway restart drops a chat's trust mode, so every live worker chat
    # gets it again before anything new is sent (Requirement 88.1).
    executor.keep_trust(intents.get("observe"))

    opened = 0
    dispatch_failed = []
    for d in intents.get("dispatch") or []:
        if not executor.owns(d):
            continue
        try:
            arguments = executor.arguments(d)
            if arguments is None:
                continue
            executor.start(*arguments)
        except _executor.StartRefused as refusal:
            executor.release(d, refusal)
            continue
        except Exception as error:
            # The open's outcome is unknown, so the start stays claimed and is
            # never opened again. One failure must not starve the other
            # workspaces this cron serves: the rest still go, and the run
            # fails at the end with every error named.
            dispatch_failed.append(
                "%s: %s" % (d.get("task", "unknown"), str(error)[:200])
            )
            continue
        opened += 1

    # One refused message must not end the run: the rest still go, and a run
    # that failed every tick would get the cron auto-paused (five in a row).
    # Kiro Crew refuses a session another cron job opened (not_creator), as
    # after an app reinstall gives the tick a new job.
    # Complete each claimed message once, including a refused send.
    messages = [
        message for message in intents.get("messages") or []
        if executor.owns(message)
    ]
    refused = []
    for original in messages:
        m = executor.message(original)
        if m is None:
            continue
        try:
            if executor.send(m["slot"], m["text"]) == "refused":
                raise RuntimeError("The session message was refused.")
        except Exception as error:  # the gateway refused this one session
            executor.complete_message(m, "refused")
            refused.append("%s: %s" % (m["slot"], str(error)[:200]))
        else:
            executor.complete_message(m, "sent")

    # An uncertain open fails the run, as it did before this cron served
    # every workspace, so the cron history shows it as an error.
    if dispatch_failed:
        raise RuntimeError(
            "%d start(s) failed: %s"
            % (len(dispatch_failed), "; ".join(dispatch_failed))
        )
    pass_error = intents.get("passError")
    unread = intents.get("workspaceErrors") or []
    if not (opened or messages or pass_error or executor.refused or unread):
        raise Skip()
    # The run's summary (cron history) names what did not get through.
    failures = []
    if unread:
        failures.append(
            "%d workspace(s) skipped: %s" % (len(unread), "; ".join(str(u)[:200] for u in unread))
        )
    if executor.refused:
        failures.append(
            "%d start(s) not taken: %s" % (len(executor.refused), "; ".join(executor.refused))
        )
    if pass_error:
        failures.append("the machine tick did not start: %s" % str(pass_error)[:200])
    if refused:
        failures.append(
            "%d message(s) refused: %s" % (len(refused), "; ".join(refused))
        )
    if failures:
        return "; ".join(failures)
