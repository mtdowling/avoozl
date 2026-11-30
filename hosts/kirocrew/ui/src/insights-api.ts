// The Insights view: its calls (insights.view, retro.list,
// retro.read), the top strip's items, the charts' shapes and the words each
// empty chart shows. Kept free of JSX so node can test it directly.
import type { AppApi } from '@kirocrew/app-sdk'
import { COMMAND_PATH } from './workspace-api.ts'
import { MAIN_WORDS, duration } from '../../../../src/app/insights/format.ts'

export { duration }

export const RANGES = [7, 30, 90] as const
export type Range = (typeof RANGES)[number]

export interface InsightsFilter {
  days?: Range
  spec?: string
  repo?: string
}

export interface InsightsView {
  range: { days: Range; spec: string | null; repo: string | null }
  strip: {
    needsYou: number
    inFlight: number
    ready: number
    main: { state: 'passing' | 'stopped' | 'unknown'; repositories: { repository: string; state: string }[] }
    loop: boolean
    unsent?: { count: number; oldestAt: string | null; oldestAgeSeconds: number | null }
  }
  finished: { day: string; count: number }[]
  leadTime: { tasks: { taskId: string; title?: string | null; spec: string | null; at: string; seconds: number }[]; median: number | null; p85: number | null }
  stages: { stage: string; seconds: number; spans: number; tasks: number }[]
  review: { tasks: number; average: number | null; rounds: { label: string; tasks: number }[] }
  rework: { finished: number; reworked: number; firstPass: number; judged: number }
  filters: { specs: string[]; repos: string[] }
}

export interface RetroItem {
  name: string
  at: string
  scope: string
  title: string
  path: string
}

export function insightsClient(api: AppApi) {
  const run = async <T>(operation: string, input: Record<string, unknown>, workspaceId: string) =>
    (await api.post<{ result: T }>(COMMAND_PATH, { operation, input, workspaceId })).result
  return {
    view: (workspaceId: string, filter: InsightsFilter) => run<InsightsView>('insights.view', { ...filter }, workspaceId),
    retros: (workspaceId: string) => run<{ items: RetroItem[] }>('retro.list', {}, workspaceId).then((r) => r.items),
    retro: (workspaceId: string, name: string) => run<RetroItem & { text: string }>('retro.read', { name }, workspaceId),
  }
}

// The strip's five items, each with the view it opens: [tab, settings tab],
// and Unsent notices while any notice waits sent nowhere (warn past an hour).
export interface StripItem {
  key: string
  label: string
  value: string
  tab: 'waiting' | 'delivery' | 'graph' | 'settings'
  settingsTab?: 'delivery'
  tone: 'warn' | 'ok' | 'danger' | 'muted'
}

export function stripItems(strip: InsightsView['strip']): StripItem[] {
  const main = strip.main.state,
    unsent = strip.unsent
  return [
    { key: 'needs-you', label: 'Needs you', value: String(strip.needsYou), tab: 'waiting', tone: strip.needsYou ? 'warn' : 'muted' },
    { key: 'in-flight', label: 'In flight', value: String(strip.inFlight), tab: 'delivery', tone: 'muted' },
    { key: 'ready', label: 'Ready', value: String(strip.ready), tab: 'graph', tone: 'muted' },
    { key: 'main', label: 'Main', value: MAIN_WORDS[main] ?? main, tab: 'delivery', tone: main === 'passing' ? 'ok' : main === 'stopped' ? 'danger' : 'muted' },
    { key: 'autopilot', label: 'Autopilot', value: strip.loop ? 'on' : 'off', tab: 'settings', settingsTab: 'delivery', tone: strip.loop ? 'ok' : 'muted' },
    ...(unsent?.count
      ? [
          {
            key: 'unsent',
            label: 'Unsent notices',
            value: `${unsent.count} · ${duration(unsent.oldestAgeSeconds)}`,
            tab: 'waiting' as const,
            tone: (unsent.oldestAgeSeconds ?? 0) > 3600 ? ('warn' as const) : ('muted' as const),
          },
        ]
      : []),
  ]
}

// What each chart says when its range holds nothing.
export const EMPTY = {
  finished: 'No finished tasks in this range yet.',
  leadTime: 'No lead times in this range yet. A task records one when it finishes.',
  stages: 'No stage time recorded in this range yet.',
  review: 'No review rounds in this range yet.',
  rework: 'No finished tasks in this range yet, so no rework to count.',
  retros: 'No saved retros yet. Run a retro and its report is saved here.',
} as const

// A rounded maximum for an axis: 1, 2, 5, 10, 20, 50, …
export function niceMax(value: number): number {
  if (!(value > 0)) return 1
  const step = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 5, 10].map((n) => n * step).find((n) => n >= value) ?? 10 * step
}

// At most this many bars show their label and value; past it every k-th
// does, counted back from the newest, which always does.
export const LABELED = 12

// A bar chart's columns: each value's height as a share of the axis
// maximum and whether its label shows, and the median's height, if any.
export function barColumns(values: number[], median: number | null = null) {
  const max = niceMax(Math.max(0, ...values, median ?? 0)),
    stride = Math.ceil(values.length / LABELED)
  return {
    max,
    bars: values.map((value, index) => ({
      share: Math.max(0, value) / max,
      labeled: (values.length - 1 - index) % stride === 0,
    })),
    median: median === null ? null : Math.max(0, median) / max,
  }
}

// "2026-11-21 09:30" from an ISO time, in UTC as the retro's file name.
export const retroWhen = (at: string) => at.slice(0, 16).replace('T', ' ')

// The seed of Run a retro: the skill and the view's scope.
export function retroScope(filter: InsightsFilter): string {
  return filter.spec ?? filter.repo ?? 'workspace'
}
