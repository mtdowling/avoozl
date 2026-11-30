// The Insights home: its strip, chart shapes and empty words,
// then the real view in Chrome (harness ?page=app): the page opens on it,
// with data and empty, and a saved retro opens in the reader.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TABS } from '../src/nav-api.ts'
import { runSeed } from '../src/chat-api.ts'
import { EMPTY, LABELED, barColumns, niceMax, stripItems } from '../src/insights-api.ts'
import { harnessPage } from './browser/harness-page.ts'

test('Insights is first in the nav and is the fallback when no tab was saved', async () => {
  assert.deepEqual(
    TABS.map((t) => t.label),
    ['Insights', 'Specs', 'Graph', 'In flight', 'Needs you', 'Activity', 'Settings'],
  )
  const app = (await import('node:fs')).readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /useState<Tab>\(saved\.tab \?\? 'insights'\)/)
})

test('the strip links each number to its view', () => {
  const items = stripItems({ needsYou: 2, inFlight: 1, ready: 4, main: { state: 'stopped', repositories: [] }, loop: false })
  assert.deepEqual(
    items.map((i) => [i.label, i.value, i.tab, i.tone]),
    [
      ['Needs you', '2', 'waiting', 'warn'],
      ['In flight', '1', 'delivery', 'muted'],
      ['Ready', '4', 'graph', 'muted'],
      ['Main', 'line stopped', 'delivery', 'danger'],
      ['Autopilot', 'off', 'settings', 'muted'],
    ],
  )
  assert.equal(items[4].settingsTab, 'delivery')
})

test('the strip shows unsent notices only while some wait, and warns past an hour', () => {
  const strip = (unsent: { count: number; oldestAt: string | null; oldestAgeSeconds: number | null }) =>
    stripItems({ needsYou: 0, inFlight: 0, ready: 0, main: { state: 'unknown', repositories: [] }, loop: false, unsent }).find((i) => i.key === 'unsent')
  assert.equal(strip({ count: 0, oldestAt: null, oldestAgeSeconds: null }), undefined)
  const fresh = strip({ count: 2, oldestAt: '2026-11-30T00:00:00Z', oldestAgeSeconds: 600 })
  assert.deepEqual([fresh?.label, fresh?.value, fresh?.tab, fresh?.tone], ['Unsent notices', '2 · 10 min', 'waiting', 'muted'])
  assert.equal(strip({ count: 3, oldestAt: '2026-11-30T00:00:00Z', oldestAgeSeconds: 7200 })?.tone, 'warn')
})

test('bars scale to a round maximum, label every k-th past twelve, and place the median', () => {
  assert.deepEqual([0, 1, 3, 7, 12, 60].map(niceMax), [1, 1, 5, 10, 20, 100])
  const few = barColumns([0, 5, 10], 4)
  assert.equal(few.max, 10)
  assert.deepEqual(
    few.bars.map((b) => [b.share, b.labeled]),
    [
      [0, true],
      [0.5, true],
      [1, true],
    ],
  )
  assert.equal(few.median, 0.4)
  assert.equal(barColumns([1, 2]).median, null)
  // Thirty days: every third is labeled, counted back from the newest.
  const month = barColumns(Array.from({ length: 30 }, () => 1))
  const labeled = month.bars.flatMap((b, i) => (b.labeled ? [i] : []))
  assert.ok(labeled.length <= LABELED)
  assert.equal(labeled.at(-1), 29)
  assert.deepEqual(labeled.slice(-3), [23, 26, 29])
  assert.equal(EMPTY.finished, 'No finished tasks in this range yet.')
  assert.equal('burndown' in EMPTY, false)
})

test('Run a retro seeds the avoozl-retro skill with the scope and range', () => {
  assert.equal(
    runSeed({ kind: 'retro', scope: 'meal-planner', days: 30 }),
    'Use the avoozl-retro skill to run a retro over `meal-planner` for the last 30 days. Save the report with retro.save and change nothing else.',
  )
})

const shell = harnessPage('Insights view')

test('the page opens on Insights with every chart, and a retro opens in the reader', { skip: shell.skip }, async () => {
  const { page, harness } = shell
  await page.open(harness.url({ page: 'app', insights: 'full' }), { width: 1280, height: 900 })
  await page.until(`document.querySelectorAll('[data-strip-item]').length === 6`, 30000)
  assert.match(await page.evaluate(`document.querySelector('[data-strip-item="needs-you"]').textContent`), /Needs you3/)
  assert.match(await page.evaluate(`document.querySelector('[data-strip-item="unsent"]').textContent`), /Unsent notices3 · 2\.2 h/)
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-insights-chart]')].map((c) => c.dataset.insightsChart)`), [
    'finished',
    'lead-time',
    'stages',
    'review',
    'rework',
  ])
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-insights-empty]').length`), 0)
  // Lead time: each task's ID under its bar, its time on top, its title on
  // hover, and the median line; the chart keeps its screen reader label.
  const lead = '[data-insights-chart="lead-time"]'
  assert.equal(await page.evaluate(`document.querySelectorAll('${lead} [data-bar]').length`), 12)
  assert.equal(await page.evaluate(`document.querySelectorAll('${lead} [data-bar-label]').length`), 12)
  assert.equal(await page.evaluate(`document.querySelector('${lead} [data-bar-label]').textContent`), 'meal-planner.1')
  assert.match(await page.evaluate(`document.querySelector('${lead} [data-bar-top]').textContent`), /^\d/)
  assert.ok(await page.evaluate(`Boolean(document.querySelector('${lead} [data-bars-median]'))`))
  assert.match(await page.evaluate(`document.querySelector('${lead} [data-bars]').getAttribute('aria-label')`), /^Lead time of 12 tasks, median/)
  const bar = await page.evaluate<{ x: number; y: number }>(
    `(() => { const r = document.querySelector('${lead} [data-bar]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 2 } })()`,
  )
  await page.hover(bar.x, bar.y)
  await page.until(`[...document.querySelectorAll('[role="tooltip"]')].some((t) => /Plan the week \\(meal-planner\\.1\\): 1\\.5 h/.test(t.textContent))`)
  // Finished per day: thirty days, every third labeled with its day.
  const finished = '[data-insights-chart="finished"]'
  assert.equal(await page.evaluate(`document.querySelectorAll('${finished} [data-bar]').length`), 30)
  assert.equal(await page.evaluate(`[...document.querySelectorAll('${finished} [data-bar-label]')].at(-1).textContent`), '21')
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-retro]')].map((r) => r.dataset.retro)`), [
    '2026-11-21-0930-meal-planner.md',
    '2026-11-14-1615-workspace.md',
  ])
  await page.evaluate(`document.querySelector('[data-retro]').click()`)
  await page.until(`Boolean(document.querySelector('[data-document-reader]'))`)
  assert.match(await page.evaluate(`document.querySelector('[data-document-reader]').textContent`), /Biggest slowdown/)
})

test('an empty workspace says what each chart is missing', { skip: shell.skip }, async () => {
  const { page, harness } = shell
  await page.open(harness.url({ page: 'app' }), { width: 320, height: 800 })
  await page.until(`document.querySelectorAll('[data-insights-empty]').length === 6`, 30000)
  const words = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-insights-empty]')].map((e) => e.textContent)`)
  assert.ok(words.includes('No finished tasks in this range yet.'))
  assert.ok(words.some((w) => w.startsWith('No saved retros yet.')))
  // Nothing is wider than the phone.
  assert.ok(await page.evaluate(`document.documentElement.scrollWidth <= 320`))
})
