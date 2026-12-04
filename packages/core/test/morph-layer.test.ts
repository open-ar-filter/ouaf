/**
 * The `morph` layer type (spec §6.3) and the face as drawn (spec §5.5) in Node: what the layer adds to the field,
 * how anchors and landmarks follow the drawn face, and what each consumer of the engine reads (tracked or drawn).
 * The pixels are the browser tests' (`e2e/morph.spec.ts`).
 */
import { Matrix4, PerspectiveCamera, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LANDMARK_ANCHORS } from '../src/anchors.ts'
import { FACE_MESH_VERTICES, writeFaceMesh } from '../src/anchoring/face-mesh.ts'
import { cameraToVideo, estimateFacePoses, FACE_CAMERA_FOV_Y_DEG } from '../src/anchoring/face-pose.ts'
import { FaceShape, SHAPE_STRIDE } from '../src/anchoring/face-shape.ts'
import { FACE_HOLES } from '../src/anchoring/face-uv.ts'
import { DrawnAnchors, FaceAnchors } from '../src/engine/anchor-provider.ts'
import { hostMorph } from '../src/engine/morph-host.ts'
import { memorySource } from '../src/engine/assets.ts'
import type { FrameContext, LayerContext, LayerDecl, MorphFace, ObjectLayer } from '../src/engine/layer-type.ts'
import type { OuafPlugin } from '../src/engine/plugin.ts'
import { createFaceFrame, LANDMARKS_STRIDE, type FaceFrame } from '../src/face.ts'
import { copyFaceFrame } from '../src/face-frame-buffer.ts'
import { OCCLUDER_VERTICES, writeHeadOccluder } from '../src/layers/model/occluder.ts'
import { MORPH_VALUES, addRegionMorph, morphAnchor } from '../src/layers/morph/field.ts'
import { morphPlugin } from '../src/layers/morph/index.ts'
import { createMorphLayer } from '../src/layers/morph/layer.ts'
import { FrameDataBuilder } from '../src/script/frame-data.ts'
import { FaceBindingData } from '../src/bindings/face-data.ts'
import { Scene } from 'three'
import { bytesPerCall } from './allocation.ts'
import { fakeTrackerPlugin, frameImage, installBrowserGlobals, manifest, nodeEngine } from './engine-harness.ts'
import { writeSyntheticMesh, type SyntheticPose } from './synthetic-face.ts'

const WIDTH = 1280
const HEIGHT = 720
const camera = () => new PerspectiveCamera(FACE_CAMERA_FOV_Y_DEG, WIDTH / HEIGHT, 1, 10000)

function faceAt(pose: SyntheticPose, count = 1): FaceFrame {
  const faces = createFaceFrame(count)
  faces.count = count
  for (let f = 0; f < count; f++) writeSyntheticMesh(faces, f, pose)
  estimateFacePoses(faces)
  return faces
}

/** A shape of `faces` with the nose tip pushed by `offset` (face units, head frame), region of radius 1. */
function pushedNose(faces: FaceFrame, mirrored: boolean, offset: [number, number, number]): FaceShape {
  const shape = new FaceShape(faces.maxFaces)
  shape.begin(faces, mirrored)
  const values = new Float64Array(MORPH_VALUES)
  values.set([0, 0, 0, 1, 1, 1, ...offset, 1, 1, 1])
  for (let f = 0; f < faces.count; f++) {
    if (!shape.usable(f)) continue
    const field = new Float32Array(SHAPE_STRIDE)
    addRegionMorph(field, morphAnchor('noseTip'), mirrored, values)
    shape.add(f, field, Float64Array.of(1))
    shape.finish(f)
  }
  return shape
}

const position = (m: Matrix4) => new Vector3().setFromMatrixPosition(m)

