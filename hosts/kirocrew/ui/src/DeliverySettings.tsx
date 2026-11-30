// Settings > Autopilot (R54.8): whether Avoozl delivers ready tasks on its
// own, and who merges pull requests (the workspace's landing.pr, R119; a
// repository's Landing tab may override it). Autopilot runs here only with
// both switches: the workspace's `delivery` block in .avoozl.json and this
// machine's `loop`. Picking Autopilot writes both; Off removes the
// loop. Every setting shows whether Autopilot is on or off. The worker's
// agent and model are in Settings › Models (R98.7). Saves go through
// delivery.settings.update; only a person turns Autopilot on or off, after
// one confirm.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppApi } from './host.ts'
import { Box } from './ui/Box'
import { Card } from './ui/Card'
import { CheckRow, Field } from './ui/Field'
import { Input } from './ui/Input'
import { SaveFooter } from './SaveFooter.tsx'
import { Section } from './SettingsView.tsx'
import { AskForHelp, type ConfirmCopy, useConfirm } from './ui/controls.tsx'
import { useRead } from './useRead.ts'
import { COMMAND_PATH, errorMessage } from './workspace-api.ts'
import type { DeliverySettings as Settings } from './delivery-api.ts'
import { ErrorText } from './ui/ErrorText'
import { Hint } from './ui/Hint'
import { Stack } from './ui/Stack'
import { RadioFold } from './ui/RadioFold.tsx'
import { PR_MODES, PR_MODE_TEXT } from './settings-api.ts'

type PrMode = (typeof PR_MODES)[number]
type Mode = 'off' | 'autopilot'
type Loop = NonNullable<Settings['loop']>

// The loop kinds `loop.run` takes (tick/loop.mjs LOOP_KINDS).
const RUN_KINDS = [
  { key: 'specs', label: 'Specs', help: "Every spec's tasks." },
  { key: 'epics', label: 'Epics', help: 'Only the specs named below, and the specs they link.' },
  { key: 'issues', label: 'Issues', help: 'Labeled issues.' },
] as const
// What picking Autopilot writes when this machine has no loop yet.
const DEFAULT_LOOP: Loop = { run: ['specs'] }

// The form's loop: `every` and `epics` as typed text.
interface LoopForm {
  run: string[]
  every: string
  epics: string
}
// The Run limits fields: the `delivery` key, its default and bounds
// (DELIVERY_DEFAULTS and DELIVERY_LIMITS in delivery.ts), and its words.
const LIMITS = [
  {
    key: 'timeboxMinutes',
    label: 'Time box',
    unit: 'minutes',
    fallback: 240,
    min: 1,
    max: 10080,
    help: 'Wall-clock minutes from the start of a worker attempt. At the limit, Avoozl pauses automatic handling and asks you to inspect the intact session and worktree.',
  },
  {
    key: 'continueMinutes',
    label: 'Continue after',
    unit: 'minutes',
    fallback: 2,
    min: 1,
    max: 1440,
    help: "Minutes after a worker's turn ends with no final report before Avoozl asks the same session to continue. The delay doubles after each continue.",
  },
  {
    key: 'continueMaxMinutes',
    label: 'Longest continue delay',
    unit: 'minutes',
    fallback: 30,
    min: 1,
    max: 1440,
    help: 'The doubling delay stops here. Must be at least Continue after.',
  },
  {
    key: 'continueAttempts',
    label: 'Continues',
    unit: '',
    fallback: 3,
    min: 0,
    max: 10,
    help: 'Continues sent with no progress before Avoozl asks you to decide.',
  },
  {
    key: 'stallMinutes',
    label: 'No progress after',
    unit: 'minutes',
    fallback: 30,
    min: 5,
    max: 1440,
    help: 'Minutes a running worker may go with no new report or commit before In flight shows No recent progress.',
  },
  {
    key: 'waitMaxHours',
    label: 'Longest timed wait',
    unit: 'hours',
    fallback: 72,
    min: 1,
    max: 720,
    help: 'The furthest ahead a worker may set a timed wait.',
  },
  {
    key: 'quotaRetryMinutes',
    label: 'Quota retry after',
    unit: 'minutes',
    fallback: 60,
    min: 5,
    max: 1440,
    help: 'Minutes to wait after a worker hits its usage quota, when the harness gives no reset time.',
  },
] as const
type LimitKey = (typeof LIMITS)[number]['key']
type LimitForm = Record<LimitKey, string>
const limitForm = (delivery: Settings['delivery']): LimitForm => Object.fromEntries(LIMITS.map(({ key, fallback }) => [key, String(delivery?.[key] ?? fallback)])) as LimitForm
const limitsOf = (form: LimitForm) => Object.fromEntries(LIMITS.map(({ key }) => [key, Number(form[key])])) as Record<LimitKey, number>
const sameLimits = (delivery: Settings['delivery'], form: LimitForm) => JSON.stringify(limitsOf(limitForm(delivery))) === JSON.stringify(limitsOf(form))
const loopForm = (loop: Loop | null | undefined): LoopForm => {
  const from = loop ?? DEFAULT_LOOP
  return { run: [...from.run], every: from.every ?? '', epics: (from.epics ?? []).join(', ') }
}
// The loop a form writes; blank `every` and `epics` are left out.
const loopOf = (form: LoopForm): Loop => {
  const epics = form.epics
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  return { run: form.run, ...(form.every.trim() ? { every: form.every.trim() } : {}), ...(epics.length ? { epics } : {}) }
}
const sameLoop = (a: Loop | null | undefined, b: Loop) => JSON.stringify(loopOf(loopForm(a))) === JSON.stringify(b)

