// Settings pages edit in place. In Chrome, on the harness app page with a
// stateful backend (?page=app&inline=1), each page must show its fields
// as editable inputs with no Edit or Configure button, show one Save and
// Discard footer only once something changed, refuse a bad value inline,
// and persist through the shared operation with the expected hash. Skipped
// when no Chrome is found.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findChrome, type Harness, type Page } from './browser/chrome.ts'
import { withChrome } from './browser/harness-page.ts'
import { clickText } from './browser/picker-steps.ts'

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the Settings inline edit tests'

let harness: Harness, page: Page
withChrome(chrome, (got) => ({ harness, page } = got))

const wait = (ms: number) => page.evaluate(`new Promise((r) => setTimeout(r, ${ms}))`)
const set = (selector: string, value: string) =>
  page.evaluate(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); return true })()`,
  )
const footer = () => page.evaluate(`Boolean(document.querySelector('[data-save-footer]'))`)
// Each write the inline fixture recorded; I is the input fields a test reads.
const writes = <I = Record<string, unknown>>() =>
  page.evaluate<{ operation: string; input: I; workspaceId: string }[]>(`window.__writes.map((w) => ({ operation: w.operation, input: w.input, workspaceId: w.workspaceId }))`)
const press = (label: string) => page.evaluate(clickText('[data-save-footer] button', label))

async function openPage(label: string, width = 1280, theme = 'light', query = {}) {
  await page.open(harness.url({ page: 'app', basic: '1', inline: '1', theme, ...query }), { width, height: 800, dark: theme === 'dark' })
  await page.until(`Boolean(document.querySelector('[data-shell-main]'))`)
  const scope = width < 768 ? '[data-top-rail-list]' : '[data-left-nav]'
  if (width < 768) await page.evaluate(`document.querySelector('[data-top-rail-bar]').click()`)
  await wait(200)
  assert.ok(await page.evaluate(clickText(`${scope} [data-nav-head]`, 'Settings')), 'Settings')
  await wait(200)
  if (width < 768 && !(await page.evaluate(`Boolean(document.querySelector('[data-top-rail-list]'))`))) await page.evaluate(`document.querySelector('[data-top-rail-bar]').click()`)
  assert.ok(await page.evaluate(clickText(`${scope} [data-nav-item]`, label)), label)
  if (width < 768 && (await page.evaluate(`Boolean(document.querySelector('[data-top-rail-list]'))`))) await page.evaluate(`document.querySelector('[data-top-rail-bar]').click()`)
  await wait(300)
  await page.until(`Boolean(document.querySelector('[data-settings-body]'))`)
  // Nothing on the page opens a dialog or an editor behind a button.
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-open-settings], [data-settings-dialog]').length`), 0, `${label}: no Configure button or dialog`)
  const labels = await page.evaluate<string[]>(`[...document.querySelectorAll('[data-settings-body] button')].map((b) => b.textContent.trim())`)
  assert.ok(!labels.some((text: string) => /^(Edit|Configure)\b/.test(text)), `${label}: no Edit button (${labels.join(' | ')})`)
}