describe('the drawn face (spec §5.5)', () => {
  for (const mirrored of [false, true]) {
    it(`moves an anchor by the mean move of its landmarks, in camera space${mirrored ? ' (mirrored)' : ''}`, () => {
      const faces = faceAt({ yaw: 25, t: [3, -2, -50] })
      const shape = pushedNose(faces, mirrored, [0.1, 0, 0.5])
      const tracked = new FaceAnchors(faces, camera())
      tracked.setFrame(faces, Int32Array.of(7), mirrored)
      const drawn = new DrawnAnchors(tracked, shape)
      const a = new Matrix4()
      const b = new Matrix4()
      for (const follow of ['rigid', 'expression'] as const) {
        expect(tracked.face(0, 'noseTip', follow, a)).toBe(true)
        expect(drawn.face(0, 'noseTip', follow, b)).toBe(true)
        // The move is the field of the tip (landmark 1) through the head frame: 0.5 face unit towards the camera…
        const h = shape.head(0)
        const field = shape.field(0)
        const expected = new Vector3(
          h[0]! * field[3]! + h[4]! * field[4]! + h[8]! * field[5]!,
          h[1]! * field[3]! + h[5]! * field[4]! + h[9]! * field[5]!,
          h[2]! * field[3]! + h[6]! * field[4]! + h[10]! * field[5]!,
        )
        const moved = position(b).sub(position(a))
        expect(moved.distanceTo(expected)).toBeLessThan(1e-4)
        expect(expected.length()).toBeGreaterThan(3) // ≈ 0.51 face unit, in cm
        // … and only translated: the axes are the head's.
        for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) expect(b.elements[i]).toBe(a.elements[i])
      }
      // On a frontal face, a +x offset moves the tip to the right of the screen, mirrored or not.
      const front = faceAt({})
      const right = new FaceAnchors(front, camera())
      right.setFrame(front, Int32Array.of(7), mirrored)
      const t = new Matrix4()
      right.face(0, 'noseTip', 'rigid', a)
      new DrawnAnchors(right, pushedNose(front, mirrored, [0.3, 0, 0])).face(0, 'noseTip', 'rigid', t)
      const proj = camera().projectionMatrix
      expect(position(t).applyMatrix4(proj).x).toBeGreaterThan(position(a).applyMatrix4(proj).x)
    })
  }

  it('never moves head, a far anchor, an unknown anchor or the screen frame; ids are the tracked ones', () => {
    const faces = faceAt({})
    const shape = pushedNose(faces, false, [0, 0, 0.5])
    const tracked = new FaceAnchors(faces, camera())
    tracked.setFrame(faces, Int32Array.of(4), false)
    const drawn = new DrawnAnchors(tracked, shape)
    const a = new Matrix4()
    const b = new Matrix4()
    for (const anchor of ['head', 'forehead']) {
      tracked.face(0, anchor, 'auto', a)
      drawn.face(0, anchor, 'auto', b)
      expect(b.elements).toEqual(a.elements)
    }
    expect(drawn.face(0, 'leftShoulder', 'auto', b)).toBe(false)
    expect(drawn.face(1, 'noseTip', 'auto', b)).toBe(false)
    tracked.screen(a)
    drawn.screen(b)
    expect(b.elements).toEqual(a.elements)
    expect(drawn.id(0)).toBe(4)
  })

  it('is the tracked face without a morph', () => {
    const faces = faceAt({ yaw: -30 })
    const shape = new FaceShape(1)
    shape.begin(faces, false)
    shape.usable(0)
    shape.finish(0)
    const tracked = new FaceAnchors(faces, camera())
    tracked.setFrame(faces, Int32Array.of(1), false)
    const drawn = new DrawnAnchors(tracked, shape)
    const a = new Matrix4()
    const b = new Matrix4()
    for (const anchor of Object.keys(LANDMARK_ANCHORS)) {
      tracked.face(0, anchor, 'auto', a)
      drawn.face(0, anchor, 'auto', b)
      expect(b.elements).toEqual(a.elements)
    }
    const out = Float64Array.of(9, 9, 9)
    shape.anchorMove(0, [1], out)
    expect([...out]).toEqual([0, 0, 0])
    const landmarks = Float32Array.from(faces.landmarks)
    shape.writeLandmarks(0, landmarks)
    expect(landmarks).toEqual(faces.landmarks)
  })

  for (const mirrored of [false, true]) {
    it(`moves the landmarks to the projection of the drawn mesh${mirrored ? ' (mirrored)' : ''}`, () => {
      const faces = faceAt({ yaw: 30, pitch: -10, t: [4, 2, -45] })
      const shape = pushedNose(faces, mirrored, [0.2, -0.1, 0.6])
      const drawn = copyFaceFrame(faces, createFaceFrame(1))
      shape.writeLandmarks(0, drawn.landmarks)
      const L = faces.landmarks
      const D = drawn.landmarks
      const p = shape.drawn(0)
      const tracked = new Float32Array(SHAPE_STRIDE)
      writeFaceMesh(faces, 0, tracked)
      // Depth per unit of relative z, from the tracked mesh (linear in it).
      const slope = (tracked[1 * 3 + 2]! - tracked[234 * 3 + 2]!) / (L[1 * 3 + 2]! - L[234 * 3 + 2]!)
      const v = { x: 0, y: 0, z: 0 }
      let moved = 0
      for (let i = 0; i < FACE_MESH_VERTICES; i++) {
        cameraToVideo(faces, mirrored ? -p[i * 3]! : p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!, v)
        expect(D[i * 3]).toBeCloseTo(v.x, 4)
        expect(D[i * 3 + 1]).toBeCloseTo(v.y, 4)
        expect(D[i * 3 + 2]! - L[i * 3 + 2]!).toBeCloseTo((p[i * 3 + 2]! - tracked[i * 3 + 2]!) / slope, 4)
        if (Math.abs(D[i * 3]! - L[i * 3]!) > 1e-3) moved++
      }
      expect(moved).toBeGreaterThan(20)
      // The pushed tip comes closer: smaller z.
      expect(D[3 + 2]).toBeLessThan(L[3 + 2]!)
      // Each iris moves with its eye's contour; the right iris (468–472) with the right eye (33, 133).
      for (const [first, contour] of [[468, FACE_HOLES.rightEye], [473, FACE_HOLES.leftEye]] as const) {
        for (let k = 0; k < 3; k++) {
          const mean = contour.reduce((s, c) => s + D[c * 3 + k]! - L[c * 3 + k]!, 0) / contour.length
          for (let j = first; j < first + 5; j++) expect(D[j * 3 + k]! - L[j * 3 + k]!).toBeCloseTo(mean, 6)
        }
      }
      // Other faces' slices are left alone.
      expect(D.subarray(LANDMARKS_STRIDE)).toEqual(L.subarray(LANDMARKS_STRIDE))
    })
  }

  it('gives the head occluder the drawn mesh', () => {
    const faces = faceAt({ yaw: 20 })
    const shape = pushedNose(faces, true, [0, 0, 0.6])
    const head = new Matrix4()
    const anchors = new FaceAnchors(faces, camera())
    anchors.setFrame(faces, Int32Array.of(1), true)
    anchors.face(0, 'head', 'rigid', head)
    const plain = new Float32Array(OCCLUDER_VERTICES * 3)
    const morphed = new Float32Array(OCCLUDER_VERTICES * 3)
    expect(writeHeadOccluder(faces, 0, true, head.elements, plain)).toBe(true)
    expect(writeHeadOccluder(faces, 0, true, head.elements, morphed, shape.drawn(0))).toBe(true)
    // The tip is nearer the camera on the morphed occluder; a far vertex (the back of the head) does not move.
    expect(morphed[3 + 2]! - plain[3 + 2]!).toBeGreaterThan(2)
    const last = (OCCLUDER_VERTICES - 1) * 3
    expect(morphed.slice(last, last + 3)).toEqual(plain.slice(last, last + 3))
    // With a field of zeros the drawn mesh is the tracked one, mirrored like it.
    const still = pushedNose(faces, true, [0, 0, 0])
    expect(still.morphed(0)).toBe(false)
    const tracked = new Float32Array(OCCLUDER_VERTICES * 3)
    shape.begin(faces, true)
    shape.usable(0)
    writeHeadOccluder(faces, 0, true, head.elements, tracked, shape.tracked(0))
    for (let i = 0; i < FACE_MESH_VERTICES * 3; i++) expect(tracked[i]).toBeCloseTo(plain[i]!, 3)
  })

  it('gives scripts the drawn landmarks and anchors, the tracked landmarks and blendshapes', () => {
    const faces = faceAt({})
    faces.blendshapes[3] = 0.25
    const shape = pushedNose(faces, false, [0, 0, 0.5])
    const drawnFaces = copyFaceFrame(faces, createFaceFrame(1))
    shape.writeLandmarks(0, drawnFaces.landmarks)
    drawnFaces.blendshapes[3] = 0.9 // not read: blendshapes describe the person
    const tracked = new FaceAnchors(faces, camera())
    tracked.setFrame(faces, Int32Array.of(3), false)
    const cam = camera()
    cam.updateProjectionMatrix()
    const builder = new FrameDataBuilder(['face.landmarks', 'face.trackedLandmarks', 'face.anchors', 'face.blendshapes'], ['noseTip', 'head'])
    const source = (anchors: FaceAnchors | DrawnAnchors) => ({
      faces: drawnFaces,
      trackedFaces: faces,
      anchors,
      bindingData: new FaceBindingData(faces),
      camera: cam,
      videoToClip: { ax: 2, bx: -1, ay: -2, by: 1 },
      aspect: WIDTH / HEIGHT,
    })
    const plain = structuredClone(builder.build(source(tracked)))
    const built = builder.build(source(new DrawnAnchors(tracked, shape)))
    const face = built.faces[0]!
    expect(face.landmarks![1 * 3 + 2]).toBeLessThan(face.trackedLandmarks![1 * 3 + 2]!)
    expect([...face.trackedLandmarks!]).toEqual([...plain.faces[0]!.trackedLandmarks!])
    expect(face.anchors!.noseTip).not.toEqual(plain.faces[0]!.anchors!.noseTip)
    expect(face.anchors!.head).toEqual(plain.faces[0]!.anchors!.head)
    expect(built.blendshapes![3]).toBe(0.25)
  })
})

