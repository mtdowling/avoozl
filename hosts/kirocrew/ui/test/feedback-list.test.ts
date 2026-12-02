// Feedback on the task and the spec (pf-4.2, PF6): the task drawer lists
// each item routed to the task with its author, link, time, state, reason
// and answer; the spec view lists the spec issue comments that name no
// task. Browser parts run on the demo sample in a real Chrome
// (AVOOZL_CHROME), skipped without one.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { buildHarness } from './browser/build.ts'
import { findChrome, launch, type Browser, type Harness, type Page } from './browser/chrome.ts'
import { demoReplies, demoScript } from './browser/demo-replies.ts'
import { demoHelpers } from './browser/shots.ts'
import { checkpointState, checkpointTitle, pullLine, type EarlyReviewCheckpoint } from '../src/early-review-api.ts'
import { feedbackAnswer, feedbackState, feedbackWhere, type FeedbackItem } from '../src/feedback-api.ts'

const item = (extra: Partial<FeedbackItem> = {}): FeedbackItem => ({
  key: 'comment:1',
  kind: 'comment',
  source: { kind: 'pull', number: 22 },
  author: 'dana',
  url: 'https://github.com/a/b/pull/22#issuecomment-1',
  at: '2026-11-25T10:00:00Z',
  body: 'Keep it.',
  state: 'delivered',
  reason: null,
  editedAfter: false,
  answer: null,
  answerNote: null,
  ...extra,
})

test('each state reads in plain words, with its reason and the worker answer', () => {
  assert.deepEqual(feedbackState(item()), { label: 'Delivered', variant: 'success', note: null })
  assert.equal(feedbackState(item({ editedAfter: true })).note, 'Edited on GitHub after delivery.')
  assert.deepEqual(feedbackState(item({ state: 'shown', reason: 'hidden on GitHub' })), { label: 'Not delivered', variant: undefined, note: 'hidden on GitHub' })
  assert.equal(feedbackState(item({ state: 'pending' })).label, 'Pending')
  assert.match(feedbackState(item({ state: 'after-done' })).note ?? '', /did not reopen/)
  assert.equal(feedbackState(item({ state: 'spec' })).label, 'On the spec')
  assert.equal(feedbackAnswer(item()), null)
  assert.equal(feedbackAnswer(item({ answer: 'no-change', answerNote: 'Already handled.' })), 'Worker: No change. Already handled.')
  assert.equal(feedbackAnswer(item({ answer: 'scope' })), 'Worker: Asks for a spec change')
  assert.equal(feedbackWhere(item({ kind: 'line' })), 'Line comment on #22')
  assert.equal(feedbackWhere(item({ source: { kind: 'issue', number: 7 } })), 'Comment on issue #7')
})

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the feedback list tests'
let browser: Browser | undefined, page: Page, harness: Harness | undefined
before(async () => {
  if (!chrome) return
  harness = await buildHarness({ scripts: { 'demo.js': demoScript(await demoReplies({ plan: { id: 'recipe-import', with: {} } })) } })
  browser = await launch(chrome)
  page = await browser.page()
})
after(async () => {
  await browser?.close()
  harness?.remove()
})

const click = (expression: string) => page.evaluate(`(() => { const b = ${expression}; b.click(); return true })()`)
const button = (text: string, scope = 'document') => `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}))`

async function openSpec(width: number) {
  await demoHelpers(page).openDemoSpecs(harness!.url({ page: 'demo', theme: 'light' }), width, false)
  await click(button('Recipe import', `document.querySelector('[data-plans-list]')`))
  await page.until(`Boolean(document.querySelector('[data-feedback]'))`)
}

// Each listed item: its key, state, author, link, time, reason and answer.
const read = (scope: string) =>
  page.evaluate<{ key: string; state: string; text: string; href: string | null; target: string | null; reason: string | null; answer: string | null }[]>(`(() =>
    [...document.querySelectorAll(${JSON.stringify(`${scope} [data-feedback-item]`)})].map((li) => ({
      key: li.dataset.feedbackItem,
      state: li.dataset.feedbackState,
      text: li.textContent,
      href: li.querySelector('a')?.href ?? null,
      target: li.querySelector('a')?.target ?? null,
      reason: li.querySelector('[data-feedback-reason]')?.textContent ?? null,
      answer: li.querySelector('[data-feedback-answer]')?.textContent ?? null,
    })))()`)

