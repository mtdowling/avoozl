#!/usr/bin/env node
// Screenshots of feedback (pf-4.2) on the demo sample, desktop 1280 and
// phone 390, light and dark:
//   spec-<width>-<theme>.png   Recipe import's Spec issue comments card
//   task-<width>-<theme>.png   its task drawer's Feedback box
//
//   AVOOZL_HOST_CSS=<host css> node test/browser/feedback-shots.ts <out dir>
import fs from 'node:fs'
import path from 'node:path'
import { buildHarness, shotCss } from './build.ts'
import { findChrome, launch } from './chrome.ts'
import { demoReplies, demoScript } from './demo-replies.ts'
import { demoHelpers } from './shots.ts'

const [out] = process.argv.slice(2)
if (!out) {
  console.error('Usage: feedback-shots.ts <out dir>')
  process.exit(2)
}
const chrome = findChrome()
if (!chrome) {
  console.error('No Chrome found; set AVOOZL_CHROME.')
  process.exit(1)
}
fs.mkdirSync(out, { recursive: true })
const browser = await launch(chrome)
const harness = await buildHarness({
  hostCss: await shotCss(),
  scripts: { 'demo.js': demoScript(await demoReplies({ plan: { id: 'recipe-import', with: {} } })) },
})
try {
  const page = await browser.page()
  const { wait, click, button, openDemoSpecs } = demoHelpers(page)
  const show = (selector: string) => page.evaluate(`(() => { document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'start' }); return true })()`)
  for (const width of [1280, 390])
    for (const theme of ['light', 'dark']) {
      await openDemoSpecs(harness.url({ page: 'demo', theme }), width, theme === 'dark')
      await click(button('Recipe import', `document.querySelector('[data-plans-list]')`))
      await page.until(`Boolean(document.querySelector('#avoozl-spec-feedback [data-feedback]'))`)
      await wait(600)
      await show('#avoozl-spec-feedback')
      await wait(300)
      await page.screenshot(path.join(out, `spec-${width}-${theme}.png`))
      await click(`[...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === 'Tasks')`)
      await page.until(`Boolean(document.querySelector('[data-phase-task="recipe-import.2.1"] button'))`)
      await click(`document.querySelector('[data-phase-task="recipe-import.2.1"] button')`)
      await page.until(`Boolean(document.querySelector('[role="dialog"] [data-feedback]'))`)
      await wait(600)
      await show('[role="dialog"] [data-feedback]')
      await wait(300)
      await page.screenshot(path.join(out, `task-${width}-${theme}.png`))
    }
  if (page.errors.length) console.error(page.errors.join('\n'))
} finally {
  await browser.close()
  harness.remove()
}
