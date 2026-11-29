/**
 * The one-time run of `filter.js` by `ouaf pack` (spec §3.1, §12.2): runs the bundle as a classic script, reads its
 * default export, and separates the manifest data (converted to JSON, with what JSON cannot hold reported by JSON
 * pointer) from the script functions.
 *
 * `filter.js` is code from the filter's author, who may not be the person packing it (#223). `packFolder` therefore runs
 * this module in a **Node process of its own** (`runIsolated` in `pack.ts`), started with Node's permission model and
 * nothing allowed but reading this file: no file system, no child process, no worker, no addon, no inspector, and on
 * Node 25 or later no network. The process gets an empty environment (no tokens or secrets of the shell or the CI), a
 * bounded heap, and is killed after a wall-clock delay. Inside it, the bundle runs in a `node:vm` context without Node
 * APIs, with a time limit that covers its promises too (`microtaskMode: 'afterEvaluate'`).
 *
 * Node documents its permission model as a seat belt, not a guarantee against malicious code: this lowers the risk of
 * packing a filter one did not write, it does not remove it (`SECURITY.md`).
 *
 * **Self-contained**: the process may read this file only, so it imports nothing but Node built-ins (type imports are
 * erased). Protocol: `{ code, entry }` as JSON on stdin, the `RunReply` as JSON on stdout.
 */
import { createContext, runInContext } from 'node:vm'
import type { PackageIssue } from './validate.ts'

/** Keys of the `filter.js` export that go to `script.js` (spec §12.2); every other key is manifest data. */
export const SCRIPT_KEYS = ['state', 'setup', 'update', 'on', 'draw'] as const
/** The one-time run of `filter.js` is stopped after this delay (ms). */
export const RUN_TIMEOUT_MS = 2000
/** Name of the default export's holder in the classic script (the bundle's `iife` output). */
export const GLOBAL = '__ouafFilter'
/** The argument that makes this file run as the child process (`runIsolated`). */
export const CHILD_FLAG = '--ouaf-pack-run'

/** Issues found before validation, about the source folder. */
export interface Problems {
  entry: string
  errors: PackageIssue[]
  warnings: PackageIssue[]
}

export const issue = (severity: 'error' | 'warning', code: string, file: string, path: string, message: string, hint?: string, line?: number, column?: number): PackageIssue => ({
  severity, code, file, path, message, ...(hint ? { hint } : {}), ...(line !== undefined ? { line } : {}), ...(column !== undefined ? { column } : {}),
})

export const pointer = (parent: string, key: string | number) => `${parent}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`

/** What the run is given. */
export interface RunRequest {
  /** The bundle as a classic script, which sets `GLOBAL` to the module namespace. */
  code: string
  /** `filter.ts` / `filter.js`, for messages. */
  entry: string
}

/** What the run answers: the manifest data (with `ouaf` and `script` filled in) when the export could be read. */
export interface RunReply {
  manifest?: Record<string, unknown>
  errors: PackageIssue[]
  warnings: PackageIssue[]
}

/** Runs the bundle and splits its default export (see the header). Never throws for what the author wrote. */
export function runFilter(request: RunRequest): RunReply {
  const p: Problems = { entry: request.entry, errors: [], warnings: [] }
  const def = evaluate(request.code, p)
  const manifest = def === undefined ? undefined : split(def, p)
  return { ...(manifest ? { manifest } : {}), errors: p.errors, warnings: p.warnings }
}

