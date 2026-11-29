/**
 * Headless Chromium through Playwright, an optional peer dependency of `@ouaf/cli`: `ouaf preview` renders filters in
 * it, `ouaf validate` compiles shaders with its WebGL2 (the same ANGLE / SwiftShader compiler for both).
 */
import type { Browser } from 'playwright'

/**
 * Chromium flags. Software WebGL (SwiftShader) whatever the machine has: the same rendering everywhere this
 * Chromium build runs, the condition of pixel-identical screenshots. Fixed scale factor and color profile.
 */
export const CHROMIUM_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--force-device-scale-factor=1',
  '--force-color-profile=srgb',
  '--autoplay-policy=no-user-gesture-required',
]

/** Chromium cannot be started (Playwright or its browser missing), or the command's inputs are unusable. */
export class BrowserSetupError extends Error {
  hint: string | undefined
  constructor(message: string, hint?: string) {
    super(message)
    this.hint = hint
  }
}

type Chromium = typeof import('playwright').chromium

/** Loads Playwright's Chromium (`playwright` or `playwright-core`); `command` names who needs it in the error. */
export async function loadChromium(command: string): Promise<Chromium> {
  for (const name of ['playwright', 'playwright-core']) {
    try {
      return ((await import(name)) as typeof import('playwright')).chromium
    } catch {}
  }
  throw new BrowserSetupError(
    `${command} needs Playwright, which is not installed.`,
    'Install it next to @ouaf/cli, with its Chromium: npm install --save-dev playwright && npx playwright install chromium',
  )
}

/** How `launchChromium` uses Chromium's sandbox: `auto` (the default), `require` or `off` (#226). */
export const SANDBOX_ENV = 'OUAF_CHROMIUM_SANDBOX'
export type SandboxMode = 'auto' | 'require' | 'off'

/** The sandbox mode set by `OUAF_CHROMIUM_SANDBOX`. Throws `BrowserSetupError` for another value. */
export function sandboxMode(value = process.env[SANDBOX_ENV]): SandboxMode {
  if (value === undefined || value === '' || value === 'auto') return 'auto'
  if (value === 'require' || value === 'off') return value
  throw new BrowserSetupError(`${SANDBOX_ENV}="${value}" is not a sandbox mode.`, 'Set it to auto (the default), require or off.')
}

/** What Chromium prints when its sandbox cannot start (Linux: no user namespaces, and no setuid helper). */
const SANDBOX_FAILED = /sandboxing failed|no usable sandbox/i

/** How to give Chromium its sandbox where it cannot start. */
export const SANDBOX_HINT = 'On Linux, Chromium\'s sandbox needs unprivileged user namespaces: Ubuntu 23.10 and later ' +
  'restrict them (sysctl kernel.apparmor_restrict_unprivileged_userns=0, or an AppArmor profile that allows them for ' +
  'Playwright\'s Chromium), and Docker\'s default seccomp profile blocks them (run the container with Playwright\'s ' +
  'seccomp profile, or --security-opt seccomp=unconfined). See SECURITY.md, "The tools".'

let warned = false

export interface LaunchOptions {
  /** The sandbox mode; default: `OUAF_CHROMIUM_SANDBOX`. */
  sandbox?: SandboxMode
  /** Where the warning of a launch without the sandbox goes; default: stderr, once per process. */
  warn?: (message: string) => void
}

/**
 * Starts headless Chromium with `CHROMIUM_ARGS`, in its sandbox: it renders and compiles the content of filters, which
 * is untrusted, and the sandbox is the browser's OS layer under the engine's own (#226). Where the sandbox cannot start
 * (most Linux systems without an admin change, containers), mode `auto` starts Chromium without it and warns, `require`
 * fails, and `off` does not try. Throws `BrowserSetupError` when the browser is not installed or does not start.
 */
export async function launchChromium(chromium: Chromium, options: LaunchOptions = {}): Promise<Browser> {
  const mode = options.sandbox ?? sandboxMode()
  const launch = (sandbox: boolean) => chromium.launch({ headless: true, args: CHROMIUM_ARGS, chromiumSandbox: sandbox })
  try {
    if (mode === 'off') return await launch(false)
    try {
      return await launch(true)
    } catch (e) {
      if (!SANDBOX_FAILED.test((e as Error).message)) throw e
      if (mode === 'require') {
        throw new BrowserSetupError(`Chromium cannot start its sandbox here, and ${SANDBOX_ENV}=require.`, SANDBOX_HINT)
      }
      const warn = options.warn ?? ((message: string) => {
        if (warned) return
        warned = true
        process.stderr.write(`${message}\n`)
      })
      warn(`Warning: Chromium cannot start its sandbox here, so it runs without it: the filter's shaders, scripts and media ` +
        `lose the browser's OS sandbox (the engine's own sandbox still applies). Set ${SANDBOX_ENV}=require to fail ` +
        `instead, or ${SANDBOX_ENV}=off to not try. ${SANDBOX_HINT}`)
      return await launch(false)
    }
  } catch (e) {
    if (e instanceof BrowserSetupError) throw e
    const message = (e as Error).message
    if (/Executable doesn't exist|browserType\.launch: .*(install|not found)/i.test(message)) {
      const hint = 'Run: npx playwright install chromium (add --with-deps on Linux if system libraries are missing)'
      throw new BrowserSetupError('Playwright\'s Chromium is not installed.', hint)
    }
    throw new BrowserSetupError(`Cannot start Chromium: ${message.split('\n')[0]}`)
  }
}