/** A layer context for `createMorphLayer`, with a `face.slot` data path (slot + 1) and number params. */
function context(params: Record<string, unknown> = {}, maxFaces = 2) {
  const warnings: string[] = []
  const ctx: LayerContext = {
    filterId: 'test',
    renderer: {} as LayerContext['renderer'],
    view: { camera: camera() },
    assets: {} as LayerContext['assets'],
    params: {} as LayerContext['params'],
    bindings: {
      data: {
        resolve: (path) => (path === 'face.slot' ? { type: 'number', perFace: true, read: (face, out, i) => void (out[i] = face + 1) } : undefined),
      },
      params: { type: (n) => (n in params ? (typeof params[n] === 'number' ? 'number' : typeof params[n] === 'boolean' ? 'boolean' : 'select') : undefined), get: (n) => params[n] as never },
    },
    maxFaces,
    random: Math.random,
    warn: (m) => void warnings.push(m),
  }
  return { ctx, warnings }
}

/** The frame a morph layer's `update` reads: `count` frontal faces with ids 1, 2… */
function morphFrame(faces: FaceFrame): FrameContext {
  const anchors = new FaceAnchors(faces, camera())
  anchors.setFrame(faces, Int32Array.from({ length: faces.count }, (_, i) => i + 1), false)
  return { time: 0, now: 0, dt: 16, faces, anchors, trackedAnchors: anchors, drawnFaces: faces, drawnMesh: () => undefined, width: WIDTH, height: HEIGHT, mirrored: false }
}