/** Runs the bundle once, without Node APIs, and returns its default export. */
function evaluate(code: string, p: Problems): unknown {
  // The same bundle as script.js, as a classic script: node:vm runs ES modules only behind a flag.
  const logs: string[] = []
  const log = (...args: unknown[]) => void logs.push(args.map(String).join(' '))
  const context = createContext({ console: { log, info: log, warn: log, error: log, debug: log } }, {
    name: `ouaf pack: ${p.entry}`,
    codeGeneration: { strings: false, wasm: false },
    // The promises of the run settle within its time limit: a loop in a `.then` is stopped like a loop at the top level.
    microtaskMode: 'afterEvaluate',
  })
  try {
    runInContext(code, context, { filename: p.entry, timeout: RUN_TIMEOUT_MS })
  } catch (e) {
    const timeout = (e as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
    p.errors.push(timeout ? timeoutIssue(p.entry) : issue('error', 'run-error', p.entry, '', `${p.entry} threw when run to read its export: ${describe(e)}`,
      'The top level of filter.js runs once at pack time, without browser or Node APIs (no document, fetch, process).'))
    return undefined
  }
  for (const l of logs) p.warnings.push(issue('warning', 'console', p.entry, '', `console output while packing: ${l}`, 'Remove top-level console calls.'))
  const ns = (context as Record<string, unknown>)[GLOBAL] as { default?: unknown } | undefined
  if (!ns || ns.default === undefined) {
    p.errors.push(issue('error', 'no-default-export', p.entry, '', `${p.entry} has no default export.`,
      'export default defineFilter({ id, name, version, license, requires, layers, … }) (spec §3.1).'))
    return undefined
  }
  return ns.default
}

/** The run did not finish in time (here, or killed by `runIsolated`). */
export function timeoutIssue(entry: string): PackageIssue {
  return issue('error', 'run-error', entry, '', `${entry} did not finish within ${RUN_TIMEOUT_MS} ms when run to read its export.`,
    'The top level of filter.js runs once at pack time: keep loops and heavy work in setup or update.')
}

function describe(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const name = (e as { name?: unknown }).name
    return `${typeof name === 'string' ? `${name}: ` : ''}${String((e as { message: unknown }).message)}`
  }
  return String(e)
}

/** A plain object of any realm (the run happens in another one): `{}`, `Object.create(null)`. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v) as object | null
  return proto === null || (Object.getPrototypeOf(proto) === null && (proto as { constructor?: { name?: string } }).constructor?.name === 'Object')
}

const SKIP = Symbol('skip')

/**
 * Reports the getters and setters of `obj`. Reading one would run the author's code again, after the run's time
 * limit: a getter that never returns would hang the packer. Data is plain values anyway.
 */
function hasAccessors(obj: object, path: string, p: Problems): boolean {
  let found = false
  for (const key of Object.keys(obj)) {
    const d = Object.getOwnPropertyDescriptor(obj, key)
    if (!d || 'value' in d) continue
    p.errors.push(issue('error', 'accessor-in-data', p.entry, pointer(path, key), `"${key}" is a getter or setter: data is plain values.`,
      'Write the value itself; compute it in setup or update if it depends on the frame.'))
    found = true
  }
  return found
}

/** Converts manifest data to JSON values, reporting what JSON cannot hold (functions, NaN, class instances…). */
function toJson(value: unknown, path: string, p: Problems, parents: unknown[]): unknown {
  const fail = (code: string, message: string, hint?: string) => {
    p.errors.push(issue('error', code, p.entry, path, message, hint))
    return SKIP
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : fail('not-json', `${value} is not a JSON number.`)
    case 'undefined':
      return SKIP
    case 'function':
      return fail('function-in-data', 'A function is only allowed as setup, update, on.<event> or draw.<layer id> (spec §3.1, §12.3).',
        'Move the logic into an event handler, update or a draw function; data stays plain values.')
    case 'bigint':
    case 'symbol':
      return fail('not-json', `A ${typeof value} cannot be written to manifest.json.`)
  }
  if (value === null) return null
  if (parents.includes(value)) return fail('cycle', 'This value contains itself: manifest data must be a tree.')
  const next = [...parents, value]
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      if (item === undefined) {
        fail('not-json', `${pointer(path, i)}: undefined in a list (JSON would write null).`)
        continue
      }
      const v = toJson(item, pointer(path, i), p, next)
      if (v !== SKIP) out.push(v)
    }
    return out
  }
  if (!isPlainObject(value)) {
    const name = (Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)?.constructor?.name ?? 'object'
    return fail('not-json', `A ${name} cannot be written to manifest.json: data is made of objects, lists, strings, numbers, booleans and null.`)
  }
  if (hasAccessors(value, path, p)) return SKIP
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    const v = toJson(value[key], pointer(path, key), p, next)
    if (v !== SKIP) out[key] = v
  }
  return out
}

