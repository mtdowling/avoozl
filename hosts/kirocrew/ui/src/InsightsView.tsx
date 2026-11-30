// The Insights view, the page's home: a read-only look at
// what waits, how each spec burns down, and where task time goes, from what
// Avoozl already keeps (insights.view), plus the saved retros (retro.list,
// retro.read). The filters sit in the left nav under its open section.
// Charts are plain SVG in theme colors, with no motion.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAppApi } from './host.ts'
import { NavSlotFor } from './nav-slot.tsx'
import { RailBlock, RailChips, RailRow, RailStyle } from './NavRail.tsx'
import { IconLabel, ViewHeading, useRunInChat } from './ui/controls.tsx'
import { useRefreshCountdown } from './RefreshButton.tsx'
import { usePublishRefresh } from './page-refresh.tsx'
import { Clock, Layers, MessageSquare, Package, X } from './icons.ts'
import { errorMessage } from './workspace-api.ts'
import { DocumentReader } from './DocumentReader.tsx'
import {
  EMPTY,
  RANGES,
  barColumns,
  duration,
  insightsClient,
  retroScope,
  retroWhen,
  stripItems,
  type InsightsFilter,
  type InsightsView as View,
  type RetroItem,
  type StripItem,
} from './insights-api.ts'
import { TONE } from './ui/tones.ts'
import { Box } from './ui/Box'
import { Card } from './ui/Card'
import { ErrorText } from './ui/ErrorText'
import { Hint } from './ui/Hint'
import { PlainButton } from './ui/Plain'
import { Tooltip } from './ui/Tooltip'

const STRIP_TONE = { warn: TONE.warn, ok: TONE.ok, danger: TONE.danger, muted: TONE.muted } as const
// The tallest bar, in px, under its value's line.
const BAR = 96
// Labels this long or shorter (a day of the month) run across; longer ones up.
const SHORT_LABEL = 5

function Strip(props: { items: StripItem[]; onOpen: (item: StripItem) => void }) {
  return (
    <Box as="ul" aria-label="Right now" flex flexWrap gap="2" listNone m0 css-padding="0" data-insights-strip>
      {props.items.map((item) => (
        <li key={item.key}>
          <PlainButton
            type="button"
            onClick={() => props.onOpen(item)}
            flex
            items="center"
            gap="1.5"
            px="3"
            py="1.5"
            rounded="full"
            border="all"
            size="sm"
            hoverBgAccent10
            css-border-color="border"
            css-background="card"
            css-color="text"
            data-strip-item={item.key}
          >
            <Box as="span" aria-hidden="true" w2 h2 rounded="full" shrink0 css-background-color={STRIP_TONE[item.tone]} />
            <Hint>{item.label}</Hint>
            <Box as="span" weight="semibold" tabularNums>
              {item.value}
            </Box>
          </PlainButton>
        </li>
      ))}
    </Box>
  )
}

function ChartCard(props: { id: string; title: string; meta?: ReactNode; empty?: string | null; children?: ReactNode }) {
  return (
    <Card flex flexCol gap="2" p="4" minW0>
      <Box as="section" aria-label={props.title} flex flexCol gap="2" minW0 data-insights-chart={props.id}>
        <Box as="h3" m0 size="sm" weight="semibold">
          {props.title}
        </Box>
        {props.meta && (
          <Hint as="p" m0 size="xs">
            {props.meta}
          </Hint>
        )}
        {props.empty ? (
          <Hint as="p" m0 size="sm" data-insights-empty>
            {props.empty}
          </Hint>
        ) : (
          props.children
        )}
      </Box>
    </Card>
  )
}

// One bar of a chart: its value, its value's words on top, its label under
// it, and the tooltip a hover or tap shows.
interface Column {
  key: string
  value: number
  top: string
  label: string
  tip: string
}