// Each choice: its title, one line, and the steps a task takes.
const AUTOPILOT_MODES: Record<Mode, { title: string; line: string; steps: string[] }> = {
  off: {
    title: 'Off: you deliver',
    line: 'Avoozl lists ready tasks and runs the checks when you report one done.',
    steps: ['You pick a task', 'You or your chat codes it', 'You land it'],
  },
  autopilot: {
    title: 'Autopilot: Avoozl delivers',
    line: 'About once a minute the tick starts ready tasks. Stop the line or Defer pauses them.',
    steps: ['Tick finds a ready task', 'Claims it', 'Worker chat codes it', 'Checks', 'Reviewer', 'Lands it and ticks the task'],
  },
}

// A task's steps as one wrapping row of chips. Spans, since it sits inside
// the choice's label.
function Steps({ steps }: { steps: string[] }) {
  return (
    <Box as="span" role="list" mt="1" flex flexWrap items="center" gap="1" size="xs" data-autopilot-steps>
      {steps.map((step, index) => (
        <Box as="span" key={step} role="listitem" inlineFlex items="center" gap="1">
          {index > 0 && (
            <Hint as="span" aria-hidden="true">
              →
            </Hint>
          )}
          <Box as="span" css-border-color="border" css-background="card" css-color="text" rounded="base" border="all" px="1.5" py="0.5">
            {step}
          </Box>
        </Box>
      ))}
    </Box>
  )
}

const CONFIRM: Record<Mode, ConfirmCopy> = {
  autopilot: {
    title: 'Turn on Autopilot?',
    body: "Avoozl turns on delivery in .avoozl.json and writes loop to this machine's config. The tick then starts ready tasks in worker chats, with the agents and models set in Settings › Models. Stop the line or Defer pauses them.",
    action: 'Turn on Autopilot',
    primary: true,
  },
  off: {
    title: 'Turn off Autopilot?',
    body: "Avoozl removes loop from this machine's config. The tick here starts and lands nothing until Autopilot is on again. You take and land tasks yourself.",
    action: 'Turn off Autopilot',
    primary: true,
  },
}