for (const width of [1280, 390]) {
  test(`${width} px: the spec view lists its spec issue comments, and the task drawer its feedback`, { skip }, async () => {
    await openSpec(width)
    const spec = await read('#avoozl-spec-feedback')
    assert.deepEqual(
      spec.map((i) => [i.key, i.state]),
      [['comment:3120', 'spec']],
    )
    assert.match(spec[0].text, /Comment on issue #1/)
    assert.match(spec[0].href ?? '', /issues\/1#issuecomment-3120$/)

    await click(`[...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === 'Tasks')`)
    await page.until(`Boolean(document.querySelector('[data-phase-task="recipe-import.2.1"] button'))`)
    await click(`document.querySelector('[data-phase-task="recipe-import.2.1"] button')`)
    await page.until(`Boolean(document.querySelector('[role="dialog"] [data-feedback]'))`)
    const task = await read('[role="dialog"]')
    assert.deepEqual(
      task.map((i) => [i.key, i.state]),
      [
        ['line:2219', 'delivered'],
        ['comment:3090', 'shown'],
        ['comment:3104', 'pending'],
      ],
    )
    assert.match(task[0].text, /^demo-owner/)
    assert.match(task[0].text, /Line comment on #22 · /)
    assert.match(task[0].text, /ago|\d{4}-\d\d-\d\d/)
    assert.equal(task[0].target, '_blank')
    assert.match(task[0].href ?? '', /pull\/22#discussion_r2219$/)
    assert.equal(task[0].answer, 'Worker: Fixed. The importer reads `colour` as `color`.')
    assert.equal(task[1].reason, 'not a writer, approver or listed bot')
    assert.match(task[2].text, /Pending/)
  })
}

const point = (extra: Partial<EarlyReviewCheckpoint> = {}): EarlyReviewCheckpoint => ({
  number: 2,
  commit: '3f2a1c9d0e7b5a6c4d3e2f1a0b9c8d7e6f5a4b3c',
  state: 'pushed',
  reason: null,
  ready: 'Ready.',
  underway: '',
  criteria: [],
  rules: [],
  error: null,
  at: '2026-11-25T10:00:00Z',
  ...extra,
})

test('each checkpoint reads in plain words, with its rules and the pull request line', () => {
  assert.equal(checkpointTitle(point()), 'Checkpoint 2, commit 3f2a1c9d0e7b')
  assert.deepEqual(checkpointState(point()), { label: 'Pushed', variant: 'success', lines: [] })
  assert.deepEqual(checkpointState(point({ state: 'refused', rules: ['src/a.ts line 3: rule private-name'] })).lines, ['src/a.ts line 3: rule private-name'])
  assert.deepEqual(checkpointState(point({ state: 'refused', reason: 'the claim branch moved' })).lines, ['the claim branch moved'])
  assert.match(checkpointState(point({ reason: 'superseded' })).lines[0], /newer checkpoint/)
  assert.deepEqual(checkpointState(point({ state: 'pending', error: 'GitHub said no' })).lines, ['GitHub said no'])
  assert.equal(pullLine({ number: 22, url: null, closed: false }), 'Pull request #22')
  assert.equal(pullLine({ number: 22, url: null, closed: true, closedBy: 'dana' }), 'Pull request #22. Early review closed by dana')
})

for (const width of [1280, 390]) {
  test(`${width} px: the task drawer shows the early review pull request and each checkpoint`, { skip }, async () => {
    await demoHelpers(page).openDemoSpecs(harness!.url({ page: 'demo', theme: 'light' }), width, false)
    await click(`[...document.querySelector('[data-plans-list]').querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Recipe import'))`)
    await click(`[...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === 'Tasks')`)
    await page.until(`Boolean(document.querySelector('[data-phase-task="recipe-import.2.1"] button'))`)
    await click(`document.querySelector('[data-phase-task="recipe-import.2.1"] button')`)
    await page.until(`Boolean(document.querySelector('[role="dialog"] [data-early-review]'))`)
    const shown = await page.evaluate<{ pull: string | null; href: string | null; points: { number: string; state: string; rules: string[] }[] }>(`(() => {
      const box = document.querySelector('[role="dialog"] [data-early-review]')
      return {
        pull: box.querySelector('[data-early-pull]')?.textContent ?? null,
        href: box.querySelector('[data-early-pull] a')?.href ?? null,
        points: [...box.querySelectorAll('[data-checkpoint]')].map((li) => ({
          number: li.dataset.checkpoint,
          state: li.dataset.checkpointState,
          rules: [...li.querySelectorAll('[data-checkpoint-rule]')].map((rule) => rule.textContent),
        })),
      }
    })()`)
    assert.equal(shown.pull, 'Pull request #22')
    assert.match(shown.href ?? '', /pull\/22$/)
    assert.deepEqual(shown.points, [
      { number: '1', state: 'pushed', rules: [] },
      { number: '2', state: 'refused', rules: ['src/import.ts line 91: rule private-name', 'commit 7c1d2e3f4a5b message: rule macos-home'] },
    ])
  })
}