const morphFace = (faces: FaceFrame, slot: number, mirrored = false): MorphFace => ({ faces, slot, id: slot + 1, mirrored, time: 0, local: new Float32Array(SHAPE_STRIDE) })

/** The built-in layer as the engine runs it, with the common properties of a face morph (`morph-host.ts`). */
const hosted = (decl: LayerDecl, ctx: LayerContext) => hostMorph(createMorphLayer(decl, ctx), decl, ctx)

describe('morph layer', () => {
  it('adds the region of each anchor, as the field does, and writes its opacity', () => {
    const { ctx } = context({ fade: 0.4 })
    const layer = hosted(
      { type: 'morph', anchor: ['noseTip', 'chin'], center: [0, -0.1, 0], radius: [0.8, 1, 0.9], offset: [0, 0, 0.4], scale: 1.2, opacity: { param: 'fade' } } as LayerDecl,
      ctx,
    )
    expect(layer.layer.kind).toBe('morph')
    expect(layer.layer.stage).toBe('warp')
    const faces = faceAt({}, 1)
    layer.update(morphFrame(faces))
    for (const mirrored of [false, true]) {
      const out = new Float32Array(SHAPE_STRIDE)
      const opacity = Float64Array.of(1)
      expect(layer.displace(morphFace(faces, 0, mirrored), out, opacity)).toBe(true)
      expect(opacity[0]).toBeCloseTo(0.4, 6)
      const expected = new Float32Array(SHAPE_STRIDE)
      const values = new Float64Array(MORPH_VALUES)
      values.set([0, -0.1, 0, 0.8, 1, 0.9, 0, 0, 0.4, 1.2, 1.2, 1.2])
      addRegionMorph(expected, morphAnchor('noseTip'), mirrored, values)
      addRegionMorph(expected, morphAnchor('chin'), mirrored, values)
      expect(out).toEqual(expected)
    }
    layer.layer.dispose()
  })

  it('defaults to a region of radius 1 on head, moving nothing', () => {
    const { ctx } = context()
    const layer = hosted({ type: 'morph' } as LayerDecl, ctx)
    const faces = faceAt({})
    layer.update(morphFrame(faces))
    const out = new Float32Array(SHAPE_STRIDE)
    expect(layer.displace(morphFace(faces, 0), out, Float64Array.of(1))).toBe(true)
    expect(out.every((v) => v === 0)).toBe(true)
  })

  it('evaluates its bindings per face', () => {
    const { ctx } = context()
    const layer = hosted(
      { type: 'morph', anchor: 'noseTip', offset: [0, 0, 0.5], opacity: { bind: 'face.slot', range: [1, 2], to: [0.2, 0.6] }, radius: { bind: 'face.slot', range: [1, 2], to: [1, 2] } } as unknown as LayerDecl,
      ctx,
    )
    const faces = faceAt({}, 2)
    layer.update(morphFrame(faces))
    const run = (slot: number) => {
      const out = new Float32Array(SHAPE_STRIDE)
      const opacity = Float64Array.of(1)
      layer.displace(morphFace(faces, slot), out, opacity)
      return { opacity: opacity[0]!, moved: out.filter((v, i) => i % 3 === 2 && v > 0).length }
    }
    expect(run(0).opacity).toBeCloseTo(0.2, 6)
    expect(run(1).opacity).toBeCloseTo(0.6, 6)
    // Radius 2 on the second face: a larger region.
    expect(run(1).moved).toBeGreaterThan(run(0).moved)
  })

  it('applies to the faces it selects, and not while hidden or with an empty region', () => {
    const faces = faceAt({}, 2)
    const run = (decl: Record<string, unknown>, params: Record<string, unknown> = {}) => {
      const { ctx } = context(params)
      const layer = hosted({ type: 'morph', anchor: 'noseTip', offset: [0, 0, 0.5], ...decl } as LayerDecl, ctx)
      layer.update(morphFrame(faces))
      return [0, 1].map((slot) => layer.displace(morphFace(faces, slot), new Float32Array(SHAPE_STRIDE), Float64Array.of(1)))
    }
    expect(run({})).toEqual([true, true])
    expect(run({ faces: 'first' })).toEqual([true, false])
    expect(run({ faces: 1 })).toEqual([true, false])
    expect(run({ faces: 'largest' }).filter(Boolean)).toHaveLength(1)
    expect(run({ visible: false })).toEqual([false, false])
    expect(run({ visible: { param: 'on' } }, { on: false })).toEqual([false, false])
    expect(run({ radius: { param: 'r' } }, { r: 0 })).toEqual([false, false])
    // Beyond the tracked faces of the frame: nothing.
    const { ctx } = context()
    const layer = hosted({ type: 'morph' } as LayerDecl, ctx)
    layer.update(morphFrame(faceAt({}, 1)))
    expect(layer.displace(morphFace(faces, 1), new Float32Array(SHAPE_STRIDE), Float64Array.of(1))).toBe(false)
  })

  it('warns once for an anchor that is not on the face mesh, and places no region there', () => {
    const { ctx, warnings } = context()
    const layer = hosted({ type: 'morph', id: 'snout', anchor: ['leftShoulder'], offset: [0, 0, 0.5] } as unknown as LayerDecl, ctx)
    expect(warnings).toEqual(['test: layer "snout".anchor "leftShoulder" is not a face anchor of the face mesh: no region is placed on it.'])
    const faces = faceAt({})
    layer.update(morphFrame(faces))
    expect(layer.displace(morphFace(faces, 0), new Float32Array(SHAPE_STRIDE), Float64Array.of(1))).toBe(false)
  })

  it('does not allocate per frame', () => {
    const { ctx } = context({ amount: 0.5 })
    const layer = hosted(
      { type: 'morph', anchor: ['noseTip', 'forehead'], center: [0, -0.3, 0], radius: 1.1, offset: [0, -0.05, 0.55], scale: [1.3, 1, 1], opacity: { param: 'amount' } } as LayerDecl,
      ctx,
    )
    const faces = faceAt({ yaw: 10 })
    const frame = morphFrame(faces)
    const face = morphFace(faces, 0)
    const out = new Float32Array(SHAPE_STRIDE)
    const opacity = new Float64Array(1)
    const bytes = bytesPerCall(() => {
      layer.update(frame)
      out.fill(0)
      layer.displace(face, out, opacity)
    }, { warmup: 3_000, calls: 1_000 })
    expect(bytes).toBeLessThan(1)
  }, 60_000)
})

