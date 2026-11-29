/**
 * `ouaf pack`: builds a `.ouaf` package from a filter folder (spec §3, §3.1, §12.2).
 *
 * A source folder holds `filter.js` or `filter.ts`, whose default export is the manifest data plus the script
 * functions and initial state, and an optional `assets/` folder. The packer:
 *
 * 1. bundles `filter.js` with Rolldown (TypeScript, relative and npm imports), the bundler of the Vite playground, so
 *    that a packed filter is compiled as in dev mode; only files of the folder and npm packages are read (#224). The
 *    bundle is written once as an ES module without `import`, `script.js`, and once as a classic script for step 2.
 *    `import { defineFilter } from '@ouaf/spec'` is replaced by the identity function, so the format library is not
 *    bundled;
 * 2. runs the classic script once and reads its default export, in a Node process of its own with nearly every
 *    permission withdrawn, then in a `node:vm` context without Node APIs, with a time limit (`pack-run.ts`);
 * 3. there too, separates the data (`manifest.json`, with the `ouaf` field and the `script` section filled in) from the
 *    functions (`setup`, `update`, `on`, `draw`) and the `state`, which stay in `script.js`;
 * 4. zips `manifest.json`, `script.js` and `assets/` deterministically, then validates the archive exactly as
 *    `ouaf validate` does: nothing is written when it has errors.
 *
 * `script.js` is the whole bundle of `filter.js`, data included: functions keep their closures, module-level helpers
 * and `this`, so the packed filter behaves as the source does. The engine ignores the other keys of its export.
 *
 * A folder that already holds a `manifest.json` (and no `filter.js`) is packed as it is.
 *
 * Step 2 runs code of the filter's author (#223): see `pack-run.ts` and `SECURITY.md` for what the process may do, and
 * why it lowers the risk of packing a filter one did not write without removing it.
 */
import { spawn } from 'node:child_process'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown, type Plugin, type RollupLog } from 'rolldown'
import { CHILD_FLAG, GLOBAL, issue, RUN_TIMEOUT_MS, timeoutIssue, type Problems, type RunReply, type RunRequest } from './pack-run.ts'
import { validatePackage, type PackageIssue, type PackageReport, type ValidateOptions } from './validate.ts'
import { zipSource } from './source.ts'
import { writeZip, type ZipInput } from './zip.ts'

export { RUN_TIMEOUT_MS, runFilter, SCRIPT_KEYS, type RunReply, type RunRequest } from './pack-run.ts'

/** Source files of a filter, in lookup order. */
export const FILTER_ENTRIES = ['filter.ts', 'filter.js'] as const

/** Options of `packFolder`. */
export interface FilterPackOptions extends ValidateOptions {
  /** Label of the output, for messages (the output path). */
  label?: string
}

/** What `packFolder` returns: the report, the archive when there is no error, its files. */
export interface FilterPackResult {
  /** The validation report of the package; with `filter.js`, manifest issues point to it (JSON pointers). */
  report: PackageReport
  /** `filter.ts` / `filter.js`, or undefined for a folder packed from its `manifest.json`. */
  entry?: string
  /** The archive, when the package has no errors. */
  zip?: Uint8Array
  /** Files of the package, in archive order. */
  files: string[]
  /** Hidden files under `assets/` (".DS_Store", ".gitkeep"…), left out of the package. */
  hidden: string[]
}

/** The input cannot be packed at all (missing folder, nothing to pack): a usage error. */
export class PackSourceError extends Error {}

// ---------------------------------------------------------------------------------------------
// Source folder

/** Finds what to pack: `filter.ts` / `filter.js`, or `manifest.json`. Throws PackSourceError. */
async function findEntry(dir: string): Promise<{ entry?: string }> {
  let st
  try {
    // Following a link given on the command line is fine; links inside the folder are reported.
    st = await stat(dir)
  } catch {
    throw new PackSourceError(`${dir}: no such folder.`)
  }
  if (!st.isDirectory()) throw new PackSourceError(`${dir}: not a folder (ouaf pack takes the filter folder; ouaf validate checks a .ouaf file).`)
  const names = new Set(await readdir(dir))
  const entries = FILTER_ENTRIES.filter((n) => names.has(n))
  if (entries.length > 1) throw new PackSourceError(`${dir}: both filter.ts and filter.js are present; keep one.`)
  if (entries[0] && names.has('manifest.json')) {
    throw new PackSourceError(`${dir}: both ${entries[0]} and manifest.json are present; ouaf pack writes manifest.json from ${entries[0]}, remove one of them.`)
  }
  if (entries[0]) return { entry: entries[0] }
  if (names.has('manifest.json')) return {}
  throw new PackSourceError(`${dir}: no filter.ts, filter.js or manifest.json in this folder.`)
}

