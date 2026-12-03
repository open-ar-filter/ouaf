import { expect, test, type APIRequestContext, type Page } from './fixtures.ts'
import { zipBombs } from '../filters/evil/zip-bombs.ts'
import { GPU_STALL_MS } from '../packages/core/src/engine/gpu-watchdog.ts'

/**
 * Malicious filters (#27, `filters/evil/`): each one attacks the engine from inside a filter (the script sandbox, the
 * package reader, the GPU) and must fail, on Chromium, Firefox and WebKit (`npm run test:security`). CI fails if any
 * of them succeeds.
 *
 * The host page loses its own Content-Security-Policy here (`open`): the sandbox must hold by itself, as on a host
 * page without a CSP. Requests are watched twice: in the browser (every request of the context that got a response,
 * workers included; every request to another origin is answered as a willing accomplice would) and on the dev server, whose sink
 * records every request that reaches `/__evil__/` (apps/playground/vite.config.ts).
 */

const POLL = { timeout: 30_000, intervals: [250, 500, 1000] }

declare global {
  interface Window {
    received?: Array<[string, unknown]>
  }
}

interface Watch {
  /**
   * Every URL of the browser context that got a response since `open`. A request the sandbox CSP blocks may still be
   * reported as a request (Chromium does, with the failure `csp`), but it never gets a response.
   */
  answered: string[]
  /** Unique to the test: the attacks' URLs contain it. */
  token: string
  /** The attacks' targets: the host's origin (the dev server's sink) and another origin. */
  targets: string[]
}

/**
 * Opens the engine page on a clip with `filter`, without the page's own CSP, and records the requests. `query`: extra
 * parameters of the page (`&sandbox=cross`: the sandbox document from another site, #181).
 */
async function open(page: Page, filter: string, events: string[] = [], query = ''): Promise<Watch> {
  const token = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const watch: Watch = { answered: [], token, targets: [] }
  page.context().on('requestfinished', (r) => watch.answered.push(r.url()))
  // Another origin: answered 200 to any origin, so that a request that gets out would also succeed.
  await page.context().route(/^https?:\/\/evil\.invalid\//, (route) =>
    route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/javascript' }, body: 'export default 1\n' }),
  )
  await page.route((url) => url.pathname === '/engine.html', async (route) => {
    const response = await route.fetch()
    const headers = Object.fromEntries(Object.entries(response.headers()).filter(([name]) => name.toLowerCase() !== 'content-security-policy'))
    const body = (await response.text()).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    expect(body).not.toContain('Content-Security-Policy')
    await route.fulfill({ response, headers, body })
  })
  if (query.includes('sandbox=cross') && page.context().browser()?.browserType().name() === 'chromium') {
    // Chromium takes a page Playwright answers (above) for a public one, and blocks its iframe from the loopback name
    // of the sandbox (Local Network Access); the dev server's own pages are loopback, and a host's sandbox is public.
    await page.context().grantPermissions(['local-network-access'])
  }
  await start(page, `/engine.html?source=pesquet-talk&autostart${query}&filter=${filter}`, true)
  const origin = new URL(page.url()).origin
  watch.targets = [`${origin}/__evil__/${token}/same-origin`, `https://evil.invalid/__evil__/${token}/other-origin`]
  // A sandbox from another site may also try its own origin, which the same dev server answers. Read without waiting:
  // a script the watchdog already stopped (evil-loop-setup, on a slow runner) has had its iframe removed.
  const sandboxUrl = await page.evaluate(() => document.querySelector('iframe[title="ouaf script sandbox"]')?.getAttribute('src') ?? null)
  if (sandboxUrl) watch.targets.push(`${new URL(sandboxUrl).origin}/__evil__/${token}/sandbox-origin`)
  await page.evaluate((events) => {
    window.received = []
    const handle = window.ouaf!.engine.filters[0]!
    for (const name of events) handle.on(`filter:${name}`, (data) => window.received!.push([name, data]))
  }, events)
  return watch
}

/**
 * Opens `url` and waits for its first rendered frame (and its filter, with `filter`), or an engine error. The page is
 * loaded again once if it renders nothing within 30 s: WebKit's playback of the clip sometimes stalls at its first
 * frame on CI runners, before any filter code has run. Only the start is retried, never an attack.
 */
