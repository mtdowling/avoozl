// Selecting a workspace while Settings > Workspaces is open must not let the
// view's stale local selection overwrite the page's selected workspace.
import assert from 'node:assert/strict'
import test from 'node:test'
import { findChrome, type Harness, type Page } from './browser/chrome.ts'
import { withChrome } from './browser/harness-page.ts'

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the workspace selection test'
let harness: Harness, page: Page
withChrome(chrome, (got) => ({ harness, page } = got))

const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
const wait = (ms = 400) => page.evaluate(`new Promise((resolve) => setTimeout(resolve, ${ms}))`)

test('a workspace selected from the page switcher remains selected in Settings', { skip }, async () => {
  await page.open(harness.url({ page: 'app', long: '1' }), { width: 1280, height: 800 })
  await page.until(`Boolean(document.querySelector('[data-left-nav]'))`)

  await click('[data-left-nav] [data-nav-group="settings"]')
  await page.until(`Boolean(document.querySelector('[data-left-nav] [data-nav-item="settings/workspaces"]'))`)
  await click('[data-left-nav] [data-nav-item="settings/workspaces"]')
  await page.until(`Boolean(document.querySelector('[data-edit-workspace="w2"]'))`)

  await click('[data-left-nav] [data-workspace-pill]')
  await page.until(`Boolean(document.querySelector('[data-workspace-option="w2"]'))`)
  await click('[data-workspace-option="w2"]')
  await wait()

  const state = await page.evaluate<{ pill: string | null; saved: string | null; row: string | null }>(`(() => {
    const edit = document.querySelector('[data-edit-workspace="w2"]')
    return {
      pill: document.querySelector('[data-workspace-pill]')?.getAttribute('data-workspace-id') ?? null,
      saved: JSON.parse(localStorage.getItem('avoozl.page') ?? 'null')?.workspaceId ?? null,
      row: edit?.closest('[data-list-item]')?.querySelector('[aria-pressed]')?.getAttribute('aria-pressed') ?? null,
    }
  })()`)

  assert.deepEqual(state, { pill: 'w2', saved: 'w2', row: 'true' })
  assert.deepEqual(page.errors, [])
  assert.deepEqual(page.consoleErrors, [])
})