/** Collects `assets/`: regular files only, hidden files left out, links and special files reported. */
async function collectAssets(dir: string, problems: PackageIssue[]): Promise<{ files: string[]; hidden: string[] }> {
  const files: string[] = []
  const hidden: string[] = []
  const walk = async (abs: string): Promise<void> => {
    for (const d of await readdir(abs, { withFileTypes: true })) {
      const full = join(abs, d.name)
      const path = relative(dir, full).split(sep).join('/')
      if (d.name.startsWith('.')) {
        hidden.push(d.isDirectory() ? `${path}/` : path)
        continue
      }
      if (d.isSymbolicLink()) {
        problems.push(issue('error', 'symlink', path, '', `"${path}" is a symbolic link: packages MUST NOT contain links (spec §3), and ouaf pack does not follow them.`,
          'Replace the link with a copy of the file.'))
      } else if (d.isDirectory()) await walk(full)
      else if (d.isFile()) files.push(path)
      else problems.push(issue('error', 'not-a-file', path, '', `"${path}" is not a regular file.`, 'Remove it from assets/.'))
    }
  }
  let st
  try {
    st = await lstat(join(dir, 'assets'))
  } catch {
    return { files, hidden }
  }
  if (st.isSymbolicLink()) {
    problems.push(issue('error', 'symlink', 'assets', '', '"assets" is a symbolic link: packages MUST NOT contain links (spec §3), and ouaf pack does not follow them.',
      'Make assets/ a real folder.'))
  } else if (st.isDirectory()) await walk(join(dir, 'assets'))
  else problems.push(issue('error', 'not-a-file', 'assets', '', '"assets" is not a folder.', 'Asset files live under assets/ (spec §3).'))
  // Code-unit order: the same on every platform and locale.
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  hidden.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return { files, hidden }
}

// ---------------------------------------------------------------------------------------------
// filter.js → script.js + manifest data

/** `@ouaf/spec` at run time: only `defineFilter`, the identity function (spec §12.3); the types are erased. */
const SPEC_SHIM = 'ouaf:spec'
const specShim: Plugin = {
  name: 'ouaf-spec',
  resolveId: (id) => (id === '@ouaf/spec' ? SPEC_SHIM : undefined),
  load: (id) => (id === SPEC_SHIM ? 'export function defineFilter(def) { return def }\n' : undefined),
}

/** Module id given to an import refused by `folderGuard`: an empty module, so the build goes on and reports them all. */
const REFUSED = '\0ouaf:refused:'

/**
 * May the bundle read `file` (absolute, links resolved)? Files of the filter folder `root` (links resolved) and npm
 * packages found as Node finds them: under a `node_modules` folder of `root` or of one of its parents, not in a hidden
 * entry of it (`.cache`, `.bin`, `.package-lock.json`…).
 */
export function mayBundle(root: string, file: string): boolean {
  const inside = (path: string, parent: string) => path.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  if (inside(file, root)) return true
  const parts = file.split(sep)
  for (let i = parts.indexOf('node_modules'); i > 0; i = parts.indexOf('node_modules', i + 1)) {
    const parent = parts.slice(0, i).join(sep) || sep
    const owner = root === parent || inside(root, parent)
    if (owner && parts[i + 1] && !parts[i + 1]!.startsWith('.')) return true
  }
  return false
}

/** Line and column (1-based) of the first quoted `source` in `code`, where an import of it most likely is. */
function locate(code: string, source: string): { line?: number; column?: number } {
  const at = [`'${source}'`, `"${source}"`, `\`${source}\``].map((q) => code.indexOf(q)).filter((i) => i >= 0)
  if (!at.length) return {}
  const index = Math.min(...at)
  const before = code.slice(0, index).split('\n')
  return { line: before.length, column: before.at(-1)!.length + 1 }
}

/**
 * Refuses imports that resolve outside the filter folder (#224): Rolldown reads any file a module imports, and its
 * content ends up in `script.js`, so `import x from '../../.ssh/config.json'` would put a file of the machine that packs
 * into the package. Links are resolved first: a link in the folder to a file outside is refused too. npm packages are
 * allowed where Node would find them (`mayBundle`); a package linked to a folder outside (`npm link`, a workspace) is
 * not. The plugin comes first, so it sees what the others (the `@ouaf/spec` shim, Rolldown) resolve.
 */
