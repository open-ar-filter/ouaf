import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserSetupError, CHROMIUM_ARGS, launchChromium, SANDBOX_ENV, sandboxMode, type LaunchOptions } from '../src/browser.ts'

/** What Playwright 1.65 throws when Chromium's sandbox cannot start (Linux without user namespaces). */
const SANDBOX_FAILURE = 'browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n\nChromium sandboxing failed!\n' +
  '================================\nTo avoid the sandboxing issue, do either of the following:'

/** A Playwright `chromium` whose launch fails with `errors` in turn, then succeeds; it records the options. */
function fakeChromium(...errors: string[]) {
  const launches: Array<{ chromiumSandbox?: boolean }> = []
  const browser = { close: async () => {} }
  const chromium = {
    launch: async (options: { chromiumSandbox?: boolean }) => {
      launches.push(options)
      const error = errors.shift()
      if (error) throw new Error(error)
      return browser
    },
  }
  type Chromium = Parameters<typeof launchChromium>[0]
  return { launches, browser, launch: (options?: LaunchOptions) => launchChromium(chromium as unknown as Chromium, options) }
}

describe('launchChromium: the sandbox (#226)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('starts Chromium in its sandbox, with the software WebGL flags', async () => {
    const fake = fakeChromium()
    const warn = vi.fn()
    expect(await fake.launch({ warn })).toBe(fake.browser)
    expect(fake.launches).toEqual([{ headless: true, args: CHROMIUM_ARGS, chromiumSandbox: true }])
    expect(warn).not.toHaveBeenCalled()
  })

  it('auto: where the sandbox cannot start, starts without it and warns', async () => {
    const fake = fakeChromium(SANDBOX_FAILURE)
    const warn = vi.fn()
    expect(await fake.launch({ sandbox: 'auto', warn })).toBe(fake.browser)
    expect(fake.launches.map((o) => o.chromiumSandbox)).toEqual([true, false])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/^Warning: Chromium cannot start its sandbox here, so it runs without it/)
    expect(warn.mock.calls[0]![0]).toContain(`${SANDBOX_ENV}=require`)
    expect(warn.mock.calls[0]![0]).toContain('apparmor_restrict_unprivileged_userns')
  })

  it('auto: warns on stderr once per process by default', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await fakeChromium(SANDBOX_FAILURE).launch({ sandbox: 'auto' })
      await fakeChromium(SANDBOX_FAILURE).launch({ sandbox: 'auto' })
      expect(stderr).toHaveBeenCalledTimes(1)
      expect(String(stderr.mock.calls[0]![0])).toMatch(/^Warning: Chromium cannot start its sandbox/)
    } finally {
      stderr.mockRestore()
    }
  })

  it('require: fails with how to give Chromium its sandbox', async () => {
    const fake = fakeChromium(SANDBOX_FAILURE)
    const err = await fake.launch({ sandbox: 'require' }).catch((e: unknown) => e) as BrowserSetupError
    expect(err).toBeInstanceOf(BrowserSetupError)
    expect(err.message).toBe(`Chromium cannot start its sandbox here, and ${SANDBOX_ENV}=require.`)
    expect(err.hint).toMatch(/user namespaces/)
    expect(fake.launches).toHaveLength(1)
  })

  it('off: starts without the sandbox, without trying it or warning', async () => {
    const fake = fakeChromium()
    const warn = vi.fn()
    await fake.launch({ sandbox: 'off', warn })
    expect(fake.launches.map((o) => o.chromiumSandbox)).toEqual([false])
    expect(warn).not.toHaveBeenCalled()
  })

  it('another launch failure is not taken for the sandbox: no second launch', async () => {
    const fake = fakeChromium('browserType.launch: Executable doesn\'t exist at /x/chrome')
    const err = await fake.launch({ sandbox: 'auto', warn: vi.fn() }).catch((e: unknown) => e) as BrowserSetupError
    expect(err.message).toBe('Playwright\'s Chromium is not installed.')
    expect(fake.launches).toHaveLength(1)
    // Nor is a failure of the launch without the sandbox.
    const twice = fakeChromium(SANDBOX_FAILURE, 'browserType.launch: crashed')
    const err2 = await twice.launch({ sandbox: 'auto', warn: vi.fn() }).catch((e: unknown) => e) as BrowserSetupError
    expect(err2.message).toBe('Cannot start Chromium: browserType.launch: crashed')
  })

  it('the mode comes from OUAF_CHROMIUM_SANDBOX: auto by default, anything else is a setup error', async () => {
    expect(sandboxMode(undefined)).toBe('auto')
    expect(sandboxMode('')).toBe('auto')
    expect(sandboxMode('require')).toBe('require')
    expect(sandboxMode('off')).toBe('off')
    expect(() => sandboxMode('yes')).toThrow(`${SANDBOX_ENV}="yes" is not a sandbox mode.`)
    vi.stubEnv(SANDBOX_ENV, 'off')
    const fake = fakeChromium()
    await fake.launch()
    expect(fake.launches.map((o) => o.chromiumSandbox)).toEqual([false])
  })
})
