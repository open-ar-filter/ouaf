import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BLENDSHAPES_STRIDE, CANONICAL_MESH, FACE_MESH_VERTICES, MATRIX_STRIDE, blendshapeIndex, createFaceFrame, memorySource,
  type FaceFrame, type MorphFace,
} from '@ouaf/core'
import { createRegistry, extendRegistry, validateManifest } from '@ouaf/spec'
import { MorphPass } from '../../core/src/layers/morph/pass.ts'
import { bytesPerCall } from '../../core/test/allocation.ts'
import { fakeTrackerPlugin, frameImage, installBrowserGlobals, nodeEngine } from '../../core/test/engine-harness.ts'
import { CARICATURE_CONTRIBUTION, caricaturePlugin } from '../src/index.ts'
import { EXPRESSION_FLOOR, FEATURE_WEIGHTS, FIRST_STEP, MAX_STEP, MEAN_SECONDS, MeanFaces, neutralWeight } from '../src/mean-face.ts'

const FLOATS = FACE_MESH_VERTICES * 3
const JAW_OPEN = blendshapeIndex('jawOpen')
const LOOK_IN = blendshapeIndex('eyeLookInLeft')
/** The middle of the upper lip: a feature, moved by the whole mean. */
const LIP = 13

/** A face of `maxFaces` slots, frontal (pose matrix turned by `yawDeg`), with blendshapes `shapes`. */
function frame(maxFaces = 1, yawDeg = 0, shapes: Record<number, number> = {}): FaceFrame {
  const faces = createFaceFrame(maxFaces)
  faces.count = maxFaces
  const a = (yawDeg * Math.PI) / 180
  for (let f = 0; f < maxFaces; f++) {
    const m = f * MATRIX_STRIDE
    // Column-major rotation about y, scaled like a pose matrix (cm).
    faces.matrices.set([Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, -50, 1].map((v, i) => (i < 12 ? v * 1.3 : v)), m)
    for (const [i, v] of Object.entries(shapes)) faces.blendshapes[f * BLENDSHAPES_STRIDE + Number(i)] = v
  }
  return faces
}

/** The neutral face moved by `deviation` (person frame), as `MorphFace.local` gives it (mirrored: x negated). */
function local(deviation: (v: number, axis: number) => number, mirrored = false): Float32Array {
  const out = new Float32Array(FLOATS)
  for (let i = 0; i < FLOATS; i++) {
    const person = CANONICAL_MESH[i]! + deviation(Math.floor(i / 3), i % 3)
    out[i] = mirrored && i % 3 === 0 ? -person : person
  }
  return out
}

/** The nose 0.1 face unit further out, the upper lip 0.05 lower: a person's own shape. */
const OWN = (v: number, axis: number) => (v === 1 && axis === 2 ? 0.1 : v === LIP && axis === 1 ? -0.05 : 0)

function morphFace(init: Partial<MorphFace> & { local: Float32Array }): MorphFace {
  return { faces: frame(), slot: 0, id: 1, mirrored: false, time: 0, ...init }
}

const moveOf = (means: MeanFaces, slot: number, gain = 1, mirrored = false) => {
  const out = new Float32Array(FLOATS)
  means.writeMove(slot, gain, mirrored, out)
  return out
}