function folderGuard(root: string): { plugin: Plugin; refused: () => PackageIssue[] } {
  const refused = new Map<string, PackageIssue>()
  const plugin: Plugin = {
    name: 'ouaf-folder-guard',
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved || resolved.external || !isAbsolute(resolved.id)) return resolved
      const file = resolved.id.replace(/[?#].*$/, '')
      const real = await realpath(file).catch(() => file)
      if (mayBundle(root, real)) return resolved
      const posix = (path: string) => relative(root, path).split(sep).join('/')
      const from = importer ? posix(await realpath(importer).catch(() => importer)) : undefined
      const key = `${from}\n${source}`
      if (!refused.has(key)) {
        const where = importer ? locate(await readFile(importer, 'utf8').catch(() => ''), source) : {}
        refused.set(key, issue('error', 'import-outside', from ?? source, '',
          `"${source}" resolves outside the filter folder (${posix(real)}): ouaf pack only bundles the folder's files and npm packages.`,
          'Copy the file into the filter folder, or install the code as an npm package (a package linked to a folder elsewhere is refused too).',
          where.line, where.column))
      }
      // Without an extension: Rolldown would parse the empty module of a `.json` as JSON.
      return { id: `${REFUSED}${[...refused.keys()].indexOf(key)}` }
    },
    load: (id) => (id.startsWith(REFUSED) ? { code: 'export default undefined\n', moduleType: 'js' } : undefined),
  }
  // Imports resolve in parallel: the issues are sorted, for the same report every time.
  const sorted = () => [...refused.values()].sort((a, b) =>
    (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0)))
  return { plugin, refused: sorted }
}

/** The two outputs of one bundle: `script.js` and the same code as a classic script, for `node:vm`. */
interface Bundle {
  module: string
  classic: string
}