export default function DeliverySettings({ workspaceId }: { workspaceId: string }) {
  const api = useAppApi()
  const run = useMemo(
    () =>
      <T,>(operation: string, input: Record<string, unknown> = {}) =>
        api.post<{ result: T }>(COMMAND_PATH, { operation, input, workspaceId }).then((reply) => reply.result),
    [api, workspaceId],
  )
  const load = useCallback(() => run<Settings>('delivery.settings.get'), [run])
  const { value, error, reload } = useRead<Settings>(workspaceId, load)
  // The workspace's landing.pr; null is unset (draft).
  const [pr, setPr] = useState<PrMode | null>(null)
  const [form, setForm] = useState<LoopForm>(loopForm(null))
  const [limits, setLimits] = useState<LimitForm>(limitForm(undefined))
  const [engineUpdate, setEngineUpdate] = useState(true)
  const [message, setMessage] = useState<{ ok?: string; error?: string } | null>(null)
  const [modeError, setModeError] = useState<string | null>(null)
  const [turning, setTurning] = useState(false)
  const confirm = useConfirm()
  useEffect(() => {
    if (!value) return
    setPr(value.landingPr ?? null)
    setForm(loopForm(value.loop))
    setLimits(limitForm(value.delivery))
    setEngineUpdate(value.engine?.update ?? true)
  }, [value])
  const prDirty = Boolean(value) && pr !== (value?.landingPr ?? null)
  // The loop saves here only while it is on; while off, picking Autopilot
  // writes it.
  const loopDirty = Boolean(value?.loop) && !sameLoop(value?.loop, loopOf(form))
  const limitsDirty = Boolean(value?.on) && !sameLimits(value?.delivery, limits)
  const engineDirty = Boolean(value?.engine) && engineUpdate !== value?.engine?.update
  const dirty = prDirty || loopDirty || limitsDirty || engineDirty
  const save = async () => {
    if (!value) return
    setMessage(null)
    try {
      await run('delivery.settings.update', {
        expectedHash: value.hash,
        ...(prDirty ? { landingPr: pr } : {}),
        ...(loopDirty ? { loop: loopOf(form) } : {}),
        ...(limitsDirty ? { delivery: limitsOf(limits) } : {}),
        ...(engineDirty ? { engine: { update: engineUpdate } } : {}),
      })
      await reload()
      setMessage({ ok: 'Saved.' })
    } catch (caught) {
      setMessage({ error: errorMessage(caught) })
    }
  }
  if (error)
    return (
      <ErrorText role="alert" size="sm">
        {error}
      </ErrorText>
    )
  if (!value)
    return (
      <Hint as="p" size="sm">
        Loading…
      </Hint>
    )
  const mode: Mode = value.on && value.loop ? 'autopilot' : 'off'
  // Turning on writes the delivery section (an empty one, every key at its
  // default, when it is missing) and this machine's loop from the fields
  // below; turning off removes the loop. Each asks once first.
  const pick = async (next: Mode) => {
    if (next === mode || turning) return
    if (!(await confirm(CONFIRM[next]))) return
    setTurning(true)
    setModeError(null)
    try {
      await run(
        'delivery.settings.update',
        next === 'autopilot'
          ? {
              delivery: sameLimits(value.delivery, limits) ? {} : limitsOf(limits),
              expectedHash: value.hash,
              turnOn: true,
              loop: loopOf(form),
            }
          : { expectedHash: value.hash, loop: null },
      )
      await reload()
    } catch (caught) {
      setModeError(errorMessage(caught))
    } finally {
      setTurning(false)
    }
  }
  return (
    <Stack gap={3} data-delivery-settings data-autopilot={mode}>
      <Card flex flexCol gap="4">
        <Section title="Who delivers" blurb="Whether Avoozl starts and lands ready tasks on its own. Only a person changes this.">
          <RadioFold
            name="avoozl-autopilot"
            label="Who delivers"
            value={mode}
            onChange={(next) => void pick(next)}
            sections={(['off', 'autopilot'] as const).map((key) => ({
              key,
              title: AUTOPILOT_MODES[key].title,
              line: AUTOPILOT_MODES[key].line,
              preview: <Steps steps={AUTOPILOT_MODES[key].steps} />,
            }))}
          />
          {turning && (
            <Hint as="p" size="sm">
              Saving…
            </Hint>
          )}
          {modeError && (
            <ErrorText role="alert" size="sm">
              {modeError}
            </ErrorText>
          )}
          <AskForHelp
            workspaceId={workspaceId}
            help={{
              page: 'Settings › Autopilot',
              section: 'Who delivers',
              says: `Autopilot is ${mode === 'autopilot' ? 'on' : 'off'} on this machine. ${AUTOPILOT_MODES[mode].line}`,
              settings: [
                { key: 'delivery', value: value.on ? 'set' : 'not set' },
                { key: 'loop', value: value.loop ? JSON.stringify(value.loop) : 'not set on this machine' },
                { key: 'saved in', value: ".avoozl.json and this machine's config, through this page" },
              ],
              docs: 'docs/delivery.md, section Turning Autopilot on',
            }}
          />
        </Section>
        <Section level="sub" title="This machine's loop" blurb="What the tick on this machine takes, and how often. Saved in this machine's config, never in .avoozl.json.">
          {!value.loop && (
            <Hint as="p" size="sm" data-autopilot-loop-note>
              Written when you pick Autopilot.
            </Hint>
          )}
          {value.loopError && (
            <ErrorText role="alert" size="sm">
              {value.loopError}
            </ErrorText>
          )}
          <Stack gap={3} data-autopilot-loop>
            <Stack gap={2} role="group" aria-labelledby="avoozl-loop-run">
              <Box as="span" id="avoozl-loop-run" size="sm" weight="medium">
                Run
              </Box>
              {RUN_KINDS.map((kind) => (
                <CheckRow
                  key={kind.key}
                  label={kind.label}
                  help={kind.help}
                  raw={`loop.run: ${kind.key}`}
                  checked={form.run.includes(kind.key)}
                  onChange={(on) => {
                    setMessage(null)
                    setForm({ ...form, run: on ? [...new Set([...form.run, kind.key])] : form.run.filter((k) => k !== kind.key) })
                  }}
                />
              ))}
            </Stack>
            {form.run.includes('epics') && (
              <Field id="avoozl-loop-epics" label="Epics" raw="loop.epics" width="md" help="Spec names, separated by commas.">
                <Input
                  id="avoozl-loop-epics"
                  value={form.epics}
                  placeholder="rewrite-v3"
                  onChange={(e: { target: { value: string } }) => setForm({ ...form, epics: e.target.value })}
                />
              </Field>
            )}
            <Field id="avoozl-loop-every" label="Every" raw="loop.every" width="sm" help="Least time between two passes, like 30s, 1m or 2h." note="Blank: every tick.">
              <Input id="avoozl-loop-every" value={form.every} placeholder="1m" onChange={(e: { target: { value: string } }) => setForm({ ...form, every: e.target.value })} />
            </Field>
          </Stack>
        </Section>
        {value.engine && (
          <Section
            level="sub"
            title="This machine's engine"
            blurb="The Avoozl build the tick runs. Saved in this machine's config. The page itself changes only with the app's Update."
          >
            <Stack gap={2} data-engine>
              <CheckRow
                label="Follow green main"
                help="When main moves and Linux, macOS and Windows pass on that commit, the tick builds it and runs from it. If it fails, the tick keeps the build before it."
                raw="engine.update"
                checked={engineUpdate}
                onChange={(on) => {
                  setMessage(null)
                  setEngineUpdate(on)
                }}
              />
              <Hint as="p" size="sm" data-engine-commit>
                {value.engine.commit
                  ? `Running ${value.engine.commit.slice(0, 9)} since ${new Date(value.engine.since ?? '').toLocaleString()}.`
                  : "Running the installed app's build."}
              </Hint>
              {value.engine.failed && (
                <ErrorText role="alert" size="sm">
                  {`${value.engine.failed.commit.slice(0, 9)} did not take: ${value.engine.failed.error}`}
                </ErrorText>
              )}
            </Stack>
          </Section>
        )}
        <Section level="sub" title="Run limits" blurb="Wall-clock limits for unattended sessions, and how fast and how often Avoozl continues a worker whose turn ended.">
          {mode === 'off' && (
            <Hint as="p" size="sm">
              Written when you pick Autopilot.
            </Hint>
          )}
          <Stack gap={3} data-autopilot-limits>
            {LIMITS.map(({ key, label, unit, fallback, min, max, help }) => (
              <Field key={key} id={`avoozl-limit-${key}`} label={label} raw={`delivery.${key}`} width="sm" help={help} note={`Default: ${fallback}${unit ? ` ${unit}` : ''}.`}>
                <Input
                  id={`avoozl-limit-${key}`}
                  type="number"
                  min={String(min)}
                  max={String(max)}
                  value={limits[key]}
                  onChange={(e: { target: { value: string } }) => setLimits({ ...limits, [key]: e.target.value })}
                />
              </Field>
            ))}
          </Stack>
        </Section>
        <Section level="sub" title="Who merges" blurb="How Avoozl opens pull requests for pr landing, and who merges them. A repository's Landing tab can override this.">
          {mode === 'off' && (
            <Hint as="p" size="sm" data-autopilot-off-note>
              Used when Autopilot is on.
            </Hint>
          )}
          <div id="avoozl-delivery-pr">
            <RadioFold
              name="avoozl-delivery-pr"
              label="Who merges"
              value={pr ?? 'draft'}
              onChange={(next) => {
                setMessage(null)
                setPr(next)
              }}
              sections={PR_MODES.map((prMode) => ({
                key: prMode,
                title: `${PR_MODE_TEXT[prMode].title} (landing.pr: ${prMode})`,
                line: `${PR_MODE_TEXT[prMode].line}${!pr && prMode === 'draft' ? ' Not set; this is the default.' : ''}`,
              }))}
            />
          </div>
        </Section>
      </Card>
      <SaveFooter
        dirty={dirty}
        error={message?.error}
        ok={message?.ok}
        note={loopDirty || engineDirty ? "Writes workspace settings in .avoozl.json and this machine's config." : 'Writes workspace settings in .avoozl.json.'}
        onSave={() => void save()}
        onDiscard={() => {
          setMessage(null)
          setPr(value.landingPr ?? null)
          setForm(loopForm(value.loop))
          setLimits(limitForm(value.delivery))
          setEngineUpdate(value.engine?.update ?? true)
        }}
      />
    </Stack>
  )
}