/** Separates the export of `filter.js` into the manifest (with `ouaf` and `script` filled in) and the script keys. */
function split(def: unknown, p: Problems): Record<string, unknown> | undefined {
  if (!isPlainObject(def)) {
    p.errors.push(issue('error', 'not-an-object', p.entry, '', `The default export of ${p.entry} must be an object.`,
      'export default defineFilter({ id, name, version, license, requires, layers, … }) (spec §3.1).'))
    return undefined
  }
  if (hasAccessors(def, '', p)) return undefined
  for (const key of ['on', 'draw'] as const) {
    const v = def[key]
    if (isPlainObject(v) && hasAccessors(v, `/${key}`, p)) return undefined
  }
  const script: Record<string, unknown> = { entry: 'script.js' }
  let functions = 0
  for (const key of ['setup', 'update'] as const) {
    const v = def[key]
    if (v === undefined) continue
    if (typeof v === 'function') {
      script[key] = true
      functions++
    } else p.errors.push(issue('error', 'not-a-function', p.entry, `/${key}`, `"${key}" must be a function.`))
  }
  for (const key of ['on', 'draw'] as const) {
    const v = def[key]
    if (v === undefined) continue
    if (!isPlainObject(v)) {
      p.errors.push(issue('error', 'not-an-object', p.entry, `/${key}`,
        key === 'on' ? '"on" must be an object of event handlers: { smile(f, { face }) { … } }.' : '"draw" must be an object of draw functions by canvas layer id.'))
      continue
    }
    const names: string[] = []
    for (const [name, fn] of Object.entries(v)) {
      if (fn === undefined) continue
      if (typeof fn === 'function') names.push(name)
      else p.errors.push(issue('error', 'not-a-function', p.entry, pointer(`/${key}`, name), `"${key}.${name}" must be a function.`))
    }
    if (names.length) {
      script[key] = names
      functions += names.length
    }
  }
  if (typeof def.state === 'function') p.errors.push(issue('error', 'not-plain-data', p.entry, '/state', '"state" is the initial state: plain data, not a function.'))

  const authored = def.script
  if (authored !== undefined) {
    if (!isPlainObject(authored)) {
      p.errors.push(issue('error', 'script-section', p.entry, '/script', '"script" must be an object: { uses: [...] }.'))
    } else {
      for (const key of Object.keys(authored)) {
        if (key === 'uses') continue
        p.errors.push(issue('error', 'script-section', p.entry, pointer('/script', key), `"script.${key}" is filled in by ouaf pack from the functions of ${p.entry}.`,
          'Only "script.uses" is written by hand (spec §12.2); remove this key.'))
      }
      if (authored.uses !== undefined) {
        const uses = toJson(authored.uses, '/script/uses', p, [])
        if (uses !== SKIP) {
          if (functions) script.uses = uses
          else p.warnings.push(issue('warning', 'unused-script-uses', p.entry, '/script/uses', '"script.uses" is ignored: the filter has no script functions.'))
        }
      }
    }
  }

  const manifest: Record<string, unknown> = { ouaf: '1' }
  for (const [key, value] of Object.entries(def)) {
    if ((SCRIPT_KEYS as readonly string[]).includes(key) || key === 'script') continue
    const v = toJson(value, pointer('', key), p, [def])
    if (v !== SKIP) manifest[key] = v
  }
  if (functions) manifest.script = script
  return manifest
}

// ---------------------------------------------------------------------------------------------
// The child process

/** Reads the request on stdin, answers on stdout, and exits: nothing the run left behind gets to run later. */
async function child(): Promise<void> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  const reply = runFilter(JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunRequest)
  process.stdout.write(JSON.stringify(reply), () => process.exit(0))
}

if (process.argv[2] === CHILD_FLAG) void child()