for (const width of [1280, 390]) {
  test(`Autopilot edits in place at ${width} px: Discard, Save with the hash`, { skip }, async () => {
    await openPage('Autopilot', width)
    assert.equal(await footer(), false, 'no footer before a change')
    const radio = (mode: string) => `document.querySelector('[data-radio-fold="avoozl-delivery-pr"] input[value="${mode}"]')`
    await page.until(`Boolean(${radio('ready')})`)
    await page.evaluate(`${radio('ready')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-save-footer]'))`)
    await press('Discard')
    await page.until(`!document.querySelector('[data-save-footer]')`)
    assert.equal(await page.evaluate(`${radio('draft')}.checked`), true)
    await page.evaluate(`${radio('auto')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
    await press('Save')
    await page.until(`window.__writes.length === 1`)
    const [call] = await writes()
    assert.equal(call.operation, 'delivery.settings.update')
    assert.equal(call.input.landingPr, 'auto')
    assert.equal(call.input.expectedHash, 'h1')
    await page.until(`${radio('auto')}.checked && !document.querySelector('[data-save-footer] [data-save]')`)
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'no sideways scroll')
    assert.deepEqual(page.errors, [])
  })

  test(`Autopilot off at ${width} px: every setting shows and saves; on writes the loop, off removes it`, { skip }, async () => {
    await openPage('Autopilot', width, 'light', { autopilot: 'off' })
    const choice = (mode: string) => `document.querySelector('[data-radio-fold="avoozl-autopilot"] input[value="${mode}"]')`
    const pr = (mode: string) => `document.querySelector('[data-radio-fold="avoozl-delivery-pr"] input[value="${mode}"]')`
    await page.until(`Boolean(${choice('off')})`)
    assert.equal(await page.evaluate(`${choice('off')}.checked`), true, 'Off is picked')
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-autopilot-steps]').length`), 2, 'both flows show')
    assert.match(await page.evaluate(`document.querySelector('[data-autopilot-off-note]').textContent`), /Used when Autopilot is on\./)
    // Who merges saves while off, and turns nothing on.
    await page.evaluate(`${pr('ready')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
    await press('Save')
    await page.until(`window.__writes.length === 1`)
    assert.deepEqual((await writes())[0].input, { expectedHash: 'h1', landingPr: 'ready' })
    await page.until(`${pr('ready')}.checked && document.querySelector('[data-delivery-settings]').dataset.autopilot === 'off'`)
    // Picking Autopilot asks; Cancel writes nothing and keeps Off.
    await page.evaluate(`${choice('autopilot')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-confirm-dialog]'))`)
    await page.key('Escape')
    await page.until(`!document.querySelector('[data-confirm-dialog]')`)
    assert.equal(await page.evaluate(`window.__writes.length`), 1, 'Cancel writes nothing')
    assert.equal(await page.evaluate(`${choice('off')}.checked`), true, 'Cancel keeps Off')
    // Yes turns it on with one write, carrying the loop typed while off.
    await set('#avoozl-loop-every', '2m')
    assert.equal(await page.evaluate("Boolean(document.querySelector('[data-save-footer] [data-save]'))"), false, 'a loop edit while off is no save')
    await page.evaluate(`${choice('autopilot')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-confirm-dialog]'))`)
    await page.evaluate(`[...document.querySelectorAll('[data-confirm-dialog] button')].find((b) => b.textContent.trim() === 'Turn on Autopilot').click()`)
    await page.until(`window.__writes.length === 2`)
    assert.deepEqual((await writes())[1].input, { delivery: {}, expectedHash: 'h2', turnOn: true, loop: { run: ['specs'], every: '2m' } })
    await page.until(`${choice('autopilot')}.checked && !document.querySelector('[data-autopilot-off-note]')`)
    // While on, a loop edit saves through the footer.
    await set('#avoozl-loop-every', '5m')
    await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
    await press('Save')
    await page.until(`window.__writes.length === 3`)
    assert.deepEqual((await writes())[2].input, { expectedHash: 'h3', loop: { run: ['specs'], every: '5m' } })
    // Off removes this machine's loop, after asking.
    await page.evaluate(`${choice('off')}.click()`)
    await page.until(`Boolean(document.querySelector('[data-confirm-dialog]'))`)
    await page.evaluate(`[...document.querySelectorAll('[data-confirm-dialog] button')].find((b) => b.textContent.trim() === 'Turn off Autopilot').click()`)
    await page.until(`window.__writes.length === 4`)
    assert.deepEqual((await writes())[3].input, { expectedHash: 'h4', loop: null })
    await page.until(`${choice('off')}.checked`)
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'no sideways scroll')
    assert.deepEqual(page.errors, [])
  })

  test(`Flow edits in place at ${width} px and Save persists`, { skip }, async () => {
    await openPage('Flow', width)
    const local = `[...document.querySelectorAll('[data-check-row]')].find((x) => x.textContent.includes('Require a local pass'))`
    await page.until(`Boolean(${local})`)
    assert.equal(await footer(), false)
    await page.evaluate(`${local}.querySelector('[role="switch"]').click()`)
    await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
    await press('Save')
    await page.until(`window.__writes.length === 1`)
    const [call] = await writes<{ flow: { localChecksFirst: boolean }; expectedHash: string }>()
    assert.equal(call.operation, 'flow.settings.update')
    assert.equal(call.input.flow.localChecksFirst, false)
    assert.equal(call.input.expectedHash, 'h1')
    assert.deepEqual(page.errors, [])
  })

  test(`Content rules edit in place at ${width} px: one Save writes the set and its words`, { skip }, async () => {
    await openPage('Content rules', width)
    await page.until(`Boolean(document.querySelector('[data-rule-details="codenames"]'))`)
    assert.equal(await footer(), false)
    assert.ok(
      await page.evaluate(
        `(() => { const l = [...document.querySelectorAll('[data-rule-details] [data-check-row]')].find((x) => x.textContent.includes('Incoming items')); if (l) l.querySelector('[role="switch"]').click(); return Boolean(l) })()`,
      ),
      'Incoming items checkbox',
    )
    await page.until(`Boolean(document.querySelector('[data-save-footer]'))`)
    assert.ok(await page.evaluate(clickText('[data-terms-editor] button, [data-terms-editor] [role="tab"]', 'File view')), 'File view')
    await page.until(`Boolean(document.querySelector('[data-terms-editor] textarea'))`)
    await set('[data-terms-editor] textarea', 'zebra: zebra falcon\nmango: mango tree\n')
    await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
    await press('Save')
    await page.until(`window.__writes.length === 2`)
    const calls = await writes<{ sets?: { boundaries: string[] }[]; expectedHash?: string; text?: string }>()
    assert.equal(calls[0].operation, 'content.sets.update')
    assert.ok(calls[0].input.sets?.[0].boundaries.includes('intake'))
    assert.equal(calls[0].input.expectedHash, 'h1')
    assert.equal(calls[1].operation, 'content.terms.update')
    assert.match(calls[1].input.text ?? '', /mango/)
    await page.until(`!document.querySelector('[data-save-footer] [data-save]')`)
    assert.deepEqual(page.errors, [])
  })

  test(`Repository setup edits a repository in a dialog at ${width} px and Save persists`, { skip }, async () => {
    await openPage('Repository setup', width)
    await page.until(`Boolean(document.querySelector('[data-repository-list]'))`)
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-repository-list] input, [data-repository-list] select').length`), 0, 'no fields in the list')
    assert.ok(
      await page.evaluate(`(() => { const b = document.querySelector('[data-repository-list] button[aria-label="Edit recipe-box"]'); if (b) b.click(); return Boolean(b) })()`),
    )
    // The default branch is on the dialog's Landing tab.
    await page.until(`Boolean(document.querySelector('dialog[data-repository-edit] [role=tab][data-tab="landing"]'))`)
    await page.evaluate(`document.querySelector('dialog[data-repository-edit] [role=tab][data-tab="landing"]').click()`)
    await page.until(`Boolean(document.getElementById('avoozl-settings-repo-0-base'))`)
    const save = `[...document.querySelectorAll('dialog[data-repository-edit] [data-modal-footer] button')].find((b) => b.textContent.trim() === 'Save')`
    await set('#avoozl-settings-repo-0-base', 'develop')
    await page.until(`!${save}.disabled`)
    await page.evaluate(`${save}.click()`)
    await page.until(`window.__writes.length === 1`)
    const [call] = await writes<{ github: { repositories: Record<string, { baseBranch: string }> }; expectedHash: string }>()
    assert.equal(call.operation, 'github.settings.update')
    assert.equal(call.input.github.repositories['acme/recipe-box'].baseBranch, 'develop')
    assert.equal(call.input.expectedHash, 'h1')
    assert.deepEqual(page.errors, [])
  })

  test(`Plugins act in place at ${width} px: no dialog, Disable persists`, { skip }, async () => {
    await openPage('Plugins', width)
    await page.until(`Boolean(document.querySelector('[data-plugins-layout]'))`)
    await page.until(`Boolean(document.querySelector('[data-plugins-layout] button'))`)
    assert.ok(await page.evaluate(clickText('[data-plugins-layout] button', 'Disable')), 'Disable')
    await page.until(`window.__writes.length === 1`)
    const [call] = await writes()
    assert.equal(call.operation, 'plugin.disable')
    assert.deepEqual([call.input.id, call.input.disabled], ['team-pack', true])
    await page.until(`[...document.querySelectorAll('[data-plugins-layout] button')].some((b) => b.textContent.trim() === 'Enable')`)
    assert.deepEqual(page.errors, [])
  })
}