/** A Rolldown log as an issue: first line of its message, without the colors and the `[CODE]` prefix. */
function buildIssue(dir: string, p: Problems, log: RollupLog, severity: 'error' | 'warning'): PackageIssue {
  // eslint-disable-next-line no-control-regex
  const text = log.message.replace(/\x1b\[[0-9;]*m/g, '').split('\n')[0]!.replace(/^\[[A-Z_]+\]\s*/, '')
  const file = log.loc?.file ?? log.id
  const path = file ? relative(dir, file).split(sep).join('/') : p.entry
  return issue(severity, severity === 'error' ? 'build-error' : 'build-warning', path, '', text, undefined,
    log.loc ? log.loc.line : undefined, log.loc ? log.loc.column + 1 : undefined)
}

/**
 * Bundles `filter.js` into a self-contained module. An import that cannot be bundled (a Node built-in, a package that
 * is not installed) is an error: the script runs in a Worker (spec §12.1) and `script.js` has no `import`.
 */
async function bundle(dir: string, p: Problems): Promise<Bundle | undefined> {
  const logs: { level: 'error' | 'warning'; log: RollupLog }[] = []
  // The folder's real path: Rolldown resolves links, and names modules relative to `cwd` in `script.js`.
  const root = await realpath(dir)
  const guard = folderGuard(root)
  // The empty module of a refused import lacks the names imported from it: the refusal is the error.
  const ofRefused = (log: RollupLog) => `${log.id ?? ''}${log.message}`.includes(REFUSED.slice(1))
  const report = () => {
    const refused = guard.refused()
    p.errors.push(...refused)
    // Each `generate` logs the same problems again: report each one once.
    const seen = new Set<string>()
    for (const { level, log } of logs) {
      const i = buildIssue(root, p, log, level)
      const key = JSON.stringify([i.file, i.line, i.column, i.message])
      if (seen.has(key)) continue
      seen.add(key)
      ;(level === 'error' ? p.errors : p.warnings).push(i)
    }
    return refused.length > 0 || logs.some((l) => l.level === 'error')
  }
  const built = await rolldown({
    input: p.entry,
    cwd: root,
    // Browser resolution of npm packages, no Node built-ins.
    platform: 'browser',
    transform: { target: 'es2022' },
    plugins: [guard.plugin, specShim],
    onLog: (level, log) => {
      if (level === 'debug' || level === 'info' || ofRefused(log)) return
      logs.push({ level: log.code === 'UNRESOLVED_IMPORT' ? 'error' : 'warning', log })
    },
  })
  try {
    // The build runs at the first `generate`; the second one reuses it.
    const banner = `// Generated by ouaf pack from ${p.entry} (spec §12.2). Do not edit: edit ${p.entry} and pack again.`
    // The banner is added here: Rolldown 1.2 drops `output.banner` when the first module is the `@ouaf/spec` shim.
    const module = await built.generate({ format: 'esm', codeSplitting: false })
    const classic = await built.generate({ format: 'iife', codeSplitting: false, name: GLOBAL, exports: 'named' })
    if (report()) return undefined
    return { module: `${banner}\n${module.output[0].code}`, classic: classic.output[0].code }
  } catch (e) {
    const errors = (e as { errors?: RollupLog[] }).errors
    if (!Array.isArray(errors)) throw e
    for (const log of errors) if (!ofRefused(log)) logs.push({ level: 'error', log })
    report()
    return undefined
  } finally {
    await built.close()
  }
}

// ---------------------------------------------------------------------------------------------
// The run of filter.js, in a process of its own (#223, `pack-run.ts`)

/** `pack-run.ts`: the only file the run's process may read. */
const RUN_MODULE = fileURLToPath(new URL('./pack-run.ts', import.meta.url))
/** Heap of the run's process (MB): a filter that allocates without bound is stopped there, not in the packer. */
export const RUN_HEAP_MB = 256
/**
 * Node flags of the run's process: the permission model with nothing allowed but reading `RUN_MODULE` (no other file,
 * no child process, worker, addon, WASI, inspector; no network from Node 25), no `eval` or `Function` from strings in
 * any realm (the classic escape from `node:vm` through a function of the host realm), and a bounded heap.
 */
export const RUN_NODE_FLAGS: readonly string[] = [
  '--permission',
  `--allow-fs-read=${RUN_MODULE}`,
  '--disallow-code-generation-from-strings',
  `--max-old-space-size=${RUN_HEAP_MB}`,
]
/** Time the process may take to start and to convert the export, on top of `RUN_TIMEOUT_MS`. */
const RUN_SLACK_MS = 5000
/** Largest answer read from the process (bytes): far above a manifest (spec §18), small for the packer's memory. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024

/**
 * Runs `runFilter` in a Node process started with the permission model (`pack-run.ts`): only `RUN_MODULE` may be read,
 * the environment is empty, the heap bounded, and the process is killed after `RUN_TIMEOUT_MS` + `RUN_SLACK_MS`. The
 * answer is data from an untrusted process: only issues of the expected shape and an object manifest are kept (the
 * manifest is then validated with the package, as any).
 */
export async function runIsolated(request: RunRequest): Promise<RunReply> {
  const fail = (message: string, hint?: string): RunReply => ({
    errors: [issue('error', 'run-error', request.entry, '', message, hint)],
    warnings: [],
  })
  const args = [...RUN_NODE_FLAGS, RUN_MODULE, CHILD_FLAG]
  // Windows needs SystemRoot to start a process; nothing else of the environment is passed.
  const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}
  const outcome = await new Promise<{ stdout: Buffer; stderr: string; code: number | null; timedOut: boolean; tooLarge: boolean } | Error>((done) => {
    let child
    try {
      child = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (e) {
      done(e as Error)
      return
    }
    const out: Buffer[] = []
    let outBytes = 0
    let err = ''
    let timedOut = false
    let tooLarge = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, RUN_TIMEOUT_MS + RUN_SLACK_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length
      if (outBytes > MAX_REPLY_BYTES) {
        tooLarge = true
        child.kill('SIGKILL')
      } else out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (err.length < 64 * 1024) err += chunk.toString('utf8')
    })
    // The process may end before reading everything (a crash): its stdin then fails, which the outcome reports.
    child.stdin.on('error', () => {})
    child.on('error', (e) => {
      clearTimeout(timer)
      done(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ stdout: Buffer.concat(out), stderr: err, code, timedOut, tooLarge })
    })
    child.stdin.end(JSON.stringify(request))
  })
  if (outcome instanceof Error) return fail(`${request.entry} could not be run: ${outcome.message}`)
  if (outcome.timedOut) return { errors: [timeoutIssue(request.entry)], warnings: [] }
  if (outcome.tooLarge) return fail(`${request.entry}: the run answered more than ${MAX_REPLY_BYTES / 1024 / 1024} MB of data.`)
  if (outcome.code !== 0) {
    if (/heap out of memory|Allocation failed/i.test(outcome.stderr)) {
      return fail(`${request.entry} ran out of memory (${RUN_HEAP_MB} MB) when run to read its export.`,
        'The top level of filter.js runs once at pack time: build large data in setup, or ship it as an asset.')
    }
    const last = outcome.stderr.trim().split('\n').filter((l) => l.trim()).at(-1)
    return fail(`${request.entry}: the run stopped (exit code ${String(outcome.code)})${last ? `: ${last.trim().slice(0, 500)}` : ''}.`)
  }
  let reply: unknown
  try {
    reply = JSON.parse(outcome.stdout.toString('utf8'))
  } catch {
    return fail(`${request.entry}: the run did not answer valid JSON.`)
  }
  const r = reply as { manifest?: unknown; errors?: unknown; warnings?: unknown } | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.errors) || !Array.isArray(r.warnings)) {
    return fail(`${request.entry}: the run did not answer a report.`)
  }
  const manifest = r.manifest
  const hasManifest = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest)
  return {
    ...(hasManifest ? { manifest: manifest as Record<string, unknown> } : {}),
    errors: r.errors.filter(isIssue),
    warnings: r.warnings.filter(isIssue),
  }
}

