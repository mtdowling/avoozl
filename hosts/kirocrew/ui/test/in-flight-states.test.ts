// In flight shows each worker state (stalled-workers §D3, §D10, task
// stall-4.1): the chip's tone, the words, and in a real Chrome (harness
// ?page=app&states=1) one row per state at 320px with no sideways scroll,
// no cut-off text and no animation. The browser part is skipped when no
// Chrome is found.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import type { WorkerState } from '../../../../src/app/delivery/worker-state.ts'
import { stateTone } from '../src/in-flight-api.ts'
import { TONE } from '../src/ui/tones.ts'
import { findChrome, type Harness, type Page } from './browser/chrome.ts'
import { withChrome } from './browser/harness-page.ts'
import { inFlight } from './browser/in-flight-nav.ts'

const at = (state: WorkerState['state']): WorkerState => ({ state, since: '2026-12-01T16:30:00.000Z' })

test('the chip takes its color from TONE: ok, danger, muted, and warn for every recovering state', () => {
  assert.equal(stateTone(at('working')), TONE.ok)
  assert.equal(stateTone(at('needs-you')), TONE.danger)
  for (const state of ['waiting', 'wait-held'] as const) assert.equal(stateTone(at(state)), TONE.muted)
  for (const state of ['stalled', 'turn-ended', 'not-listed', 'gone', 'quota-fallback', 'quota-retry', 'quota-refused', 'quota-running'] as const)
    assert.equal(stateTone(at(state)), TONE.warn, state)
})

test('the state line writes no color of its own and no animation or transition', () => {
  const source = fs.readFileSync(new URL('../src/InFlight.tsx', import.meta.url), 'utf8')
  const line = source.slice(source.indexOf('export function StateLine'), source.indexOf('// Stop and fall back'))
  assert.ok(line.includes('stateTone(state)'))
  assert.doesNotMatch(line, /var\(--|#[0-9a-f]{3,6}\b|rgb\(|animation|transition|keyframes/i)
})

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the In flight states browser test'
let harness: Harness, page: Page
withChrome(chrome, (got) => ({ harness, page } = got))

const STATES = ['working', 'stalled', 'turn-ended', 'not-listed', 'gone', 'quota-running', 'quota-running', 'quota-fallback', 'quota-retry', 'quota-refused', 'working']

test('one row per state at 320px: no sideways scroll, no cut-off text, no motion', { skip }, async () => {
  await page.open(harness.url({ page: 'app', states: '1' }), { width: 320, height: 900 })
  await inFlight(page)
  await page.until(`document.querySelectorAll('[data-in-flight-row] [data-worker-state]').length === ${STATES.length}`, 30000)
  assert.deepEqual(
    await page.evaluate<string[]>(`[...document.querySelectorAll('[data-in-flight-row] [data-worker-state]')].map((el) => el.getAttribute('data-worker-state')).sort()`),
    [...STATES].sort(),
  )
  assert.equal(await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'the page scrolls sideways')
  const cut = await page.evaluate<
    string[]
  >(`[...document.querySelectorAll('[data-in-flight-row], [data-in-flight-row] [data-worker-state], [data-in-flight-row] [data-worker-state] *')]
    .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline')
    .map((el) => el.tagName + ':' + (el.textContent || '').slice(0, 40))`)
  assert.deepEqual(cut, [], 'text is cut off')
  const moving = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-in-flight-row], [data-in-flight-row] *')]
    .filter((el) => { const s = getComputedStyle(el); return s.animationName !== 'none' || parseFloat(s.transitionDuration) > 0 })
    .map((el) => el.tagName)`)
  assert.deepEqual(moving, [], 'something animates')
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-in-flight-row] [data-fall-back]').length`), 1, 'Stop and fall back shows only with a usable fallback')
  assert.match(
    await page.evaluate(`document.querySelector('[data-worker-state-fallback]').textContent`),
    /^Running on claude-code-bedrock because claude-code hit its usage limit at /,
  )
  assert.deepEqual(page.errors, [])
})