describe('the morph layer in the engine', () => {
  beforeEach(() => void installBrowserGlobals())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** An object layer that records, at each update, where the drawn and tracked faces put the nose tip. */
  function probePlugin() {
    const seen: Array<{ drawn: number[]; tracked: number[]; mesh: boolean; landmark: number; trackedLandmark: number }> = []
    const plugin: OuafPlugin = {
      name: 'probe',
      version: '1.0.0',
      vocabulary: { layers: [{ type: 'probe:nose', schema: { type: 'object' } as never, stage: 'objects', since: '1.0', anchored: false }] },
      setup: (api) =>
        api.registerLayerType({
          type: 'probe:nose',
          create: (): ObjectLayer => {
            const m = new Matrix4()
            return {
              kind: 'object',
              stage: 'objects',
              object: new Scene(),
              update(frame) {
                frame.anchors.face(0, 'noseTip', 'auto', m)
                const drawn = position(m).toArray()
                frame.trackedAnchors.face(0, 'noseTip', 'auto', m)
                seen.push({
                  drawn,
                  tracked: position(m).toArray(),
                  mesh: frame.drawnMesh(0) !== undefined,
                  landmark: frame.drawnFaces.landmarks[1 * 3 + 2]!,
                  trackedLandmark: frame.faces.landmarks[1 * 3 + 2]!,
                })
              },
              dispose() {},
            }
          },
        }),
    }
    return { plugin, seen }
  }

  it('places the objects of every filter on the drawn face, updated after the morphs', async () => {
    const tracker = fakeTrackerPlugin()
    const probe = probePlugin()
    const { engine, view, warnings } = nodeEngine({ plugins: [tracker.plugin, morphPlugin, probe.plugin] })
    // The object comes first in the stack, the morph in another filter: it is placed on the drawn face anyway.
    await engine.addFilter(memorySource({ manifest: manifest('probe', { requires: { face: true, plugins: ['probe@^1'] }, layers: [{ type: 'probe:nose' }] }) }))
    const morph = await engine.addFilter(
      memorySource({
        manifest: manifest('snout', {
          requires: { face: true },
          params: { amount: { type: 'number', default: 1, min: 0, max: 1 } },
          layers: [{ type: 'morph', anchor: 'noseTip', offset: [0, 0, 0.5], opacity: { param: 'amount' } }],
        }),
      }),
    )
    await engine.pushFrame(frameImage(), 0)
    expect(warnings).toEqual([])
    expect(view.rendered.at(-1)!.warp).toHaveLength(1)
    const on = probe.seen.at(-1)!
    expect(on.mesh).toBe(true)
    // Pushed 0.5 face unit (≈ 3.2 cm) towards the camera.
    expect(on.drawn[2]! - on.tracked[2]!).toBeGreaterThan(2.5)
    expect(on.landmark).toBeLessThan(on.trackedLandmark)

    morph.setParam('amount', 0)
    await engine.pushFrame(frameImage(), 0.1)
    const off = probe.seen.at(-1)!
    expect(off.mesh).toBe(false)
    expect(off.drawn).toEqual(off.tracked)
    expect(off.landmark).toBe(off.trackedLandmark)

    // A filter removed: its morph leaves the face as tracked.
    morph.setParam('amount', 1)
    await engine.pushFrame(frameImage(), 0.2)
    expect(probe.seen.at(-1)!.mesh).toBe(true)
    morph.remove()
    await engine.pushFrame(frameImage(), 0.3)
    expect(probe.seen.at(-1)!.mesh).toBe(false)
    expect(probe.seen.at(-1)!.drawn).toEqual(probe.seen.at(-1)!.tracked)
    engine.dispose()
  })

  it('needs face tracking', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine } = nodeEngine({ plugins: [tracker.plugin, morphPlugin] })
    const handle = await engine.addFilter(memorySource({ manifest: manifest('snout', { requires: { face: true }, layers: [{ type: 'morph', offset: [0, 0, 0.3] }] }) }))
    await engine.pushFrame(frameImage(), 0)
    expect(tracker.state.tracked).toEqual([0])
    handle.remove()
    engine.dispose()
  })
})