// A bar chart in plain boxes: each bar's value above it and its label under
// it (every k-th past LABELED), its tooltip on hover, and the median as a
// dashed line. The screen reader reads `label` alone.
function Bars(props: { columns: Column[]; label: string; tone?: string; median?: number | null }) {
  const upright = props.columns.every((c) => c.label.length <= SHORT_LABEL)
  const { bars, median } = barColumns(
    props.columns.map((c) => c.value),
    props.median ?? null,
  )
  return (
    <Box flex flexCol gap="1" minW0 role="img" aria-label={props.label} data-bars>
      <Box relative flex items="stretch" gap="0.5" css-height={BAR + 16} css-border-bottom={TONE.hairline} aria-hidden="true">
        {props.columns.map((column, i) => (
          <Box key={column.key} flex flexCol items="stretch" justify="end" gap="0.5" hFull minW0 css-flex="1-1-0%" data-bar={column.key}>
            {bars[i].labeled && (
              <Box as="span" flex justify="center" css-font-size={10} tabularNums whitespace="nowrap" css-color={TONE.mutedStrongMuted} data-bar-top>
                {column.top}
              </Box>
            )}
            <Tooltip text={column.tip} display="block">
              <Box wFull css-height={Math.max(bars[i].share * BAR, column.value > 0 ? 2 : 0)} css-border-radius="2" css-background={props.tone ?? TONE.accent} />
            </Tooltip>
          </Box>
        ))}
        {median !== null && <Box css-position="absolute" css-left="0" css-right="0" css-bottom={median * BAR} css-border-top="1px-dashed-muted" data-bars-median />}
      </Box>
      <Box flex gap="0.5" aria-hidden="true">
        {props.columns.map((column, i) => (
          <Box key={column.key} flex justify="center" minW0 css-flex="1-1-0%">
            {bars[i].labeled &&
              (upright ? (
                <Box as="span" css-font-size="11" tabularNums whitespace="nowrap" css-color={TONE.mutedStrongMuted} data-bar-label>
                  {column.label}
                </Box>
              ) : (
                <Box
                  as="span"
                  truncate
                  css-font-size="11"
                  css-color={TONE.mutedStrongMuted}
                  css-writing-mode="vertical-rl"
                  css-transform="rotate-180deg"
                  css-max-height={100}
                  data-bar-label
                >
                  {column.label}
                </Box>
              ))}
          </Box>
        ))}
      </Box>
    </Box>
  )
}

// A labeled horizontal bar: the stage rows and the review rounds.
function BarRow(props: { label: string; value: string; share: number; tone?: string }) {
  return (
    <Box as="li" flex flexCol gap="0.5" minW0>
      <Box flex justify="between" gap="2" size="xs">
        <Box as="span" truncate>
          {props.label}
        </Box>
        <Hint tabularNums>{props.value}</Hint>
      </Box>
      <Box h2 rounded="full" overflow="hidden" css-background={'mix-muted-12%-transparent'}>
        <Box hFull rounded="full" css-width={`${Math.round(Math.max(0.02, props.share) * 100)}%`} css-background-color={props.tone ?? TONE.accent} />
      </Box>
    </Box>
  )
}

function Retros(props: { items: RetroItem[] | null; onOpen: (item: RetroItem) => void; onRun: () => void }) {
  return (
    <Card flex flexCol gap="2" p="4" minW0>
      <Box as="section" aria-label="Retros" flex flexCol gap="2" data-insights-retros>
        <Box flex flexWrap items="center" justify="between" gap="2">
          <Box as="h3" m0 size="sm" weight="semibold">
            Retros
          </Box>
          <IconLabel icon={MessageSquare} tooltip="Run in a chat: the avoozl-retro skill reads where the time went and saves its report here" onClick={props.onRun}>
            Run a retro
          </IconLabel>
        </Box>
        {props.items === null ? (
          <Hint as="p" m0 size="sm">
            Reading…
          </Hint>
        ) : props.items.length === 0 ? (
          <Hint as="p" m0 size="sm" data-insights-empty>
            {EMPTY.retros}
          </Hint>
        ) : (
          <Box as="ul" listNone m0 css-padding="0" flex flexCol gap="1">
            {props.items.map((item) => (
              <li key={item.name}>
                <PlainButton type="button" align="left" hoverUnderline flex items="baseline" gap="2" wFull minW0 onClick={() => props.onOpen(item)} data-retro={item.name}>
                  <Box as="span" truncate flex1 minW0>
                    {item.title}
                  </Box>
                  <Hint size="xs" tabularNums shrink0>
                    {retroWhen(item.at)}
                  </Hint>
                </PlainButton>
              </li>
            ))}
          </Box>
        )}
      </Box>
    </Card>
  )
}