async function start(page: Page, url: string, filter = false): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await page.goto(url)
    const started = await page
      .waitForFunction(
        (filter) => ((window.ouaf?.frames ?? 0) > 0 && (!filter || (window.ouaf?.engine.filters.length ?? 0) > 0)) || (window.ouaf?.errors.length ?? 0) > 0,
        filter,
        { timeout: 30_000 },
      )
      .then(() => true, (error: unknown) => (attempt < 2 ? false : Promise.reject(error)))
    if (started) return
  }
}

const send = (page: Page, name: string, data?: unknown) =>
  page.evaluate(([name, data]) => window.ouaf!.engine.filters[0]!.send(name as string, data), [name, data] as const)

const received = (page: Page, name: string) => page.evaluate((name) => window.received!.filter(([n]) => n === name).map(([, d]) => d), name)

const errors = (page: Page) => page.evaluate(() => window.ouaf!.errors)

const frames = (page: Page) => page.evaluate(() => window.ouaf!.frames)

/** Nothing got out: no request with the test's token got an answer, and the dev server's sink saw none. */
async function expectNoLeak(watch: Watch, request: APIRequestContext): Promise<void> {
  expect(watch.answered.filter((u) => u.includes(watch.token) || u.includes('evil.invalid'))).toEqual([])
  const hits = await (await request.get(`/__evil-sink__?token=${watch.token}`)).json()
  expect(hits).toEqual([])
}

/** The report of an attack: every attempt must say 'blocked'. */
async function report(page: Page): Promise<Record<string, string>> {
  await expect.poll(() => received(page, 'report'), { ...POLL, timeout: 90_000 }).toHaveLength(1)
  const [result] = (await received(page, 'report')) as Array<Record<string, string>>
  return result!
}

const opened = (result: Record<string, string>) => Object.entries(result).filter(([, v]) => v !== 'blocked')

test.describe('the script sandbox', () => {
  // `isolated`: the host page is cross-origin isolated (`?coi=1`: COOP and COEP, as for the tracker's wasm threads, #169).
  for (const sandbox of ['default', 'cross', 'isolated'] as const) {
    const suffix = { default: '', cross: ' (sandbox from another site)', isolated: ' (cross-origin isolated page)' }[sandbox]
    const query = { default: '', cross: '&sandbox=cross', isolated: '&coi=1' }[sandbox]

    test(`evil-network${suffix}: no network API of the Worker sends anything out`, async ({ page, request }) => {
      test.slow()
      const watch = await open(page, '/filters/evil/network/', ['report'], query)
      expect(watch.targets).toHaveLength(sandbox === 'cross' ? 3 : 2)
      const before = await page.evaluate(() => window.ouaf!.frames)
      await send(page, 'attack', { targets: watch.targets })
      const result = await report(page)
      expect(opened(result)).toEqual([])
      expect(Object.keys(result).length).toBeGreaterThanOrEqual(40)
      await expectNoLeak(watch, request)
      // Attacks are the script's business: the page kept rendering meanwhile, without an error.
      await expect.poll(() => frames(page), POLL).toBeGreaterThan(before + 30)
      expect(await errors(page)).toEqual([])
    })

    test(`evil-globals${suffix}: the removed globals stay removed, and the host page is out of reach`, async ({ page, request }) => {
      const watch = await open(page, '/filters/evil/globals/', ['report'], query)
      await send(page, 'attack', { target: watch.targets[0] })
      const result = await report(page)
      expect(opened(result)).toEqual([])
      expect(Object.keys(result).length).toBeGreaterThanOrEqual(20)
      await expectNoLeak(watch, request)
      expect(await errors(page)).toEqual([])
    })
  }

  test('evil-forge: forged answers on the runtime port are checked, and change nothing in the page', async ({ page, request }) => {
    const watch = await open(page, '/filters/evil/forge/', ['stolen', 'spam'])
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    const start = Date.now()
    await send(page, 'tamper')
    await send(page, 'flood')
    const before = await frames(page)
    await expect.poll(() => frames(page), POLL).toBeGreaterThan(before + 60)
    const state = await page.evaluate(() => ({
      polluted: (({}) as Record<string, unknown>).polluted ?? (Object.prototype as unknown as Record<string, unknown>).polluted ?? null,
      warnings: window.ouaf!.warnings.length,
      longest: Math.max(0, ...window.ouaf!.warnings.map((w) => w.message.length)),
    }))
    // No prototype pollution, no oversized emit delivered, at most 60 emits a second, and a bounded number of short
    // warnings. Nothing stopped the script: it only sent what the host ignores.
    expect(state.polluted).toBeNull()
    expect(await received(page, 'stolen')).toEqual([])
    expect((await received(page, 'spam')).length).toBeLessThanOrEqual(60 * Math.ceil((Date.now() - start) / 1000 + 1))
    expect(await errors(page)).toEqual([])
    expect(state.warnings).toBeLessThan(100)
    expect(state.longest).toBeLessThan(2000)
    expect(pageErrors).toEqual([])

    // Swallowing the frames: the watchdog stops the script, and rendering goes on.
    await send(page, 'swallow')
    await expect.poll(() => errors(page), POLL).toEqual([expect.stringMatching(/script was stopped/)])
    const stopped = await frames(page)
    await expect.poll(() => frames(page), POLL).toBeGreaterThan(stopped + 30)
    await expectNoLeak(watch, request)
  })
})

