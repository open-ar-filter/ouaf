import { describe, expect, it, vi } from 'vitest'
import { Emitter } from '../src/engine/emitter.ts'
import { scriptSeed, type FilterEvents, type FilterInstance } from '../src/engine/filter.ts'
import { scriptHostOptions, startScript, type ScriptEnv } from '../src/engine/script-wiring.ts'
import { ParamStore } from '../src/params/index.ts'
import { ScriptHost } from '../src/script/host.ts'

/** A filter with a script, its canvas layer `board` (index 1) and a model layer (index 2). */
function scripted(extra: { script?: Record<string, unknown>; layers?: unknown[] } = {}) {
  const images: Uint8ClampedArray[] = []
  const played: Array<[string, number | undefined]> = []
  const filter = {
    manifest: {
      id: 'game',
      layers: extra.layers ?? [{ type: 'text', id: 'label' }, { type: 'canvas', id: 'board', width: 64, height: 32 }, { type: 'model' }],
      script: { entry: 'script.js', on: ['tap'], draw: ['board', 'label', 'missing'], ...extra.script },
    },
    script: { code: 'export default {}', overrides: {}, images: [], fonts: ['font'] },
    seed: 7,
    layers: [
      { instance: {} },
      { instance: { setImage: (pixels: Uint8ClampedArray) => void images.push(pixels) } },
      { instance: { play: (name: string, face?: number) => (played.push([name, face]), name === 'wave') } },
    ],
    assets: { has: () => false, get: () => undefined },
    params: new ParamStore({ size: { type: 'number', default: 1, min: 0, max: 2 } } as never),
    host: undefined as ScriptHost | undefined,
    disposed: false,
    events: new Emitter<FilterEvents>(),
  }
  return { filter: filter as unknown as FilterInstance, images, played }
}

function env(overrides: Partial<ScriptEnv> = {}) {
  const log = { emitted: [] as unknown[], warnings: [] as string[], errors: [] as Error[], opened: [] as string[] }
  const e: ScriptEnv = {
    faceAnchors: () => ['noseTip', 'forehead'],
    openSandbox: (label) => {
      log.opened.push(label)
      return new Promise(() => {}) // never opens: the host stays starting
    },
    pairs: () => [{ a: 1, b: 2, distance: 1.5, contact: false }],
    emit: (_filter, name, data) => void log.emitted.push([name, data]),
    warn: (code, message, filter) => void log.warnings.push(`${code} ${filter}: ${message}`),
    error: (error) => void log.errors.push(error),
    ...overrides,
  }
  return { env: e, log }
}

describe('scriptHostOptions (spec §12)', () => {
  it('describes the script: code, layers, events, uses, seed', () => {
    const { filter } = scripted()
    const o = scriptHostOptions(filter, env().env)
    expect(o.filterId).toBe('game')
    expect(o.code).toBe('export default {}')
    expect(o.layers).toEqual(['label', 'board', ''])
    expect(o.on).toEqual(['tap'])
    expect(o.uses.length).toBeGreaterThan(0) // the default uses
    expect(o.seed).toBe(scriptSeed(7))
    const own = scriptHostOptions(scripted({ script: { uses: ['face.landmarks'], on: undefined } }).filter, env().env)
    expect(own.uses).toEqual(['face.landmarks'])
    expect(own.on).toEqual([])
  })

  it('lists only the canvas layers the script draws, with their size and rate', () => {
    expect(scriptHostOptions(scripted().filter, env().env).canvases).toEqual([{ layer: 1, width: 64, height: 32, fps: 30 }])
    const fps = scripted({ layers: [{ type: 'text', id: 'label' }, { type: 'canvas', id: 'board', width: 8, height: 8, fps: 12 }] })
    expect(scriptHostOptions(fps.filter, env().env).canvases).toEqual([{ layer: 1, width: 8, height: 8, fps: 12 }])
  })

  it('gives drawn images to canvas layers and plays model animations', () => {
    const { filter, images, played } = scripted()
    const o = scriptHostOptions(filter, env().env)
    const pixels = new Uint8ClampedArray(4)
    o.drawn!(1, pixels)
    o.drawn!(0, pixels) // a layer without setImage: ignored
    o.drawn!(9, pixels)
    expect(images).toEqual([pixels])
    expect(o.play!(2, 3, 'wave')).toBe('played')
    expect(o.play!(2, undefined, 'jump')).toBe('unknown')
    expect(o.play!(0, undefined, 'wave')).toBe('unsupported')
    expect(played).toEqual([['wave', 3], ['jump', undefined]])
  })

  it('routes the sandbox, pairs, emits, warnings and errors through the engine', async () => {
    const { filter } = scripted()
    const { env: e, log } = env()
    const o = scriptHostOptions(filter, e)
    void o.connect()
    expect(log.opened).toEqual(['Filter "game"'])
    expect(o.pairs!()).toEqual([{ a: 1, b: 2, distance: 1.5, contact: false }])
    o.emit('score', 3)
    expect(log.emitted).toEqual([['score', 3]])
    o.warn('script-slow', 'late')
    expect(log.warnings).toEqual(['script-slow game: late'])
    const error = new Error('boom') as never
    o.error(error)
    expect(log.errors).toEqual([error])
    expect(o.fonts!()).toEqual([])
    await expect(o.images!()).resolves.toEqual({})
  })
})

describe('startScript', () => {
  it('starts a host once, and sends it the param changes', () => {
    const { filter } = scripted()
    const { env: e, log } = env()
    const queue = vi.spyOn(ScriptHost.prototype, 'queue')
    startScript(filter, e, 1.5)
    const host = filter.host!
    expect(host).toBeInstanceOf(ScriptHost)
    expect(log.opened).toHaveLength(1)
    startScript(filter, e, 2)
    expect(filter.host).toBe(host)
    filter.params.set('size', 1.5)
    filter.params.beginFrame(0)
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({ name: 'paramChange' }))
    host.dispose()
  })

  it('does nothing for a filter without a script, or a disposed one', () => {
    const { env: e, log } = env()
    const plain = scripted().filter as { script?: unknown; host?: unknown }
    plain.script = undefined
    startScript(plain as FilterInstance, e, 0)
    const gone = scripted().filter as { disposed: boolean; host?: unknown }
    gone.disposed = true
    startScript(gone as unknown as FilterInstance, e, 0)
    expect(plain.host).toBeUndefined()
    expect(gone.host).toBeUndefined()
    expect(log.opened).toEqual([])
  })
})