export default function InsightsView(props: { workspaceId: string | null; onOpen: (tab: StripItem['tab'], settingsTab?: string) => void }) {
  const { workspaceId } = props
  const api = useAppApi()
  const client = useMemo(() => insightsClient(api), [api])
  const runInChat = useRunInChat()
  const [filter, setFilter] = useState<InsightsFilter>({})
  const [view, setView] = useState<View | null>(null)
  const [retros, setRetros] = useState<RetroItem[] | null>(null)
  const [reading, setReading] = useState<(RetroItem & { text: string }) | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const key = JSON.stringify(filter)

  const load = useCallback(async () => {
    if (!workspaceId) return
    setBusy(true)
    setError(null)
    try {
      const [next, saved] = await Promise.all([client.view(workspaceId, JSON.parse(key) as InsightsFilter), client.retros(workspaceId)])
      setView(next)
      setRetros(saved)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }, [client, workspaceId, key])
  useEffect(() => {
    void load()
  }, [load])
  usePublishRefresh(useRefreshCountdown(workspaceId, () => void load(), busy || !workspaceId))

  const open = async (item: RetroItem) => {
    if (!workspaceId) return
    try {
      setReading(await client.retro(workspaceId, item.name))
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }
  const days = filter.days ?? 30
  const set = (change: Partial<InsightsFilter>) => setFilter({ ...filter, ...change })
  const chips = (names: string[] | undefined) => (names ?? []).map((name) => ({ value: name, label: name }))
  const finished = view?.finished ?? []
  const finishedCount = finished.reduce((n, d) => n + d.count, 0)
  const stageMax = Math.max(1, ...(view?.stages ?? []).map((s) => s.seconds))
  const reviewMax = Math.max(1, ...(view?.review.rounds ?? []).map((r) => r.tasks))
  const rework = view?.rework

  return (
    <Box aria-labelledby="avoozl-insights-title" as="section" flex flexCol gap="3.5" data-insights>
      <ViewHeading id="avoozl-insights-title" view="insights">
        Insights
      </ViewHeading>
      <Hint as="p" size="sm">
        What waits, how fast tasks finish and where task time goes, from this workspace's own records. Nothing here changes anything.
      </Hint>
      {error && (
        <ErrorText role="alert" size="sm">
          {error}
        </ErrorText>
      )}
      <NavSlotFor section="insights">
        <div role="search" aria-label="Filter insights" data-nav-filters="avoozl-insights" data-rail>
          <RailStyle />
          <RailBlock
            first
            id="range"
            icon={Clock}
            title="Range"
            action={
              (filter.spec || filter.repo || filter.days) && (
                <PlainButton type="button" data-rail-icon onClick={() => setFilter({})} css-gap="2" css-align-items="center" css-font-size="12">
                  <X size={11} aria-hidden="true" /> Clear
                </PlainButton>
              )
            }
          >
            {RANGES.map((n) => (
              <RailRow key={n} label={`Last ${n} days`} active={days === n} onClick={() => set({ days: n })} attrs={{ 'data-rail-range': String(n) }} />
            ))}
          </RailBlock>
          <RailChips id="spec" icon={Layers} title="Spec" noun="spec" items={chips(view?.filters.specs)} picked={filter.spec} onPick={(spec) => set({ spec })} />
          <RailChips id="repo" icon={Package} title="Repository" noun="repository" items={chips(view?.filters.repos)} picked={filter.repo} onPick={(repo) => set({ repo })} />
        </div>
      </NavSlotFor>
      {view && <Strip items={stripItems(view.strip)} onOpen={(item) => props.onOpen(item.tab, item.settingsTab)} />}
      {!view && !error && (
        <Hint as="p" size="sm" role="status">
          Reading…
        </Hint>
      )}
      {view && (
        <Box grid gap="3" css-grid-template-columns="repeat(auto-fill, minmax(min(100%, 18rem), 1fr))" data-insights-charts>
          <ChartCard
            id="finished"
            title="Tasks finished per day"
            meta={finishedCount ? `${finishedCount} in the last ${days} days` : null}
            empty={finishedCount ? null : EMPTY.finished}
          >
            <Bars
              columns={finished.map((d) => ({
                key: d.day,
                value: d.count,
                top: String(d.count),
                label: String(Number(d.day.slice(8))),
                tip: `${d.day}: ${d.count} ${d.count === 1 ? 'task' : 'tasks'} finished`,
              }))}
              label={`${finishedCount} tasks finished in the last ${days} days`}
            />
          </ChartCard>
          <ChartCard
            id="lead-time"
            title="Lead time per task"
            meta={
              view.leadTime.tasks.length
                ? `Median ${duration(view.leadTime.median)} (dashed line) · 85th percentile ${duration(view.leadTime.p85)} · ${view.leadTime.tasks.length} tasks`
                : null
            }
            empty={view.leadTime.tasks.length ? null : EMPTY.leadTime}
          >
            <Bars
              columns={view.leadTime.tasks.map((t) => ({
                key: `${t.taskId}:${t.at}`,
                value: t.seconds,
                // No space, so a value fits over its bar: "3.5h".
                top: duration(t.seconds).replace(' ', ''),
                label: t.taskId,
                tip: `${t.title ? `${t.title} (${t.taskId})` : t.taskId}: ${duration(t.seconds)}`,
              }))}
              label={`Lead time of ${view.leadTime.tasks.length} tasks, median ${duration(view.leadTime.median)}`}
              tone={TONE.purpleOrAccent}
              median={view.leadTime.median}
            />
          </ChartCard>
          <ChartCard id="stages" title="Time per stage" empty={view.stages.length ? null : EMPTY.stages}>
            <Box as="ul" listNone m0 css-padding="0" flex flexCol gap="2">
              {view.stages.map((s) => (
                <BarRow key={s.stage} label={s.stage} value={`${duration(s.seconds)} · ${s.tasks} ${s.tasks === 1 ? 'task' : 'tasks'}`} share={s.seconds / stageMax} />
              ))}
            </Box>
          </ChartCard>
          <ChartCard
            id="review"
            title="Review rounds"
            meta={view.review.tasks ? `${view.review.average} on average over ${view.review.tasks} tasks` : null}
            empty={view.review.tasks ? null : EMPTY.review}
          >
            <Box as="ul" listNone m0 css-padding="0" flex flexCol gap="2">
              {view.review.rounds.map((r) => (
                <BarRow
                  key={r.label}
                  label={`${r.label} ${r.label === '1' ? 'round' : 'rounds'}`}
                  value={`${r.tasks} ${r.tasks === 1 ? 'task' : 'tasks'}`}
                  share={r.tasks / reviewMax}
                />
              ))}
            </Box>
          </ChartCard>
          <ChartCard id="rework" title="Rework" empty={rework?.finished ? null : EMPTY.rework}>
            {rework && (
              <Box as="ul" listNone m0 css-padding="0" flex flexCol gap="2">
                <BarRow label="More than one attempt" value={`${rework.reworked} of ${rework.finished}`} share={rework.reworked / Math.max(1, rework.finished)} tone={TONE.warn} />
                {rework.judged > 0 && (
                  <BarRow label="Passed first time" value={`${rework.firstPass} of ${rework.judged}`} share={rework.firstPass / rework.judged} tone={TONE.ok} />
                )}
              </Box>
            )}
          </ChartCard>
        </Box>
      )}
      <Retros items={retros} onOpen={(item) => void open(item)} onRun={() => runInChat({ kind: 'retro', scope: retroScope(filter), days })} />
      {reading && workspaceId && (
        <DocumentReader workspaceId={workspaceId} target={{ document: reading.path, lineStart: null, lineEnd: null }} text={reading.text} onClose={() => setReading(null)} />
      )}
    </Box>
  )
}
