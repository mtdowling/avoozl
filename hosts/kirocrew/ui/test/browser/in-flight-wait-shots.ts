#!/usr/bin/env node
// Full-app screenshots of In flight with a waiting and a held task (task
// stall-5.5) on fake data (harness ?page=app&wait=1), desktop (1280) and
// phone (320), light and dark: <out>/in-flight-wait-<width>-<theme>.png.
//
//   node test/browser/in-flight-wait-shots.ts <out dir>
import path from 'node:path'
import { startShots } from './shots.ts'
import { inFlight } from './in-flight-nav.ts'

const { out, harness, browser } = await startShots('in-flight-wait-shots.ts <out dir>')
try {
  const page = await browser.page()
  for (const width of [1280, 320])
    for (const theme of ['light', 'dark']) {
      await page.open(harness.url({ page: 'app', wait: '1', theme }), { width, height: width > 400 ? 900 : 844, dark: theme === 'dark' })
      await inFlight(page)
      await page.until(`document.querySelectorAll('[data-in-flight-row]').length === 2`, 30000)
      await page.evaluate('new Promise((r) => setTimeout(r, 600))')
      const file = path.join(out, `in-flight-wait-${width}-${theme}.png`)
      await page.screenshot(file)
      console.log(file)
    }
} finally {
  await browser.close()
  harness.remove()
}