describe('neutralWeight: how much a frame teaches the mean', () => {
  const weight = (faces: FaceFrame) => {
    const out = new Float64Array(1)
    neutralWeight(morphFace({ faces, local: new Float32Array(FLOATS) }), out)
    return out[0]!
  }

  it('is 1 for a neutral face towards the camera, less with an expression, down to EXPRESSION_FLOOR', () => {
    expect(weight(frame())).toBeCloseTo(1, 6)
    expect(weight(frame(1, 0, { [JAW_OPEN]: 0.3 }))).toBeCloseTo(0.25, 6)
    expect(weight(frame(1, 0, { [JAW_OPEN]: 0.6 }))).toBeCloseTo(EXPRESSION_FLOOR, 6)
    expect(weight(frame(1, 0, { [JAW_OPEN]: 0.9 }))).toBeCloseTo(EXPRESSION_FLOOR, 6)
    // Where the eyes look does not count.
    expect(weight(frame(1, 0, { [LOOK_IN]: 0.9 }))).toBeCloseTo(1, 6)
  })

  it('falls from a turn of 20° to none at 45°; without a pose, only the expression counts', () => {
    expect(weight(frame(1, 15))).toBeCloseTo(1, 6)
    const at30 = weight(frame(1, 30))
    expect(at30).toBeGreaterThan(0.2)
    expect(at30).toBeLessThan(0.9)
    expect(weight(frame(1, -50))).toBe(0)
    const none = frame()
    none.matrices.fill(0)
    expect(weight(none)).toBe(1)
  })
})