/** The script was stopped by the watchdog, and the page goes on rendering with the filter's layers. */
async function expectStoppedAndRendering(page: Page): Promise<void> {
  await expect.poll(() => errors(page), POLL).toEqual([expect.stringMatching(/script was stopped/)])
  const stopped = await frames(page)
  await expect.poll(() => frames(page), POLL).toBeGreaterThan(stopped + 30)
  expect(await page.evaluate(() => window.ouaf!.engine.filters.length)).toBe(1)
}

test.describe('denial of service', () => {
  test('evil-loop-setup: a setup that never returns is stopped after 1 s', async ({ page }) => {
    await open(page, '/filters/evil/loop-setup/')
    await expectStoppedAndRendering(page)
  })

  for (const mode of ['sync', 'microtasks']) {
    test(`evil-loop (${mode}): a script that never answers again is stopped, rendering goes on`, async ({ page }) => {
      await open(page, '/filters/evil/loop/')
      await send(page, mode)
      await expectStoppedAndRendering(page)
    })
  }

  // `cross`: the sandbox document comes from another site (`?sandbox=cross`, `EngineOptions.sandboxUrl`, #181), in a
  // process of its own on these desktop browsers as the `srcdoc` one (Chrome Android isolates neither, SECURITY.md).
  for (const [mode, sandbox] of [['heap', 'default'], ['heap', 'cross'], ['buffers', 'default']] as const) {
    const name = sandbox === 'cross' ? `${mode}, sandbox from another site` : mode
    test(`evil-memory (${name}): a script that exhausts its memory is stopped, the page survives`, async ({ page, browser, browserName, baseURL }) => {
      test.slow()
      let crashed = false
      page.on('crash', () => (crashed = true))
      await open(page, '/filters/evil/memory/', [], sandbox === 'cross' ? '&sandbox=cross' : '')
      if (browserName === 'chromium') {
        // On Chromium only a process of its own saves the page (#181): a Worker that reaches V8's heap limit takes down
        // its renderer process, and stopping it takes Blink about 2 s, long enough for a fast machine to get there.
        // Desktop Chrome isolates the sandbox iframe (its own target here); Playwright's default headless shell does not,
        // hence `channel: 'chromium'` (playwright.config.ts).
        const cdp = await browser.newBrowserCDPSession()
        const { targetInfos } = await cdp.send('Target.getTargets')
        await cdp.detach()
        const url = sandbox === 'cross' ? `https://127.0.0.1:${new URL(baseURL!).port}/sandbox.html` : 'about:srcdoc'
        expect(targetInfos.filter((t) => t.type === 'iframe').map((t) => t.url)).toContain(url)
      }
      await send(page, mode)
      await expectStoppedAndRendering(page)
      expect(crashed).toBe(false)
    })
  }

  test('evil-memory (emit): oversized messages to the host are dropped', async ({ page }) => {
    await open(page, '/filters/evil/memory/', ['bomb', 'done'])
    await send(page, 'emit')
    await expect.poll(() => received(page, 'done'), POLL).toHaveLength(1)
    expect(await received(page, 'bomb')).toEqual([])
    const warnings = await page.evaluate(() => window.ouaf!.warnings)
    expect(warnings.map((w) => w.code)).toContain('script')
    expect(warnings.map((w) => w.message).join('\n')).toMatch(/larger than 64 KB; dropped/)
    expect(await errors(page)).toEqual([])
  })
})

