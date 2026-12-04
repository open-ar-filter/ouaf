/**
 * Keeps docs/embedding.md and the packages' READMEs true (#230). Their TypeScript blocks carry an `ouaf=` tag in their
 * info string, invisible on GitHub and npm:
 *
 * - `ouaf=file:<path>`: a copy of a file of the repository (`examples/minimal/src/main.ts`), which must be identical;
 *   the example itself is type-checked by `npm run typecheck` and built by CI;
 * - `ouaf=snippet`: a sample, type-checked against the packages' sources as a module of its own. The samples share a
 *   few globals (`engine`, `canvas`, `camera`, `filter`, `file`), which a sample may declare itself instead.
 *
 * Their links to the repository (relative, or to `github.com/open-ar-filter/ouaf/…/main/`) must point to files that
 * exist, and their anchors to headings of those files.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../..')
const DOCS = ['docs/embedding.md', ...readdirSync(join(root, 'packages')).map((p) => `packages/${p}/README.md`)]
const REPO = 'https://github.com/open-ar-filter/ouaf/'

interface Block {
  doc: string
  lang: string
  tag: string | undefined
  body: string
  line: number
}

/** Fenced code blocks of a Markdown document, list items' included, with the `ouaf=` tag of their info string. */
function blocks(doc: string, markdown: string): Block[] {
  const out: Block[] = []
  const lines = markdown.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = /^( *)(`{3,}|~{3,})(\S*)(.*)$/.exec(lines[i]!)
    if (!open) continue
    const [, indent, fence, lang, info] = open as unknown as [string, string, string, string, string]
    const start = i
    const body: string[] = []
    for (i++; i < lines.length && !lines[i]!.startsWith(indent + fence); i++) body.push(lines[i]!.slice(indent.length))
    out.push({ doc, lang, tag: /(?:^|\s)ouaf=(\S+)/.exec(info)?.[1], body: `${body.join('\n')}\n`, line: start + 1 })
  }
  return out
}

const where = (b: Block) => `${b.doc}:${b.line} (${b.tag ?? 'untagged'})`

/** GitHub's anchor of a heading: lower case, punctuation dropped, spaces to hyphens. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-')
const anchors = (markdown: string) => new Set([...markdown.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]!)))

/** The file of the repository a link points to, or undefined for a link elsewhere. */
function linkedFile(doc: string, url: string): string | undefined {
  if (url.startsWith(REPO)) {
    const m = /^(?:blob|tree)\/main\/(.*)$/.exec(url.slice(REPO.length))
    return m ? join(root, m[1]!) : undefined
  }
  if (/^[a-z]+:/.test(url)) return undefined
  return url === '' ? join(root, doc) : join(root, dirname(doc), url)
}

const ts: Block[] = []
for (const doc of DOCS) {
  const markdown = readFileSync(join(root, doc), 'utf8')
  const docBlocks = blocks(doc, markdown).filter((b) => b.lang === 'ts')
  ts.push(...docBlocks)

  describe(doc, () => {
    it('tags every TypeScript block', () => {
      for (const b of docBlocks) expect([where(b), /^(file:.+|snippet)$/.test(b.tag ?? '')]).toEqual([where(b), true])
    })

    it('links to files and headings that exist', () => {
      const links = [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!)
      expect(links.length).toBeGreaterThan(3)
      for (const link of links) {
        const [path, anchor] = link.split('#') as [string, string | undefined]
        const file = linkedFile(doc, path)
        if (file === undefined) continue
        expect([link, existsSync(file)]).toEqual([link, true])
        if (anchor !== undefined) expect([link, anchors(readFileSync(file, 'utf8')).has(anchor)]).toEqual([link, true])
      }
    })
  })
}

describe('samples', () => {
  it('quote the files of the example as they are', () => {
    const quotes = ts.filter((b) => b.tag?.startsWith('file:'))
    expect(quotes.length).toBeGreaterThan(1)
    for (const b of quotes) {
      const path = b.tag!.slice('file:'.length)
      expect([where(b), readFileSync(join(root, path), 'utf8')]).toEqual([where(b), b.body])
    }
  })

  const temps: string[] = []
  afterAll(async () => {
    for (const dir of temps) await rm(dir, { recursive: true, force: true })
  })

  it('type-check against the packages', async () => {
    const snippets = ts.filter((b) => b.tag === 'snippet')
    expect(snippets.length).toBeGreaterThan(10)
    const dir = await mkdtemp(join(tmpdir(), 'ouaf-embedding-'))
    temps.push(dir)
    await writeFile(join(dir, 'globals.d.ts'), [
      "import type { CameraSource, Engine, FilterHandle } from '@ouaf/core'",
      'declare global {',
      '  const engine: Engine',
      '  const canvas: HTMLCanvasElement',
      '  const camera: CameraSource',
      '  const filter: FilterHandle',
      '  const file: File',
      '}',
      'export {}',
      '',
    ].join('\n'))
    // Errors name the sample by its document and line: `docs-embedding.md-253.ts`.
    for (const b of snippets) await writeFile(join(dir, `${b.doc.replace(/\//g, '-')}-${b.line}.ts`), `${b.body}export {}\n`)
    const paths = Object.fromEntries(['core', 'spec', 'builtins', 'caricature'].map((p) => [`@ouaf/${p}`, [join(root, `packages/${p}/src/index.ts`)]]))
    await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({
      extends: join(root, 'tsconfig.base.json'),
      compilerOptions: {
        noEmit: true,
        module: 'preserve',
        moduleResolution: 'bundler',
        typeRoots: [join(root, 'node_modules/@types')],
        paths,
      },
      include: ['*.ts'],
    }))
    const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc')
    const r = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json'), '--pretty', 'false'], { encoding: 'utf8' })
    expect(`${r.stdout}${r.stderr}`.trim()).toBe('')
    expect(r.status).toBe(0)
  }, 120_000)
})