describe('MeanFaces: the person\'s own shape over time', () => {
  it('learns the difference from the neutral face, from the first frame on (a photo is enough)', () => {
    const means = new MeanFaces(1)
    const strength = new Float64Array(1)
    const own = local(OWN)
    const slot = means.learn(morphFace({ local: own, time: 0 }), strength)
    expect(strength[0]).toBeCloseTo(FIRST_STEP, 6)
    // The first frame counts fully.
    expect(moveOf(means, slot)[5]).toBeCloseTo(0.1, 6)
    for (let i = 1; i <= 30; i++) means.learn(morphFace({ local: own, time: i / 30 }), strength)
    expect(strength[0]).toBeCloseTo(FIRST_STEP + 1, 6)
    const move = moveOf(means, slot, 2)
    expect(move[5]).toBeCloseTo(0.2, 5)
    expect(move[LIP * 3 + 1]).toBeCloseTo(-0.1, 5)
    expect(move[0]).toBeCloseTo(0, 6)
  })

  it('moves the features fully and leaves the outline of the face in place', () => {
    expect(FEATURE_WEIGHTS[1]).toBe(1) // nose tip
    expect(FEATURE_WEIGHTS[LIP]).toBe(1)
    expect(FEATURE_WEIGHTS[159]).toBeGreaterThan(0.9) // an upper eyelid
    expect(FEATURE_WEIGHTS[10]).toBe(0) // top of the forehead
    expect(FEATURE_WEIGHTS[152]).toBe(0) // chin
    expect(FEATURE_WEIGHTS[234]).toBe(0) // side of the face
    const means = new MeanFaces(1)
    means.learn(morphFace({ local: local(() => 0.1), time: 0 }), new Float64Array(1))
    const move = moveOf(means, 0)
    expect(move[152 * 3 + 1]).toBe(0)
    expect(move[1 * 3 + 1]).toBeCloseTo(0.1, 6)
  })

  it('averages the tracking noise out', () => {
    const means = new MeanFaces(1)
    const strength = new Float64Array(1)
    let slot = 0
    for (let i = 0; i < 90; i++) {
      // ±0.03 face unit on every vertex, alternating: what one frame would exaggerate.
      const n = i % 2 === 0 ? 0.03 : -0.03
      slot = means.learn(morphFace({ local: local((v, axis) => OWN(v, axis) + n), time: i / 30 }), strength)
    }
    const move = moveOf(means, slot)
    expect(move[5]).toBeCloseTo(0.1, 2)
    expect(Math.abs(move[300]!)).toBeLessThan(0.002)
  })

  it('learns little from an expression, nothing from a turned head', () => {
    const means = new MeanFaces(1)
    const strength = new Float64Array(1)
    const own = local(OWN)
    for (let i = 0; i < 30; i++) means.learn(morphFace({ local: own, time: i / 30 }), strength)
    const before = moveOf(means, 0)
    // A wide open mouth for a second: the lip far lower, which the mean must not take.
    const open = local((v, axis) => (v === LIP && axis === 1 ? -0.5 : OWN(v, axis)))
    for (let i = 30; i < 60; i++) means.learn(morphFace({ local: open, time: i / 30, faces: frame(1, 0, { [JAW_OPEN]: 0.8 }) }), strength)
    const lip = LIP * 3 + 1
    const learnt = moveOf(means, 0)[lip]! - before[lip]!
    // A second of open mouth moves the lip of the mean by under a tenth of the open mouth's 0.45.
    expect(learnt).toBeLessThan(0)
    expect(-learnt).toBeLessThan(0.045)
    const after = moveOf(means, 0)
    for (let i = 60; i < 90; i++) means.learn(morphFace({ local: open, time: i / 30, faces: frame(1, 60) }), strength)
    expect(moveOf(means, 0)).toEqual(after)
  })

  it('follows a change with a time constant of MEAN_SECONDS', () => {
    const means = new MeanFaces(1)
    const strength = new Float64Array(1)
    let t = 0
    for (; t < 10; t += 1 / 30) means.learn(morphFace({ local: local(() => 0), time: t }), strength)
    const end = t + MEAN_SECONDS
    for (; t < end; t += 1 / 30) means.learn(morphFace({ local: local(OWN), time: t }), strength)
    // 1 − 1/e of the way after one time constant.
    expect(moveOf(means, 0)[5]! / 0.1).toBeCloseTo(1 - Math.exp(-1), 1)
  })

  it('counts a pause as MAX_STEP at most, and a repeated frame as nothing', () => {
    const run = (times: number[]) => {
      const means = new MeanFaces(1)
      const strength = new Float64Array(1)
      for (const time of times) means.learn(morphFace({ local: local(OWN), time }), strength)
      return strength[0]!
    }
    expect(run([0, 10])).toBeCloseTo(FIRST_STEP + MAX_STEP, 6)
    expect(run([0, 0, 0])).toBeCloseTo(FIRST_STEP, 6)
  })

  it('keeps the mean in the person\'s frame: mirroring the display does not change it', () => {
    const means = new MeanFaces(1)
    const strength = new Float64Array(1)
    const right = (v: number, axis: number) => (v === 1 && axis === 0 ? 0.08 : 0)
    for (let i = 0; i < 30; i++) means.learn(morphFace({ local: local(right, i % 2 === 1), mirrored: i % 2 === 1, time: i / 30 }), strength)
    expect(moveOf(means, 0)[3]).toBeCloseTo(0.08, 6)
    // On a mirrored display, the move is drawn with x negated, as `local` is.
    expect(moveOf(means, 0, 1, true)[3]).toBeCloseTo(-0.08, 6)
  })

  it('keeps one mean per face id, gives a new face an empty one, and forgets on reset or when time goes back', () => {
    const means = new MeanFaces(2)
    const strength = new Float64Array(1)
    const a = means.learn(morphFace({ local: local(OWN), id: 4, time: 0 }), strength)
    const b = means.learn(morphFace({ local: local(() => 0.02), id: 9, time: 0 }), strength)
    expect(a).not.toBe(b)
    expect(means.learn(morphFace({ local: local(OWN), id: 4, time: 1 / 30 }), strength)).toBe(a)
    // A third face takes the slot used least recently (id 9), empty.
    const c = means.learn(morphFace({ local: local(() => 0), id: 12, time: 2 / 30 }), strength)
    expect(c).toBe(b)
    expect(strength[0]).toBeCloseTo(FIRST_STEP, 6)
    expect(moveOf(means, c).every((v) => v === 0)).toBe(true)

    // Time going back: the face starts over.
    means.learn(morphFace({ local: local(() => 0), id: 4, time: 0 }), strength)
    expect(strength[0]).toBeCloseTo(FIRST_STEP, 6)
    expect(moveOf(means, a).every((v) => v === 0)).toBe(true)

    means.reset()
    expect(moveOf(means, a).every((v) => v === 0)).toBe(true)
    means.learn(morphFace({ local: local(OWN), id: 4, time: 5 }), strength)
    expect(strength[0]).toBeCloseTo(FIRST_STEP, 6)
  })

  it('does not allocate per frame', () => {
    const means = new MeanFaces(2)
    const strength = new Float64Array(1)
    const face = morphFace({ local: local(OWN) })
    const mutable = face as { time: number }
    const out = new Float32Array(FLOATS)
    const bytes = bytesPerCall(() => {
      mutable.time += 1 / 30
      const slot = means.learn(face, strength)
      means.writeMove(slot, strength[0]!, false, out)
    }, { warmup: 3_000, calls: 1_000 })
    expect(bytes).toBeLessThan(1)
  }, 60_000)
})