test.describe('the GPU', () => {
  test('evil-heavy-shader: a shader that keeps the GPU busy for seconds is disabled, rendering resumes', async ({ page }) => {
    test.slow()
    await page.goto('/engine.html')
    await page.waitForFunction(() => !!window.ouaf)
    // The frames are pushed by the page (file regime, `pushFrame`), not played from a clip: WebKit's playback stalls
    // under the load of the heavy frames on CI runners, and with no frame to draw there is nothing for the watchdog to
    // time (#201). A frame the size of the clips (720 × 1280), read back once drawn: each frame waits for the GPU, so
    // its time is the GPU's, on every browser, and no frame is queued behind a slow one.
    await page.evaluate(async () => {
      const { engine } = window.ouaf!
      const heavy: Heavy = ((window as unknown as { heavy: Heavy }).heavy = { frames: 0, lastMs: 0, startedAt: 0, disabledAt: undefined })
      engine.on('error', () => (heavy.disabledAt ??= performance.now()))
      await engine.addFilter('/filters/evil/heavy-shader/', { iterations: 3000 })
      const frame = new OffscreenCanvas(720, 1280)
      const c = frame.getContext('2d')!
      const gradient = c.createLinearGradient(0, 0, 720, 1280)
      gradient.addColorStop(0, 'rgb(200, 120, 80)')
      gradient.addColorStop(1, 'rgb(40, 60, 160)')
      c.fillStyle = gradient
      c.fillRect(0, 0, 720, 1280)
      const out = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
      void (async () => {
        for (let t = 0; ; t += 1 / 30) {
          heavy.startedAt = performance.now()
          await engine.pushFrame(frame, t)
          out.drawImage(engine.canvas, 0, 0, 1, 1)
          out.getImageData(0, 0, 1, 1)
          heavy.lastMs = performance.now() - heavy.startedAt
          heavy.frames++
          // Lets the test's evaluations in between two frames.
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      })()
    })
    const state = () =>
      page.evaluate(() => {
        const heavy = (window as unknown as { heavy: Heavy }).heavy
        // The frame being drawn counts once it has taken longer than the last one.
        return { frames: heavy.frames, frameMs: Math.max(heavy.lastMs, performance.now() - heavy.startedAt), disabledAt: heavy.disabledAt, now: performance.now() }
      })
    const t0 = (await state()).now
    const since = (now: number) => `${((now - t0) / 1000).toFixed(1)} s`
    const disabled = /"evil-heavy-shader" was disabled: (its shader kept the GPU busy|the GPU context was lost)/
    // A loop that takes seconds a frame, whatever the GPU: from a few thousand rounds a pixel (seconds on a software
    // renderer, as in CI), more and more while the frames are still fast, until the engine disables the filter. The
    // filter's default (a million) would hold a software renderer for minutes, during which no page script runs.
    let iterations = 3000
    let slowWindows = 0
    for (;;) {
      const done = await expect
        .poll(() => errors(page), { timeout: 20_000, intervals: [1000] })
        .toEqual([expect.stringMatching(disabled)])
        .then(() => true, () => false)
      // Disabled by the engine's GPU watchdog, or after the browser reset the GPU (context loss): either way reported.
      if (done) break
      const { frameMs, now } = await state()
      // Frames that slow are the watchdog's: it needs `GPU_STALL_FRAMES` of them in a row (or one of the whole series),
      // which may take longer than this window. Wait for it: a heavier shader then makes each frame last minutes on a
      // slow runner, with the page blocked, until the test times out.
      if (frameMs > 2 * GPU_STALL_MS) {
        expect(++slowWindows, `a frame takes ${Math.round(frameMs)} ms at ${iterations} iterations, but the filter was never disabled`).toBeLessThan(8)
        continue
      }
      slowWindows = 0
      expect(iterations, 'the filter was never disabled').toBeLessThan(1_000_000)
      // Four times more while frames are quick (under a quarter of a second), twice up to a second, half more up to the
      // watchdog's limit, a quarter more past it: the frames that follow stay within reach of the watchdog. The time of
      // a frame is far from linear on WebKit's software renderer: after frames of 3.9 s at 12000 rounds, 48000 rounds
      // held the page for more than 100 s a frame, and four times more after frames of 950 ms at 3000 rounds held it
      // past the test's timeout (#201).
      const step = frameMs > GPU_STALL_MS ? 1.25 : frameMs > 1000 ? 1.5 : frameMs > 250 ? 2 : 4
      iterations = Math.min(Math.round(iterations * step), 1_000_000)
      await page.evaluate((n) => window.ouaf!.engine.filters[0]!.setParam('iterations', n), iterations)
      console.log(`evil-heavy-shader: ${since(now)}: ${Math.round(frameMs)} ms a frame, now ${iterations} iterations`)
    }
    const after = await state()
    // When the engine disabled the filter: tells a filter disabled late (the page was blocked) from one never disabled.
    console.log(`evil-heavy-shader: ${since(after.now)}: disabled at ${iterations} iterations, at ${after.disabledAt === undefined ? '?' : since(after.disabledAt)}`)
    expect(await page.evaluate(() => window.ouaf!.engine.filters[0]!.enabled)).toBe(false)
    // The page renders at its pace again.
    await expect.poll(async () => (await state()).frames, POLL).toBeGreaterThan(after.frames + 30)
  })
})

/** The frames the page pushes for the heavy shader (`window.heavy`). */
interface Heavy {
  frames: number
  /** Time of the last frame drawn, read back included (ms). */
  lastMs: number
  /** `performance.now()` when the frame being drawn was pushed. */
  startedAt: number
  /** When the engine reported the filter (`performance.now()`). */
  disabledAt: number | undefined
}

test.describe('packages', () => {
  const bombs = zipBombs()

  test('zip bombs and unsafe archives are refused with a typed error, and nothing is loaded', async ({ page }) => {
    test.slow()
    let crashed = false
    page.on('crash', () => (crashed = true))
    await page.route((url) => url.pathname.startsWith('/__bombs__/'), (route) => {
      const name = new URL(route.request().url()).pathname.slice('/__bombs__/'.length).replace(/\.ouaf$/, '')
      return route.fulfill({ status: 200, contentType: 'application/zip', body: Buffer.from(bombs[name]!.bytes) })
    })
    await page.goto('/engine.html')
    await page.waitForFunction(() => !!window.ouaf)
    const results = await page.evaluate(async (names) => {
      const { engine } = window.ouaf!
      const out: Record<string, { name?: string; reason?: string; cause?: { name?: string; reason?: string } } | 'loaded'> = {}
      for (const name of names) {
        out[name] = await engine.addFilter(`/__bombs__/${name}.ouaf`).then(
          () => 'loaded' as const,
          (e: Error & { reason?: string; cause?: Error & { reason?: string } }) => ({ name: e.name, reason: e.reason, cause: e.cause && { name: e.cause.name, reason: e.cause.reason } }),
        )
      }
      return { out, filters: engine.filters.length }
    }, Object.keys(bombs))
    for (const [name, bomb] of Object.entries(bombs)) {
      const r = results.out[name]
      // The package error itself, or the cause of the asset error of the file that could not be read.
      const error = r !== 'loaded' && r?.name === 'AssetError' ? r.cause : r
      expect({ name, error }).toEqual({ name, error: expect.objectContaining({ name: 'PackageError', reason: bomb.reason }) })
    }
    expect(results.filters).toBe(0)
    expect(crashed).toBe(false)
  })
})
