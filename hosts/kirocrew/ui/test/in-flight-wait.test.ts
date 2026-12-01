// In flight for a task in a timed wait (stalled-workers §D10, task
// stall-5.5): in a real Chrome (harness ?page=app&wait=1) a waiting row and a
// held row, each with its state words and Wake now in place of a chat link.
// Skipped when no Chrome is found.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findChrome, type Harness, type Page } from './browser/chrome.ts'
import { withChrome } from './browser/harness-page.ts'
import { inFlight } from './browser/in-flight-nav.ts'

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the In flight browser test'
let harness: Harness, page: Page
withChrome(chrome, (got) => ({ harness, page } = got))

test('a waiting and a held row show their state and Wake now, which calls delivery.wake', { skip }, async () => {
  await page.open(harness.url({ page: 'app', wait: '1' }), { width: 1280, height: 900 })
  await inFlight(page)
  await page.until(`document.querySelectorAll('[data-in-flight-row]').length === 2`, 30000)
  const row = (state: string) => `document.querySelector('[data-worker-state="${state}"]').closest('[data-in-flight-row]')`
  assert.match(
    await page.evaluate(`${row('waiting')}.textContent`),
    /Waiting · 40 min.*Worker is waiting: Check the hardware rig result after 2 p\.m\. Resuming at .*, or when you press Wake now\./,
  )
  assert.match(await page.evaluate(`${row('wait-held')}.textContent`), /Waiting, held · 2\.5 h.*Wake-up was due at .*\. Held: Stop the line\./)
  // Wake now on both rows; no chat link, since no session is live.
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-wake-now]').length`), 2)
  assert.equal(await page.evaluate(`document.querySelectorAll('[data-attempt-link]').length`), 0)
  await page.evaluate(`${row('waiting')}.querySelector('[data-wake-now]').click()`)
  await page.until(`Boolean(${row('waiting')}.querySelector('[data-wake-state="woken"]'))`, 5000)
  assert.deepEqual(await page.evaluate('window.__woken'), ['m3'])
  assert.match(await page.evaluate(`${row('waiting')}.textContent`), /Wakes on the next tick/)
  await page.evaluate(`${row('wait-held')}.querySelector('[data-wake-now]').click()`)
  await page.until(`Boolean(${row('wait-held')}.querySelector('[data-wake-state="woken"]'))`, 5000)
  assert.match(await page.evaluate(`${row('wait-held')}.textContent`), /Woken; it starts when the hold ends/)
  assert.deepEqual(page.errors, [])
})
