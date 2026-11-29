import { describe, expect, it } from 'vitest'
import { apiSurface } from '../../core/test/api-surface.ts'

/**
 * What `@ouaf/builtins` exports (#228): the built-in fonts and LUTs and the `builtin:` resolver. A name added to
 * `src/index.ts` fails here until it is added to the list, so that the API only grows on purpose; every export is
 * documented where it is declared.
 */
const NAMES = [
  'BUILTIN_ASSETS', 'BUILTIN_PREFIX', 'BuiltinAsset', 'BuiltinFont', 'BuiltinLut', 'findBuiltin', 'isBuiltinRef',
  'resolveBuiltin',
]

describe('the exports of @ouaf/builtins (#228)', () => {
  it('exports by name what the list says, each one documented where it is declared', () => {
    const surface = apiSurface('packages/builtins/src/index.ts')
    expect(surface.map((e) => e.name)).toEqual(NAMES)
    expect(surface.filter((e) => !e.file).map((e) => e.name), 'declaration not found').toEqual([])
    expect(surface.filter((e) => !e.documented).map((e) => `${e.name} (${e.file})`), 'no doc comment').toEqual([])
  })
})
