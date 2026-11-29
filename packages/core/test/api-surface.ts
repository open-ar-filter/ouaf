/**
 * The exports of a package entry point, read from its source (#228): `public-api.test.ts` of each package checks them
 * against the list it expects, and that each one is documented where it is declared. The entry points export by name
 * (`export { a, type B } from './a.ts'`); the modules they name may declare the symbol, or re-export it by name or with
 * `export *`. No TypeScript API is needed: TypeScript 7 has none in JavaScript.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')

/** An export of an entry point, and where it is declared. */
export interface ApiExport {
  name: string
  /** Declaring file, relative to the repository root, or undefined when it was not found. */
  file?: string
  /** It has a `/** … *\/` comment right before its declaration. */
  documented: boolean
}

/** `export { … } from '…'` statements of a module (names without `type`, aliases resolved to their exported name). */
function namedReExports(src: string): Array<{ names: Array<{ local: string; exported: string }>; from: string }> {
  const out: Array<{ names: Array<{ local: string; exported: string }>; from: string }> = []
  for (const m of src.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/gm)) {
    const names = m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '')).filter(Boolean).map((n) => {
      const [local, exported] = n.split(/\s+as\s+/)
      return { local: local!, exported: exported ?? local! }
    })
    out.push({ names, from: m[2]! })
  }
  return out
}

/** `export function|class|const|… `: the start of a declaration, before its name. */
const DECLARATION = '^export\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?' +
  '(?:function\\*?|class|const|let|interface|type|enum)\\s+'
/** A doc comment that ends on the line right above the declaration (not a module comment before a blank line). */
const DOC_ABOVE = /^\/\*\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*\n$/

const PACKAGES: Record<string, string> = {
  '@ouaf/spec': 'packages/spec/src/index.ts',
  '@ouaf/core': 'packages/core/src/index.ts',
  '@ouaf/builtins': 'packages/builtins/src/index.ts',
}

function resolveModule(from: string, spec: string): string | undefined {
  if (PACKAGES[spec]) return join(root, PACKAGES[spec])
  if (!spec.startsWith('.')) return undefined
  const file = resolve(dirname(from), spec)
  return existsSync(file) ? file : undefined
}

/** Where `name` is declared, starting from `file` (following re-exports), and whether it is documented there. */
function declaration(file: string, name: string, seen = new Set<string>()): Omit<ApiExport, 'name'> | undefined {
  if (seen.has(file)) return undefined
  seen.add(file)
  const src = readFileSync(file, 'utf8')
  const decl = new RegExp(`${DECLARATION}${name}\\b`, 'm').exec(src)
  if (decl) {
    const before = src.slice(0, decl.index)
    return { file, documented: DOC_ABOVE.test(before.slice(before.lastIndexOf('/**'))) }
  }
  for (const r of namedReExports(src)) {
    const hit = r.names.find((n) => n.exported === name)
    const target = hit && resolveModule(file, r.from)
    if (target) return declaration(target, hit.local, seen)
  }
  for (const m of src.matchAll(/^export\s+\*\s+from\s+'([^']+)'/gm)) {
    const target = resolveModule(file, m[1]!)
    const found = target && declaration(target, name, seen)
    if (found) return found
  }
  return undefined
}

/** `file` relative to the repository root. */
const relativeToRoot = (file: string) => file.slice(root.length + 1)

/** The exports of the entry point `entry` (relative to the repository root), sorted by name. */
export function apiSurface(entry: string): ApiExport[] {
  const file = join(root, entry)
  const src = readFileSync(file, 'utf8')
  if (/^export\s+\*/m.test(src)) throw new Error(`${entry}: export by name, not with export * (#228).`)
  const out: ApiExport[] = []
  for (const r of namedReExports(src)) {
    for (const { local, exported } of r.names) {
      const target = resolveModule(file, r.from)
      const found = target && declaration(target, local)
      out.push(found
        ? { name: exported, file: relativeToRoot(found.file!), documented: found.documented }
        : { name: exported, documented: false })
    }
  }
  // Declared in the entry point itself.
  for (const m of src.matchAll(new RegExp(`${DECLARATION}(\\w+)`, 'gm'))) {
    const found = declaration(file, m[1]!)
    out.push({ name: m[1]!, file: entry, documented: found?.documented ?? false })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
