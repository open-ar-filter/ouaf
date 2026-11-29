import { test as base, type Page } from '@playwright/test'
import { startCoverage } from './coverage/collect.ts'

export { expect } from '@playwright/test'
export type { APIRequestContext, Page } from '@playwright/test'

/**
 * Waits until the engine of `/engine.html` has rendered `count` more frames (`engine.snapshot()` resolves on the next
 * one), instead of a fixed time: to check that nothing happens after an action, whatever the machine's speed. The
 * source must be playing.
 */
export async function renderedFrames(page: Page, count = 3): Promise<void> {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) await window.ouaf!.engine.snapshot()
  }, count)
}

/**
 * The `test` of every spec: Playwright's, and with `OUAF_COVERAGE=1` each test's page also records the engine code it
 * runs (`npm run test:browser:coverage`, see `coverage/collect.ts`).
 */
export const test = process.env.OUAF_COVERAGE
  ? base.extend({
      page: async ({ page, browserName }, use, testInfo) => {
        // V8 coverage is read over the DevTools protocol, which only Chromium speaks.
        const stop = browserName === 'chromium' ? await startCoverage(page) : undefined
        await use(page)
        await stop?.(testInfo)
      },
    })
  : base
