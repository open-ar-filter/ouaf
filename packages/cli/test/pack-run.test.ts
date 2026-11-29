import { describe, expect, it } from 'vitest'
import { GLOBAL, runFilter } from '../src/pack-run.ts'

/**
 * `runFilter` in this process: what `ouaf pack` runs in a process of its own (#223). `pack.test.ts` goes through that
 * process; these tests cover the conversion itself, which the coverage of this process can see.
 */
const data = `id: 'x', name: 'X', version: '1.0.0', license: 'CC0-1.0', requires: {}`
const run = (body: string, before = '') => runFilter({ code: `${before}\nvar ${GLOBAL} = { default: ${body} }`, entry: 'filter.js' })
const codes = (r: ReturnType<typeof runFilter>) => r.errors.map((e) => [e.code, e.path])

describe('runFilter', () => {
  it('splits the data from the script functions, and fills in "ouaf" and "script"', () => {
    const r = run(`{ ${data}, layers: [], state: { n: 1 }, setup() {}, update() {}, on: { smile() {}, gone: undefined },
      draw: { label() {} }, script: { uses: ['face.pose'] } }`)
    expect(r.errors).toEqual([])
    expect(r.manifest).toEqual({
      ouaf: '1', id: 'x', name: 'X', version: '1.0.0', license: 'CC0-1.0', requires: {}, layers: [],
      script: { entry: 'script.js', setup: true, update: true, on: ['smile'], draw: ['label'], uses: ['face.pose'] },
    })
  })

  it('a data-only filter has no script section; its "script.uses" is ignored with a warning', () => {
    const r = run(`{ ${data}, layers: [], script: { uses: ['face.pose'] } }`)
    expect(r.manifest).not.toHaveProperty('script')
    expect(r.warnings.map((w) => w.code)).toEqual(['unused-script-uses'])
  })

  it('reports what JSON cannot hold, with its JSON pointer', () => {
    const r = run(`{ ${data}, a: NaN, b: 1n, c: Symbol('s'), d: new Date(0), e: [1, undefined], f: () => 1, g: undefined, 'h/~': cyclic,
      layers: [] }`, `var cyclic = {}; cyclic.self = cyclic`)
    expect(codes(r)).toEqual([
      ['not-json', '/a'], ['not-json', '/b'], ['not-json', '/c'], ['not-json', '/d'], ['not-json', '/e'],
      ['function-in-data', '/f'], ['cycle', '/h~1~0/self'],
    ])
    expect(r.manifest).not.toHaveProperty('g')
  })

  it('reports script keys of the wrong kind', () => {
    const r = run(`{ ${data}, layers: [], setup: 1, on: [], draw: { label: 2 }, state() {}, script: { entry: 'x.js' } }`)
    expect(codes(r)).toEqual([
      ['not-a-function', '/setup'], ['not-an-object', '/on'], ['not-a-function', '/draw/label'], ['not-plain-data', '/state'],
      ['script-section', '/script/entry'],
    ])
    expect(codes(run(`{ ${data}, layers: [], script: 3 }`))).toEqual([['script-section', '/script']])
    expect(codes(run(`{ ${data}, layers: [], draw: 3 }`))).toEqual([['not-an-object', '/draw']])
  })

  it('refuses getters without calling them, at the top level, in on / draw, and in data', () => {
    expect(codes(run(`{ ${data}, get layers() { for (;;) {} } }`))).toEqual([['accessor-in-data', '/layers']])
    expect(codes(run(`{ ${data}, layers: [], on: { get smile() { for (;;) {} } } }`))).toEqual([['accessor-in-data', '/on/smile']])
    expect(codes(run(`{ ${data}, layers: [{ get text() { for (;;) {} } }] }`))).toEqual([['accessor-in-data', '/layers/0/text']])
  })

  it('the export must be a plain object of any realm', () => {
    expect(codes(run('[]'))).toEqual([['not-an-object', '']])
    expect(run(`Object.assign(Object.create(null), { ${data}, layers: [] })`).errors).toEqual([])
  })

  it('reports a throw, a missing default export, a loop (also in a promise) and console output', () => {
    expect(run('{}', `throw new TypeError('boom')`).errors[0]!.message).toContain('TypeError: boom')
    expect(run('{}', `throw 'plain'`).errors[0]!.message).toContain('plain')
    expect(runFilter({ code: `var ${GLOBAL} = {}`, entry: 'filter.js' }).errors[0]!.code).toBe('no-default-export')
    expect(run(`{ ${data}, layers: [] }`, 'for (;;) {}').errors[0]!.message).toMatch(/did not finish within \d+ ms/)
    expect(run(`{ ${data}, layers: [] }`, 'Promise.resolve().then(() => { for (;;) {} })').errors[0]!.message).toMatch(/did not finish/)
    expect(run(`{ ${data}, layers: [] }`, `console.log('hi', 1)`).warnings[0]).toMatchObject({ code: 'console', message: 'console output while packing: hi 1' })
  }, 10_000)
})
