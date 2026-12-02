#!/usr/bin/env node
// Screenshots of an epic's Next line (avoozl-delivery R6.7): the Graph drilled
// into the First epic, with a wait, a decision and an action, desktop 1280 and
// phone 390, light and dark, as <out>/next-<kind>-<width>-<theme>.png.
//
//   node test/browser/epic-next-shots.ts <out dir>
//
// AVOOZL_CHROME names the browser; AVOOZL_HOST_CSS the host's stylesheet.
import { saveShot, startShots } from './shots.ts'

const { out, harness, browser } = await startShots('epic-next-shots.ts <out dir>')
try {
  const page = await browser.page()
  for (const kind of ['wait', 'decision', 'action'])
    for (const theme of ['light', 'dark'])
      for (const width of [1280, 390]) {
        await page.open(harness.url({ page: 'app', theme, epicnext: kind }), { width, height: 900, dark: theme === 'dark' })
        await page.until(`Boolean(document.querySelector('[data-shell]'))`)
        if (width < 768) await page.evaluate(`document.querySelector('[data-top-rail-bar]')?.click()`)
        await page.until(`Boolean(document.querySelector('[data-nav-group="graph"]'))`)
        await page.evaluate(`document.querySelector('[data-nav-group="graph"]').click()`)
        await page.evaluate('new Promise((r) => setTimeout(r, 300))')
        // A phone's menu stays open after the pick: close it.
        if (width < 768) await page.evaluate(`if (document.querySelector('[data-top-rail-list]')) document.querySelector('[data-top-rail-bar]').click()`)
        // The Graph opens on Frontier; All tasks draws the epics.
        await page.until(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^all tasks$/i.test(x.textContent.trim())); b?.click(); return Boolean(b) })()`)
        await page.until(`Boolean(document.querySelector('[aria-label^="First epic,"]'))`)
        await page.evaluate(`document.querySelector('[aria-label^="First epic,"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
        await page.until(`Boolean(document.querySelector('[data-epic-next]'))`)
        await page.evaluate(`document.querySelector('[data-epic-next]').scrollIntoView({ block: 'center' })`)
        await page.evaluate('new Promise((r) => setTimeout(r, 400))')
        await saveShot(page, out, `next-${kind}`, width, theme)
        if (page.errors.length) throw Error(page.errors.join('\n'))
      }
} finally {
  await browser.close()
  harness.remove()
}
