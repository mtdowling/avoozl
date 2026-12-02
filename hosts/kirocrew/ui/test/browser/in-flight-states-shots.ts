#!/usr/bin/env node
// Screenshots of In flight with one row per worker state (task stall-4.1) on
// fake data (harness ?page=app&states=1), phone (320) and desktop (1280),
// light and dark: <out>/in-flight-states-<width>-<theme>.png.
//
//   node test/browser/in-flight-states-shots.ts <out dir>
import path from 'node:path'
import { inFlight } from './in-flight-nav.ts'
import { startShots } from './shots.ts'

const { out, harness, browser } = await startShots('in-flight-states-shots.ts <out dir>')
try {
  const page = await browser.page()
  for (const width of [320, 1280])
    for (const theme of ['light', 'dark']) {
      await page.open(harness.url({ page: 'app', states: '1', theme }), { width, height: width > 400 ? 1800 : 2600, dark: theme === 'dark' })
      await inFlight(page)
      await page.until(`document.querySelectorAll('[data-in-flight-row] [data-worker-state]').length === 11`, 30000)
      await page.evaluate('new Promise((r) => setTimeout(r, 600))')
      const file = path.join(out, `in-flight-states-${width}-${theme}.png`)
      await page.screenshot(file)
      console.log(file)
    }
} finally {
  await browser.close()
  harness.remove()
}
