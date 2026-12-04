import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CARICATURE_CONTRIBUTION } from '@ouaf/caricature/vocabulary'
import { createRegistry, extendRegistry, formatIssues, validateManifest } from '@ouaf/spec'
import { describe, expect, it } from 'vitest'

/**
 * Every manifest under `filters/` (demos and browser-test fixtures) must stay valid, with the vocabulary of the
 * official plugins the playground installs (`ouaf validate` knows it too).
 */
const root = fileURLToPath(new URL('../../../filters/', import.meta.url))
const manifests = (readdirSync(root, { recursive: true }) as string[]).filter((p) => p.endsWith('manifest.json'))

const registry = createRegistry()
extendRegistry(registry, CARICATURE_CONTRIBUTION, { official: true })

describe('filters/ folder', () => {
  it('has manifests', () => {
    expect(manifests.length).toBeGreaterThan(0)
  })

  it.each(manifests)('%s is valid', (path) => {
    const result = validateManifest(JSON.parse(readFileSync(join(root, path), 'utf8')), registry)
    expect(result.ok, formatIssues(result, relative(process.cwd(), join(root, path)))).toBe(true)
  })
})
