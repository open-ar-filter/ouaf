/** Built-in layer types (spec §9): render stages, anchoring, required ids, as declared in the registry. */
import { describe, expect, it } from 'vitest'
import { Value } from 'typebox/value'
import { BUILTIN_LAYERS, createRegistry, STAGES, type LayerTypeDef } from '../src/index.ts'

const def = (type: string): LayerTypeDef => {
  const d = BUILTIN_LAYERS.find((l) => l.type === type)
  if (!d) throw new Error(`no layer type ${type}`)
  return d
}
const stageOf = (type: string, layer: Record<string, unknown> = {}) => {
  const { stage } = def(type)
  return typeof stage === 'function' ? stage({ type, ...layer }) : stage
}

describe('built-in layer types', () => {
  it('are the nine types of v1, all from core 1.0, all in the registry', () => {
    expect(BUILTIN_LAYERS.map((l) => l.type)).toEqual(['text', 'sticker', 'model', 'faceTexture', 'morph', 'warp', 'color', 'shader', 'canvas'])
    const reg = createRegistry()
    for (const l of BUILTIN_LAYERS) {
      expect(l).toMatchObject({ plugin: 'core', since: '1.0' })
      expect(reg.layers.get(l.type)).toBe(l)
    }
  })

  it('text, sticker and canvas draw with the objects, or in the overlay stage with "overlay"', () => {
    for (const type of ['text', 'sticker', 'canvas']) {
      expect(stageOf(type)).toBe('objects')
      expect(stageOf(type, { overlay: false })).toBe('objects')
      expect(stageOf(type, { overlay: true })).toBe('overlay')
    }
  })

  it('model, faceTexture, morph, warp and color have a fixed stage', () => {
    expect(stageOf('model', { overlay: true })).toBe('objects')
    expect(stageOf('faceTexture')).toBe('face')
    expect(stageOf('morph')).toBe('warp')
    expect(stageOf('warp')).toBe('warp')
    expect(stageOf('color')).toBe('color')
  })

  it('shader: background, face, or the color stage for "post" and by default', () => {
    expect(stageOf('shader', { stage: 'background' })).toBe('background')
    expect(stageOf('shader', { stage: 'face' })).toBe('face')
    expect(stageOf('shader', { stage: 'post' })).toBe('color')
    expect(stageOf('shader')).toBe('color')
  })

  it('every stage is one of STAGES', () => {
    for (const l of BUILTIN_LAYERS) {
      for (const layer of [{}, { overlay: true }, { stage: 'background' }, { stage: 'face' }]) {
        expect(STAGES).toContain(stageOf(l.type, layer))
      }
    }
  })

  it('anchored types are those with an anchor property; only canvas requires an id', () => {
    for (const l of BUILTIN_LAYERS) {
      const hasAnchor = 'anchor' in l.schema.properties
      if (l.anchored) expect(hasAnchor).toBe(true)
      expect(l.requiresId ?? false).toBe(l.type === 'canvas')
    }
    expect(BUILTIN_LAYERS.filter((l) => l.anchored).map((l) => l.type)).toEqual(['text', 'sticker', 'model', 'canvas'])
  })

  it('schemas accept a minimal layer and refuse unknown properties', () => {
    const minimal: Record<string, Record<string, unknown>> = {
      text: { text: 'hi' },
      sticker: { src: 'star' },
      model: { src: { shape: 'torus' } },
      faceTexture: { src: 'makeup' },
      morph: {},
      warp: { kind: 'bulge', anchor: 'leftEye' },
      color: {},
      shader: { src: 'assets/fx.frag' },
      canvas: { width: 256, height: 128 },
    }
    for (const l of BUILTIN_LAYERS) {
      const layer = { type: l.type, ...minimal[l.type] }
      expect(Value.Check(l.schema, layer)).toBe(true)
      expect(Value.Check(l.schema, { ...layer, colour: '#fff' })).toBe(false)
    }
  })
})

describe('morph (spec §6.3, #50)', () => {
  const schema = def('morph').schema
  const ok = (layer: Record<string, unknown>) => Value.Check(schema, { type: 'morph', ...layer })

  it('takes one or several face anchors, a centre, a radius or an ellipsoid, an offset and a scale', () => {
    expect(ok({ anchor: 'noseTip', center: [0, -0.3, 0], radius: 1.1, offset: [0, -0.05, 0.55], scale: [1.3, 1, 1] })).toBe(true)
    expect(ok({ anchor: ['leftEye', 'rightEye'], radius: [0.4, 0.3, 0.4], scale: 1.4, faces: 'first' })).toBe(true)
    expect(ok({ offset: { param: 'snout' }, scale: { bind: 'face.blendshapes.jawOpen', range: [0, 1], to: [1, 1.5] } })).toBe(true)
    expect(ok({ anchor: [] })).toBe(false)
  })

  it('bounds each value: centre ±2, radius above 0 up to 3, offset ±1, scale 0.5 to 2', () => {
    expect(ok({ center: [2, -2, 2] })).toBe(true)
    expect(ok({ center: [0, 2.1, 0] })).toBe(false)
    expect(ok({ radius: 3 })).toBe(true)
    expect(ok({ radius: 0 })).toBe(false)
    expect(ok({ radius: [1, 0, 1] })).toBe(false)
    expect(ok({ radius: [1, 3.5, 1] })).toBe(false)
    expect(ok({ offset: [1, -1, 1] })).toBe(true)
    expect(ok({ offset: [0, 0, 1.2] })).toBe(false)
    expect(ok({ scale: 0.5 })).toBe(true)
    expect(ok({ scale: 0.4 })).toBe(false)
    expect(ok({ scale: [1, 2.5, 1] })).toBe(false)
  })

  it('has no anchoring properties of objects', () => {
    for (const prop of ['rotation', 'size', 'orient', 'follow', 'overlay']) expect(ok({ [prop]: 1 })).toBe(false)
  })
})