// Run limits: one field per delivery setting, with SW8.1's default, min and
// max (stalled-workers stall-1.3), and Save sends all seven.
const RUN_LIMITS = {
  timeboxMinutes: [240, 1, 10080],
  continueMinutes: [2, 1, 1440],
  continueMaxMinutes: [30, 1, 1440],
  continueAttempts: [3, 0, 10],
  stallMinutes: [30, 5, 1440],
  waitMaxHours: [72, 1, 720],
  quotaRetryMinutes: [60, 5, 1440],
} as const

test('Autopilot Run limits edits the time box and the six recovery settings', { skip }, async () => {
  await openPage('Autopilot')
  await page.until(`Boolean(document.querySelector('[data-autopilot-limits] input'))`)
  const fields = await page.evaluate<Record<string, { value: string; min: string; max: string; raw: string }>>(
    `Object.fromEntries([...document.querySelectorAll('[data-autopilot-limits] input')].map((el) => [el.id.replace('avoozl-limit-', ''), { value: el.value, min: el.min, max: el.max, raw: el.closest('[data-autopilot-limits] > *')?.querySelector('[data-raw-key]')?.textContent ?? '' }]))`,
  )
  assert.deepEqual(
    fields,
    Object.fromEntries(Object.entries(RUN_LIMITS).map(([key, [value, min, max]]) => [key, { value: String(value), min: String(min), max: String(max), raw: `delivery.${key}` }])),
  )
  await set('#avoozl-limit-continueMinutes', '4')
  await set('#avoozl-limit-quotaRetryMinutes', '90')
  await page.until(`Boolean(document.querySelector('[data-save-footer] [data-save]:not([disabled])'))`)
  await press('Save')
  await page.until(`window.__writes.length === 1`)
  const [call] = await writes<{ delivery: Record<string, number>; expectedHash: string }>()
  assert.equal(call.operation, 'delivery.settings.update')
  assert.deepEqual(call.input.delivery, {
    ...Object.fromEntries(Object.entries(RUN_LIMITS).map(([key, [value]]) => [key, value])),
    continueMinutes: 4,
    quotaRetryMinutes: 90,
  })
  await page.until(`document.querySelector('#avoozl-limit-continueMinutes').value === '4' && !document.querySelector('[data-save-footer] [data-save]')`)
  assert.deepEqual(page.errors, [])
})