describe('the vocabulary', () => {
  const reg = () => {
    const r = createRegistry()
    extendRegistry(r, CARICATURE_CONTRIBUTION, { official: true })
    return r
  }
  const manifest = (layer: Record<string, unknown>, requires: Record<string, unknown> = { face: true, plugins: ['caricature@^1'] }) => ({
    ouaf: '1', id: 'c', name: 'c', version: '1.0.0', license: 'CC0-1.0', requires, layers: [{ type: 'caricature', ...layer }],
  })

  it('accepts amount, faces and the common properties, and needs the plugin and face tracking', () => {
    const ok = validateManifest(manifest({ amount: { param: 'a' }, faces: 'first', opacity: 0.5, id: 'x' }), reg())
    // `a` is not declared: the only error is that.
    expect(ok.errors.map((e) => e.path)).toEqual(['/layers/0/amount/param'])
    expect(validateManifest(manifest({ amount: 1.5 }), reg()).errors).toEqual([])
    expect(validateManifest(manifest({ amount: 3 }), reg()).errors.map((e) => e.path)).toEqual(['/layers/0/amount'])
    expect(validateManifest(manifest({ anchor: 'noseTip' }), reg()).errors).not.toEqual([])
    expect(validateManifest(manifest({}, { face: true }), reg()).errors.map((e) => e.code)).toContain('missing-plugin')
    const noFace = validateManifest(manifest({}, { plugins: ['caricature@^1'] }), reg())
    expect(noFace.errors.map((e) => `${e.path} ${e.message}`).join()).toMatch(/^\/requires .*face/)
  })
})

describe('the caricature layer in the engine', () => {
  beforeEach(() => void installBrowserGlobals())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const filter = () =>
    memorySource({
      manifest: {
        ouaf: '1', id: 'caricature', name: 'c', version: '1.0.0', license: 'CC0-1.0',
        requires: { face: true, plugins: ['caricature@^1'] },
        params: { amount: { type: 'number', default: 1, min: -1, max: 2 } },
        layers: [{ type: 'caricature', amount: { param: 'amount' } }],
      },
    })

  it('moves the face from its first frame, not at amount 0, and starts over on a new run', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine, view, errors } = nodeEngine({ plugins: [tracker.plugin, caricaturePlugin] })
    const resets = vi.spyOn(MeanFaces.prototype, 'reset')
    const handle = await engine.addFilter(filter())
    // Even mid-expression: a photo of a laughing face is a caricature too.
    tracker.state.jawOpen = 0.8
    await engine.pushFrame(frameImage(), 0)
    const pass = view.rendered.at(-1)!.warp[0] as MorphPass
    expect(pass).toBeInstanceOf(MorphPass)
    expect(pass.active).toBe(true)
    tracker.state.jawOpen = 0
    for (let i = 1; i < 6; i++) await engine.pushFrame(frameImage(), i / 30)
    expect(pass.active).toBe(true)

    handle.setParam('amount', 0)
    await engine.pushFrame(frameImage(), 6 / 30)
    expect(pass.active).toBe(false)
    handle.setParam('amount', 1)

    // A seek back: the engine resets the layer, which learns the face again.
    const before = resets.mock.calls.length
    await engine.pushFrame(frameImage(), 0)
    expect(resets.mock.calls.length).toBeGreaterThan(before)
    expect(errors).toEqual([])
    engine.dispose()
  })
})
