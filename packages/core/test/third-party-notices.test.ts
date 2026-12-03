/**
 * Keeps THIRD-PARTY-NOTICES.md and the packages' LICENSE files true (#232):
 *
 * - every npm package that `@ouaf/core` brings into a page (its dependencies, those of the `@ouaf/*` packages it
 *   depends on, and theirs) has a row `| Name (`<package>`) | <version> |` with the version of package-lock.json;
 * - every other dependency of a published package is named in the file;
 * - every published package has the repository's LICENSE (npm publishes the one of the package folder).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

interface LockEntry {
  version?: string
  link?: boolean
  resolved?: string
  dependencies?: Record<string, string>
}
interface Manifest {
  name: string
  private?: boolean
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, LockEntry> }
const notices = read('THIRD-PARTY-NOTICES.md')
const published = readdirSync(join(root, 'packages'))
  .map((dir) => ({ dir: `packages/${dir}`, manifest: JSON.parse(read(`packages/${dir}/package.json`)) as Manifest }))
  .filter((p) => !p.manifest.private)

/** The lock key `name` resolves to from the package at lock key `from` (Node's lookup through `node_modules`). */
function resolveKey(from: string, name: string): string {
  let base = from
  for (;;) {
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`
    if (lock.packages[key]) return key
    if (!base) throw new Error(`${name} (from ${from || 'the root'}) is not in package-lock.json`)
    const i = base.lastIndexOf('/node_modules/')
    base = i < 0 ? '' : base.slice(0, i)
  }
}

/** The third-party packages a page gets from `start`, and their versions: `@ouaf/*` links are followed, not listed. */
function bundled(start: string): Map<string, string> {
  const found = new Map<string, string>()
  const seen = new Set<string>()
  const visit = (key: string) => {
    if (seen.has(key)) return
    seen.add(key)
    for (const name of Object.keys(lock.packages[key]?.dependencies ?? {})) {
      let dep = resolveKey(key, name)
      const entry = lock.packages[dep]!
      if (entry.link) dep = entry.resolved!
      else found.set(name, entry.version!)
      visit(dep)
    }
  }
  visit(start)
  return found
}

/** The version cell of the row whose first cell names `name` as `(`name`)`. */
function noticeVersion(name: string): string | undefined {
  for (const line of notices.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells[1]?.includes(`(\`${name}\`)`)) return cells[2]
  }
  return undefined
}

describe('third-party notices', () => {
  it('has a row with the locked version for each package @ouaf/core brings into a page', () => {
    const deps = bundled('packages/core')
    expect([...deps.keys()]).toContain('three')
    for (const [name, version] of deps) {
      expect(noticeVersion(name), `THIRD-PARTY-NOTICES.md: a row "| … (\`${name}\`) | ${version} |"`).toBe(version)
    }
  })

  it('names every other dependency of the published packages', () => {
    for (const { manifest } of published) {
      const names = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })
      for (const name of names.filter((n) => !n.startsWith('@ouaf/'))) {
        expect(notices.includes(`(\`${name}\`)`), `THIRD-PARTY-NOTICES.md: ${name}, a dependency of ${manifest.name}`).toBe(true)
      }
    }
  })
})

describe('package licences', () => {
  it('every published package has the repository LICENSE', () => {
    expect(published.length).toBeGreaterThan(0)
    const license = read('LICENSE')
    for (const { dir } of published) expect(read(`${dir}/LICENSE`) === license, `${dir}/LICENSE`).toBe(true)
  })
})