/** An issue as `runFilter` writes it. */
function isIssue(v: unknown): v is PackageIssue {
  if (!v || typeof v !== 'object') return false
  const i = v as Record<string, unknown>
  return (i.severity === 'error' || i.severity === 'warning') && ['code', 'file', 'path', 'message'].every((k) => typeof i[k] === 'string') &&
    (i.hint === undefined || typeof i.hint === 'string') &&
    (i.line === undefined || typeof i.line === 'number') && (i.column === undefined || typeof i.column === 'number')
}

// ---------------------------------------------------------------------------------------------
// Package

/** Moves the validator's manifest issues onto `filter.js` (manifest.json is generated, its lines mean nothing). */
function onSource(i: PackageIssue, entry: string | undefined): PackageIssue {
  if (!entry || (i.file !== 'manifest.json' && i.file !== 'script.js')) return i
  const { line: _line, column: _column, ...rest } = i
  return { ...rest, file: entry }
}

/** Builds and validates the package of a filter folder. Throws PackSourceError when there is nothing to pack. */
export async function packFolder(dir: string, options: FilterPackOptions = {}): Promise<FilterPackResult> {
  const { entry } = await findEntry(dir)
  const p: Problems = { entry: entry ?? 'manifest.json', errors: [], warnings: [] }
  const files = new Map<string, Uint8Array>()
  const enc = new TextEncoder()

  if (entry) {
    const code = await bundle(dir, p)
    const run = code === undefined ? undefined : await runIsolated({ code: code.classic, entry: p.entry })
    if (run) {
      p.errors.push(...run.errors)
      p.warnings.push(...run.warnings)
    }
    const manifest = run?.manifest
    if (manifest) {
      files.set('manifest.json', enc.encode(`${JSON.stringify(manifest, null, 2)}\n`))
      if (manifest.script) files.set('script.js', enc.encode(code!.module))
    }
  } else {
    for (const name of ['manifest.json', 'script.js']) {
      const st = await lstat(join(dir, name)).catch(() => undefined)
      if (!st) continue
      if (st.isFile()) files.set(name, new Uint8Array(await readFile(join(dir, name))))
      else {
        p.errors.push(st.isSymbolicLink()
          ? issue('error', 'symlink', name, '', `"${name}" is a symbolic link: packages MUST NOT contain links (spec §3), and ouaf pack does not follow them.`, 'Replace the link with a copy of the file.')
          : issue('error', 'not-a-file', name, '', `"${name}" is not a regular file.`))
      }
    }
  }
  const assets = await collectAssets(dir, p.errors)
  for (const path of assets.files) files.set(path, new Uint8Array(await readFile(join(dir, ...path.split('/')))))

  const order = [...files.keys()]
  const zipInput: ZipInput[] = order.map((path) => ({ path, data: files.get(path)! }))
  const failed = (): FilterPackResult => ({
    report: {
      input: dir, kind: 'folder', ok: false, errors: p.errors, warnings: p.warnings, skipped: [],
      stats: { files: order.length, bytes: zipInput.reduce((n, f) => n + f.data.length, 0) },
    },
    ...(entry ? { entry } : {}),
    files: order,
    hidden: assets.hidden,
  })
  if (p.errors.length) return failed()

  // Validate the archive itself: what is written is exactly what `ouaf validate` and the engine read.
  const zip = writeZip(zipInput)
  const checked = await validatePackage(zipSource(zip, options.label ?? 'package.ouaf'), options)
  const errors = [...p.errors, ...checked.errors.map((i) => onSource(i, entry))]
  const warnings = [...p.warnings, ...checked.warnings.map((i) => onSource(i, entry))]
  // Issues name files of the folder (assets/… are at the same path), so report against it.
  const report: PackageReport = { ...checked, input: dir, kind: 'folder', ok: errors.length === 0, errors, warnings }
  return { report, ...(entry ? { entry } : {}), ...(report.ok ? { zip } : {}), files: order, hidden: assets.hidden }
}
