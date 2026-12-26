/**
 * Face morphs (#50) in Node: the canonical mesh, the tracked and drawn shape of a face (`FaceShape`), the field of a
 * region morph, the geometry of the morph pass (silhouette, skirt, fill) and how the engine sums the morph layers.
 * The pixels are the browser tests' (`e2e/morph.spec.ts`).
 */
import { PerspectiveCamera } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CANONICAL_ANCHOR_ORIGINS, CANONICAL_EYE_DISTANCE } from '../src/anchoring/anchor-matrix.ts'
import { CANONICAL_FACE } from '../src/anchoring/canonical-face.ts'
import { CANONICAL_MESH, CANONICAL_MESH_CM } from '../src/anchoring/canonical-mesh.ts'
import { FACE_MESH_TRIANGLES, FACE_MESH_VERTICES } from '../src/anchoring/face-mesh.ts'
import { estimateFacePoses, FACE_CAMERA_FOV_Y_DEG } from '../src/anchoring/face-pose.ts'
import { FaceShape, MAX_MORPH_DISPLACEMENT, SHAPE_STRIDE } from '../src/anchoring/face-shape.ts'
import { memorySource } from '../src/engine/assets.ts'
import type { FrameContext, MorphFace, MorphLayer, PassLayer } from '../src/engine/layer-type.ts'
import type { OuafPlugin } from '../src/engine/plugin.ts'
import { createFaceFrame, type FaceFrame } from '../src/face.ts'
import { MORPH_CENTER, MORPH_OFFSET, MORPH_RADIUS, MORPH_SCALE, MORPH_VALUES, addRegionMorph, morphAnchor } from '../src/layers/morph/field.ts'
import { MAX_HULL, MORPH_VERTICES, MorphGeometry, SKIRT_MIN_WIDTH } from '../src/layers/morph/geometry.ts'
import { MorphPass, morphDebug } from '../src/layers/morph/pass.ts'
import { bytesPerCall } from './allocation.ts'
import { fakeTrackerPlugin, frameImage, installBrowserGlobals, manifest, nodeEngine } from './engine-harness.ts'
import { recordingGpu } from './prepare-helpers.ts'
import { noise, writeSyntheticMesh, type SyntheticPose } from './synthetic-face.ts'

const POSES: SyntheticPose[] = [
  {},
  { yaw: 40, t: [5, -3, -55] },
  { yaw: -60, pitch: 10, t: [-8, 6, -70] },
  { yaw: 85, t: [0, 0, -50] },
  { pitch: -20, roll: 15, t: [12, 10, -45] },
]

/** An opacity as `FaceShape.add` takes it. */
const o = (value: number) => Float64Array.of(value)

const WIDTH = 1280
const HEIGHT = 720

/** The whole canonical mesh at `pose`, with its pose fitted. */
function faceAt(pose: SyntheticPose, count = 1): FaceFrame {
  const faces = createFaceFrame(count)
  faces.count = count
  for (let f = 0; f < count; f++) writeSyntheticMesh(faces, f, pose)
  estimateFacePoses(faces)
  return faces
}

/** The face camera over the analysed frame, as the compositor sets it without a crop. */
function projection(): number[] {
  const camera = new PerspectiveCamera(FACE_CAMERA_FOV_Y_DEG, WIDTH / HEIGHT, 1, 10000)
  camera.updateProjectionMatrix()
  return camera.projectionMatrix.elements.slice()
}

const values = (v: { center?: number[]; radius?: number[]; offset?: number[]; scale?: number[] }): Float64Array => {
  const out = new Float64Array(MORPH_VALUES)
  out.set(v.center ?? [0, 0, 0], MORPH_CENTER)
  out.set(v.radius ?? [1, 1, 1], MORPH_RADIUS)
  out.set(v.offset ?? [0, 0, 0], MORPH_OFFSET)
  out.set(v.scale ?? [1, 1, 1], MORPH_SCALE)
  return out
}

describe('canonical mesh', () => {
  it('holds the 468 vertices, and agrees with the subset of the pose fit', () => {
    expect(CANONICAL_MESH_CM).toHaveLength(FACE_MESH_VERTICES * 3)
    for (const [index, point] of Object.entries(CANONICAL_FACE)) {
      const v = Number(index) * 3
      expect([CANONICAL_MESH_CM[v], CANONICAL_MESH_CM[v + 1], CANONICAL_MESH_CM[v + 2]]).toEqual(Array.from(Float32Array.from(point)))
    }
  })

  it('is in the head frame, in face units', () => {
    const head = CANONICAL_ANCHOR_ORIGINS.head
    const tip = CANONICAL_FACE[1]!
    for (let k = 0; k < 3; k++) expect(CANONICAL_MESH[3 + k]).toBeCloseTo((tip[k]! - head[k]!) / CANONICAL_EYE_DISTANCE, 5)
    // The eye centres are one unit apart, by definition of the unit.
    const eye = (a: number, b: number, k: number) => (CANONICAL_MESH[a * 3 + k]! + CANONICAL_MESH[b * 3 + k]!) / 2
    expect(Math.hypot(eye(263, 362, 0) - eye(33, 133, 0), eye(263, 362, 1) - eye(33, 133, 1), eye(263, 362, 2) - eye(33, 133, 2))).toBeCloseTo(1, 5)
  })
})

describe('FaceShape', () => {
  it('has no usable face before a frame, or beyond the tracked faces', () => {
    const shape = new FaceShape(2)
    expect(shape.usable(0)).toBe(false)
    shape.begin(faceAt({}), false)
    expect(shape.usable(0)).toBe(true)
    expect(shape.usable(1)).toBe(false)
    expect(shape.usable(-1)).toBe(false)
    expect(shape.morphed(0)).toBe(false)
    const none = createFaceFrame(1)
    none.count = 1 // a slot without a pose
    shape.begin(none, false)
    expect(shape.usable(0)).toBe(false)
    shape.add(0, new Float32Array(SHAPE_STRIDE).fill(1), o(1))
    expect(shape.finish(0)).toBe(false)
  })

  it.each(POSES)('removes the pose: the local vertices of a canonical face are the canonical mesh (%o)', (pose) => {
    for (const mirrored of [false, true]) {
      const shape = new FaceShape(1)
      shape.begin(faceAt(pose), mirrored)
      expect(shape.usable(0)).toBe(true)
      expect(shape.mirrored).toBe(mirrored)
      const local = shape.local(0)
      expect(shape.local(0)).toBe(local)
      let worst = 0
      for (let i = 0; i < SHAPE_STRIDE; i++) {
        const c = i % 3 === 0 && mirrored ? -CANONICAL_MESH[i]! : CANONICAL_MESH[i]!
        worst = Math.max(worst, Math.abs(local[i]! - c))
      }
      // The metric landmarks are MediaPipe's approximation of the surface (relative depth, weak perspective).
      expect(worst).toBeLessThan(0.1)
    }
  })

  it('draws the tracked face moved by the field, in the head frame', () => {
    const shape = new FaceShape(1)
    shape.begin(faceAt({}), false)
    const field = new Float32Array(SHAPE_STRIDE)
    field[3 * 1 + 2] = 0.5 // the nose tip, half a unit towards the camera
    field[3 * 152] = -0.25 // the chin, to the left
    shape.add(0, field, o(1))
    expect(shape.finish(0)).toBe(true)
    expect(shape.morphed(0)).toBe(true)
    const tracked = shape.tracked(0)
    const drawn = shape.drawn(0)
    expect(drawn[3 * 1 + 2]! - tracked[3 * 1 + 2]!).toBeCloseTo(0.5 * CANONICAL_EYE_DISTANCE, 1)
    expect(drawn[3 * 152]! - tracked[3 * 152]!).toBeCloseTo(-0.25 * CANONICAL_EYE_DISTANCE, 1)
    expect(drawn[3 * 10]).toBe(tracked[3 * 10])
    expect(Array.from(shape.field(0).subarray(3, 6))).toEqual([0, 0, 0.5])
    expect(shape.head(0)[14]).toBeLessThan(0)
  })

  it('moves to the right of the screen for +x, mirrored or not', () => {
    for (const mirrored of [false, true]) {
      const shape = new FaceShape(1)
      shape.begin(faceAt({ t: [6, 0, -60] }), mirrored)
      const field = new Float32Array(SHAPE_STRIDE)
      field[3] = 0.5
      shape.add(0, field, o(1))
      shape.finish(0)
      expect(shape.drawn(0)[3]! - shape.tracked(0)[3]!).toBeGreaterThan(3)
      // The mirrored face is on the other side of the screen.
      expect(Math.sign(shape.tracked(0)[3]!)).toBe(mirrored ? -1 : 1)
    }
  })

  it('sums the layers by their opacity and drops what is not finite', () => {
    const shape = new FaceShape(1)
    shape.begin(faceAt({}), false)
    const a = new Float32Array(SHAPE_STRIDE)
    a[0] = 0.4
    a[1] = Number.NaN
    a[2] = Number.POSITIVE_INFINITY
    shape.add(0, a, o(0.5))
    shape.add(0, a, o(3)) // clamped to 1
    shape.add(0, a, o(0))
    shape.add(0, a, o(Number.NaN))
    expect(shape.finish(0)).toBe(true)
    expect(shape.field(0)[0]).toBeCloseTo(0.6, 6)
    expect(shape.field(0)[1]).toBe(0)
    expect(shape.field(0)[2]).toBe(0)
  })

  it('is not morphed by a field of zeros or of non-finite values', () => {
    const shape = new FaceShape(1)
    shape.begin(faceAt({}), false)
    shape.add(0, new Float32Array(SHAPE_STRIDE), o(1))
    shape.add(0, new Float32Array(SHAPE_STRIDE).fill(Number.NaN), o(1))
    expect(shape.finish(0)).toBe(false)
    expect(shape.morphed(0)).toBe(false)
  })

  it('limits the field with one factor for the whole face', () => {
    const shape = new FaceShape(1)
    shape.begin(faceAt({}), false)
    const field = new Float32Array(SHAPE_STRIDE)
    field[2] = 4
    field[5] = 2
    shape.add(0, field, o(1))
    shape.finish(0)
    expect(shape.field(0)[2]).toBeCloseTo(MAX_MORPH_DISPLACEMENT, 6)
    expect(shape.field(0)[5]).toBeCloseTo(MAX_MORPH_DISPLACEMENT / 2, 6)
  })

  it('clears the field at each frame', () => {
    const shape = new FaceShape(1)
    const faces = faceAt({})
    shape.begin(faces, false)
    shape.add(0, new Float32Array(SHAPE_STRIDE).fill(0.1), o(1))
    shape.finish(0)
    shape.begin(faces, false)
    expect(shape.morphed(0)).toBe(false)
    expect(shape.usable(0)).toBe(true)
    expect(shape.field(0).every((v) => v === 0)).toBe(true)
  })
})

describe('region morph', () => {
  const nose = morphAnchor('noseTip')

  it('places anchors on the canonical face', () => {
    for (let k = 0; k < 3; k++) expect(nose.origin[k]).toBeCloseTo(CANONICAL_MESH[3 + k]!, 5)
    expect(morphAnchor('head')).toEqual({ origin: [0, 0, 0] })
  })

  it('translates by the offset at the centre, less towards the radius, nothing outside', () => {
    const out = new Float32Array(SHAPE_STRIDE)
    expect(addRegionMorph(out, nose, false, values({ offset: [0.1, -0.2, 0.5] }))).toBe(true)
    expect(out[3]).toBeCloseTo(0.1, 5)
    expect(out[4]).toBeCloseTo(-0.2, 5)
    expect(out[5]).toBeCloseTo(0.5, 5)
    let outside = 0
    for (let i = 0; i < FACE_MESH_VERTICES; i++) {
      const d = Math.hypot(CANONICAL_MESH[i * 3]! - nose.origin[0], CANONICAL_MESH[i * 3 + 1]! - nose.origin[1], CANONICAL_MESH[i * 3 + 2]! - nose.origin[2])
      const w = d < 1 ? (1 - d * d) ** 2 : 0
      expect(out[i * 3 + 2]).toBeCloseTo(0.5 * w, 5)
      if (d >= 1) outside++
    }
    expect(outside).toBeGreaterThan(50)
  })

  it('adds to what is already in the field, and nothing for an empty region', () => {
    const out = new Float32Array(SHAPE_STRIDE).fill(1)
    addRegionMorph(out, nose, false, values({ offset: [0, 0, 0.5] }))
    expect(out[5]).toBeCloseTo(1.5, 5)
    expect(addRegionMorph(out, nose, false, values({ radius: [1, 0, 1], offset: [0, 0, 0.5] }))).toBe(false)
    expect(out[5]).toBeCloseTo(1.5, 5)
  })

  it('scales around the centre, with an ellipsoid region and a moved centre', () => {
    const out = new Float32Array(SHAPE_STRIDE)
    const v = values({ center: [0, -0.3, 0], radius: [1.5, 1, 1], scale: [1.5, 1, 2] })
    addRegionMorph(out, nose, false, v)
    for (const i of [1, 4, 48, 278, 152]) {
      const d = [0, 1, 2].map((k) => CANONICAL_MESH[i * 3 + k]! - nose.origin[k]! - v[MORPH_CENTER + k]!)
      const r2 = (d[0]! / 1.5) ** 2 + d[1]! ** 2 + d[2]! ** 2
      const w = r2 < 1 ? (1 - r2) ** 2 : 0
      expect(out[i * 3]).toBeCloseTo(w * 0.5 * d[0]!, 5)
      expect(out[i * 3 + 1]).toBeCloseTo(0, 6)
      expect(out[i * 3 + 2]).toBeCloseTo(w * d[2]!, 5)
    }
    expect(Math.abs(out[48 * 3]!)).toBeGreaterThan(0.01) // a nostril moves sideways
  })

  it('is mirrored with the display: the person\'s left cheek is on the left of a mirrored screen', () => {
    const cheek = morphAnchor('leftCheek')
    const plain = new Float32Array(SHAPE_STRIDE)
    const mirrored = new Float32Array(SHAPE_STRIDE)
    addRegionMorph(plain, cheek, false, values({ radius: [0.6, 0.6, 0.6], offset: [0.3, 0, 0] }))
    addRegionMorph(mirrored, cheek, true, values({ radius: [0.6, 0.6, 0.6], offset: [0.3, 0, 0] }))
    // Landmark 280 is the anchor: the same vertex moves, to the screen right both times.
    expect(plain[280 * 3]).toBeCloseTo(0.3, 5)
    expect(mirrored[280 * 3]).toBeCloseTo(0.3, 5)
    expect(Array.from(mirrored)).toEqual(Array.from(plain))
  })

})

/** Signed area (pixels², y up) of triangle `t` of an index buffer, from clip-space positions. */
function area(positions: Float32Array, index: ArrayLike<number>, t: number): number {
  const p = (k: number) => {
    const v = index[t * 3 + k]! * 4
    return [(positions[v]! / positions[v + 3]!) * (WIDTH / 2), (positions[v + 1]! / positions[v + 3]!) * (HEIGHT / 2)] as const
  }
  const [a, b, c] = [p(0), p(1), p(2)]
  return ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
}

/** A shape with `field` applied, and its packed geometry. */
function packed(pose: SyntheticPose, field?: Float32Array, mirrored = false) {
  const shape = new FaceShape(1)
  shape.begin(faceAt(pose), mirrored)
  shape.usable(0)
  if (field) shape.add(0, field, o(1))
  const morphed = shape.finish(0)
  const geometry = new MorphGeometry()
  const ok = geometry.pack(shape.tracked(0), morphed ? shape.drawn(0) : shape.tracked(0), shape.head(0), projection(), WIDTH, HEIGHT)
  // The face unit on screen: the eye centres are one unit apart.
  const eye = (v: number) => (geometry.source[v * 4]! / geometry.source[v * 4 + 3]!) * (WIDTH / 2)
  const eyeY = (v: number) => (geometry.source[v * 4 + 1]! / geometry.source[v * 4 + 3]!) * (HEIGHT / 2)
  const unit = Math.hypot((eye(263) + eye(362) - eye(33) - eye(133)) / 2, (eyeY(263) + eyeY(362) - eyeY(33) - eyeY(133)) / 2)
  return { shape, geometry, ok, unit }
}

describe('morph geometry', () => {
  it.each(POSES)('is the identity for a face that does not move (%o)', (pose) => {
    const { geometry, ok } = packed(pose)
    expect(ok).toBe(true)
    // Drawn where its image is, to the last bit (the drawn position also has a depth).
    for (let v = 0; v < MORPH_VERTICES; v++) {
      expect([geometry.drawn[v * 4], geometry.drawn[v * 4 + 1], geometry.drawn[v * 4 + 3]]).toEqual([geometry.source[v * 4], geometry.source[v * 4 + 1], geometry.source[v * 4 + 3]])
    }
    expect(geometry.drawn[1 * 4 + 2]).toBeGreaterThan(-1)
    expect(geometry.drawn[1 * 4 + 2]).toBeLessThan(1)
    expect(geometry.hullCount).toBeGreaterThanOrEqual(8)
    expect(geometry.hullCount).toBeLessThanOrEqual(MAX_HULL)
    expect(geometry.indexCount).toBe(geometry.hullCount * 9)
    expect(geometry.width).toBeGreaterThan(0)
    expect(geometry.drawn).toHaveLength(MORPH_VERTICES * 4)
  })

  it.each(POSES)('takes the silhouette on screen: a convex outline around every vertex (%o)', (pose) => {
    const { geometry } = packed(pose)
    const px = (v: number) => [(geometry.source[v * 4]! / geometry.source[v * 4 + 3]!) * (WIDTH / 2), (geometry.source[v * 4 + 1]! / geometry.source[v * 4 + 3]!) * (HEIGHT / 2)] as const
    const n = geometry.hullCount
    for (let j = 0; j < n; j++) {
      const a = px(geometry.hull[j]!)
      const b = px(geometry.hull[(j + 1) % n]!)
      for (let i = 0; i < FACE_MESH_VERTICES; i++) {
        const p = px(i)
        // Counter-clockwise: nothing is on the right of an edge.
        expect((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])).toBeGreaterThanOrEqual(-1e-6)
      }
    }
  })

  it('has a silhouette of inner vertices on a turned face, not only the face oval', () => {
    const { geometry } = packed({ yaw: 85, t: [0, 0, -50] })
    const hull = Array.from(geometry.hull.subarray(0, geometry.hullCount))
    expect(hull).toContain(1) // the nose tip
  })

  it.each(POSES)('keeps the skirt and fill triangles the same way round under any smooth field up to the limit (%o)', (pose) => {
    const random = noise(7)
    for (let run = 0; run < 20; run++) {
      // A smooth field: a constant move plus a scale from the head origin, then noise.
      const field = new Float32Array(SHAPE_STRIDE)
      const move = [random(), random(), random()]
      const grow = random() * 0.6
      for (let i = 0; i < SHAPE_STRIDE; i++) field[i] = move[i % 3]! + grow * CANONICAL_MESH[i]! + random() * 0.002
      const { geometry, ok, shape } = packed(pose, field, run % 2 === 1)
      expect(ok).toBe(true)
      expect(shape.morphed(0)).toBe(true)
      // Vertices next to each other on the silhouette, at different depths, may swap under a large move (the mesh
      // folds there too): a sliver at most.
      let flipped = 0
      let total = 0
      for (let t = 0; t < geometry.indexCount / 3; t++) {
        const a = area(geometry.drawn, geometry.index, t)
        total += Math.abs(a)
        if (a < 0) flipped -= a
        expect(area(geometry.source, geometry.index, t)).toBeGreaterThan(0)
      }
      expect(flipped / total, `run ${run}`).toBeLessThan(0.002)
    }
  })

  it('has a skirt of half a face unit on a frontal face that does not move', () => {
    const { geometry, unit } = packed({})
    expect(geometry.width / (SKIRT_MIN_WIDTH * unit)).toBeGreaterThan(0.9)
    expect(geometry.width / (SKIRT_MIN_WIDTH * unit)).toBeLessThan(1.1)
  })

  it('widens the skirt with the outward move of the silhouette, and leaves the ring where it is', () => {
    const still = packed({})
    const field = new Float32Array(SHAPE_STRIDE)
    for (let i = 0; i < SHAPE_STRIDE; i++) field[i] = 0.5 * CANONICAL_MESH[i]! * (i % 3 === 2 ? 0 : 1) // a wider, taller face
    const grown = packed({}, field)
    expect(grown.geometry.width).toBeGreaterThan(still.geometry.width)
    const ring = grown.geometry.drawn.subarray(FACE_MESH_VERTICES * 4, (FACE_MESH_VERTICES + grown.geometry.hullCount) * 4)
    expect(Array.from(ring)).toEqual(Array.from(grown.geometry.source.subarray(FACE_MESH_VERTICES * 4, (FACE_MESH_VERTICES + grown.geometry.hullCount) * 4)))
    for (let j = 0; j < grown.geometry.hullCount; j++) expect(ring[j * 4 + 3]).toBe(1)
    // A move of the inside of the face alone does not.
    const inner = new Float32Array(SHAPE_STRIDE)
    inner[5] = 0.5
    expect(packed({}, inner).geometry.width).toBeCloseTo(still.geometry.width, 6)
  })

  it('draws the mesh at its morphed place, showing the image of its tracked place', () => {
    const field = new Float32Array(SHAPE_STRIDE)
    field[3] = 0.5
    const { geometry } = packed({}, field)
    const still = packed({}).geometry
    expect(Array.from(geometry.source.subarray(0, FACE_MESH_VERTICES * 4))).toEqual(Array.from(still.source.subarray(0, FACE_MESH_VERTICES * 4)))
    expect(geometry.drawn[4]! / geometry.drawn[7]!).toBeGreaterThan(geometry.source[4]! / geometry.source[7]!)
    expect(geometry.drawn[8]).toBe(geometry.source[8])
    // A vertex pushed towards the camera: its source keeps the image of the tracked point, in perspective.
    const pushed = new Float32Array(SHAPE_STRIDE)
    pushed[5] = 0.5
    const near = packed({ t: [8, 0, -60] }, pushed).geometry
    const far = packed({ t: [8, 0, -60] }).geometry
    expect(near.source[7]).toBeGreaterThan(1.02) // tracked depth over drawn depth
    expect(near.source[4]! / near.source[7]!).toBeCloseTo(far.source[4]!, 6)
    expect(near.drawn[4]).toBeGreaterThan(far.drawn[4]!) // nearer: farther from the centre of the image
    expect(near.drawn[6]).toBeLessThan(far.drawn[6]!)
  })

  it('packs nothing for a face behind the camera, without a size, or at a single point', () => {
    const { shape } = packed({})
    const geometry = new MorphGeometry()
    const behind = Float32Array.from(shape.tracked(0), (v, i) => (i % 3 === 2 ? -v : v))
    expect(geometry.pack(behind, behind, shape.head(0), projection(), WIDTH, HEIGHT)).toBe(false)
    expect(geometry.indexCount).toBe(0)
    expect(geometry.pack(shape.tracked(0), shape.tracked(0), shape.head(0), projection(), 0, 0)).toBe(false)
    const point = new Float32Array(SHAPE_STRIDE).map((_, i) => (i % 3 === 2 ? -50 : 0))
    expect(geometry.pack(point, point, shape.head(0), projection(), WIDTH, HEIGHT)).toBe(false)
    const broken = Float32Array.from(shape.tracked(0))
    broken[0] = Number.NaN
    expect(geometry.pack(broken, broken, shape.head(0), projection(), WIDTH, HEIGHT)).toBe(false)
  })
})

/** A view with the face camera, and a frame of `faces`. */
function passSetup(faces: FaceFrame, maxFaces = faces.count) {
  const camera = new PerspectiveCamera(FACE_CAMERA_FOV_Y_DEG, WIDTH / HEIGHT, 1, 10000)
  camera.updateProjectionMatrix()
  const pass = new MorphPass(maxFaces, { camera })
  const shape = new FaceShape(maxFaces)
  const frame = { time: 0, now: 0, dt: 0, faces, width: WIDTH, height: HEIGHT, mirrored: false } as unknown as FrameContext
  return { pass, shape, frame }
}

describe('MorphPass', () => {
  it('is active only while a face is morphed, and draws the morphed faces only', () => {
    const faces = faceAt({}, 2)
    writeSyntheticMesh(faces, 1, { t: [20, 0, -90] })
    estimateFacePoses(faces)
    const { pass, shape, frame } = passSetup(faces)
    expect(pass.kind).toBe('pass')
    expect(pass.stage).toBe('warp')
    shape.begin(faces, false)
    pass.update()
    pass.setFrame(shape, frame)
    expect(pass.active).toBe(false)

    shape.begin(faces, false)
    const field = new Float32Array(SHAPE_STRIDE)
    field[5] = 0.5
    shape.add(1, field, o(1))
    shape.finish(0)
    shape.finish(1)
    pass.setFrame(shape, frame)
    expect(pass.active).toBe(true)
    expect(pass.meshes.children.map((m) => m.visible)).toEqual([false, true])
    expect(pass.skirts.children.map((m) => m.visible)).toEqual([false, true])
    expect(pass.geometry(1)!.indexCount).toBeGreaterThan(0)
    expect(pass.geometry(2)).toBeUndefined()
    pass.dispose()
  })

  it('draws the skirts of the farthest faces first', () => {
    const faces = faceAt({}, 2)
    writeSyntheticMesh(faces, 1, { t: [20, 0, -90] })
    estimateFacePoses(faces)
    const { pass, shape, frame } = passSetup(faces)
    shape.begin(faces, false)
    const field = new Float32Array(SHAPE_STRIDE).fill(0.1)
    for (const f of [0, 1]) {
      shape.add(f, field, o(1))
      shape.finish(f)
    }
    pass.setFrame(shape, frame)
    expect(pass.skirts.children[1]!.renderOrder).toBeLessThan(pass.skirts.children[0]!.renderOrder)
  })

  it('uses the closed face mesh', () => {
    const { pass } = passSetup(faceAt({}))
    const mesh = pass.meshes.children[0] as unknown as { geometry: { index: { array: unknown } } }
    expect(mesh.geometry.index.array).toBe(FACE_MESH_TRIANGLES)
    expect(morphDebug.wireframe).toBe(false)
  })

  it('hands its copy, its skirts and its meshes over to be compiled before a face is morphed (#271)', () => {
    const { pass } = passSetup(faceAt({}))
    const { gpu, asked } = recordingGpu()
    pass.prepare(gpu)
    expect([asked.fullscreen.length, asked.textures.length]).toEqual([1, 0])
    expect(asked.scenes.map((s) => [pass.skirts, pass.meshes].indexOf(s.object as never))).toEqual([0, 1])
    expect(asked.scenes.every((s) => s.camera instanceof PerspectiveCamera && s.target === null)).toBe(true)
  })
})

describe('morph layers in the engine', () => {
  beforeEach(() => void installBrowserGlobals())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** A plugin whose `morph:push` layer pushes the nose tip forward. */
  function morphPlugin() {
    const state = { applies: true, resets: 0, calls: [] as Array<{ slot: number; id: number; local: number; zeroed: boolean; time: number }>, updates: 0 }
    const plugin: OuafPlugin = {
      name: 'morph',
      version: '1.0.0',
      vocabulary: { layers: [{ type: 'morph:push', schema: { type: 'object' } as never, stage: 'warp', since: '1.0', anchored: false }] },
      setup: (api) =>
        api.registerLayerType({
          type: 'morph:push',
          create: (): MorphLayer => ({
            kind: 'morph',
            stage: 'warp',
            update: () => void state.updates++,
            displace(face: MorphFace, out: Float32Array) {
              state.calls.push({ slot: face.slot, id: face.id, local: face.local.length, zeroed: out.every((v) => v === 0), time: face.time })
              out[5] = 0.5
              return state.applies
            },
            reset: () => void state.resets++,
            dispose() {},
          }),
        }),
    }
    return { plugin, state }
  }

  // The engine applies the common properties of a face morph (spec §14): `opacity` here, `faces` and `visible` too.
  const morphFilter = (id: string) =>
    memorySource({
      manifest: manifest(id, {
        requires: { face: true, plugins: ['morph@^1'] },
        params: { o: { type: 'number', default: 1, min: 0, max: 1 } },
        layers: [{ type: 'morph:push', opacity: { param: 'o' } }, { type: 'morph:push', opacity: { param: 'o' }, faces: 'first' }],
      }),
    })

  it('sums the morph layers of the stack per face and draws them in one pass, first in the warp stage', async () => {
    const tracker = fakeTrackerPlugin({ faces: 2 })
    const morph = morphPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin, morph.plugin], maxFaces: 2 })
    const handle = await engine.addFilter(morphFilter('push'))
    await engine.pushFrame(frameImage(), 0.5)
    const warp = view.rendered.at(-1)!.warp
    expect(warp).toHaveLength(1)
    const pass = warp[0] as MorphPass
    expect(pass).toBeInstanceOf(MorphPass)
    expect(pass.active).toBe(true)
    expect(morph.state.updates).toBe(2)
    // Two layers × two faces, each with a zeroed buffer of its own; the second only on the first face.
    expect(morph.state.calls.map((c) => c.slot)).toEqual([0, 0, 1])
    expect(morph.state.calls.every((c) => c.zeroed && c.local === SHAPE_STRIDE && c.id > 0 && c.time === 0.5)).toBe(true)

    // Opacity 0: the layer is not asked, nothing to draw, the pass is skipped.
    const asked = morph.state.calls.length
    handle.setParam('o', 0)
    await engine.pushFrame(frameImage(), 0.6)
    expect(pass.active).toBe(false)
    expect(morph.state.calls).toHaveLength(asked)

    handle.setParam('o', 0.5)
    await engine.pushFrame(frameImage(), 0.62)
    expect(pass.active).toBe(true)
    // A layer that does not apply to the face adds nothing.
    morph.state.applies = false
    await engine.pushFrame(frameImage(), 0.64)
    expect(pass.active).toBe(false)

    // Without the filter the pass leaves the stage.
    handle.remove()
    await engine.pushFrame(frameImage(), 0.7)
    expect(view.rendered.at(-1)!.warp).toHaveLength(0)
    engine.dispose()
  })

  it('resets the layers on a new run of a file source (a seek back, a loop), not between frames', async () => {
    const tracker = fakeTrackerPlugin()
    const morph = morphPlugin()
    const { engine } = nodeEngine({ plugins: [tracker.plugin, morph.plugin] })
    await engine.addFilter(morphFilter('push'))
    await engine.pushFrame(frameImage(), 0.5)
    const first = morph.state.resets
    await engine.pushFrame(frameImage(), 0.6)
    await engine.pushFrame(frameImage(), 0.6)
    expect(morph.state.resets).toBe(first)
    // Back in time: both layers forget.
    await engine.pushFrame(frameImage(), 0.1)
    expect(morph.state.resets).toBe(first + 2)
    engine.dispose()
  })

  it('draws the second pass of earlier layers right after the morphs, before the warp layers', async () => {
    const pass = (stage: 'face' | 'warp', extra: Partial<PassLayer> = {}): PassLayer => ({ kind: 'pass', stage, active: true, update() {}, render() {}, dispose() {}, ...extra })
    const heads = [pass('warp'), pass('warp')]
    const warp = pass('warp')
    const painted: PassLayer[] = []
    const paint: OuafPlugin = {
      name: 'paint',
      version: '1.0.0',
      vocabulary: {
        layers: [
          { type: 'paint:head', schema: { type: 'object' } as never, stage: 'face', since: '1.0', anchored: false },
          { type: 'paint:warp', schema: { type: 'object' } as never, stage: 'warp', since: '1.0', anchored: false },
        ],
      },
      setup: (api) => {
        api.registerLayerType({ type: 'paint:head', create: () => (painted.push(pass('face', { afterMorphs: heads[painted.length]! })), painted.at(-1)!) })
        api.registerLayerType({ type: 'paint:warp', create: () => warp })
      },
    }
    const tracker = fakeTrackerPlugin()
    const morph = morphPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin, morph.plugin, paint] })
    const filter = (id: string, layers: unknown[]) =>
      memorySource({ manifest: manifest(id, { requires: { face: true, plugins: ['morph@^1', 'paint@^1'] }, layers }) })
    const first = await engine.addFilter(filter('fur', [{ type: 'paint:warp' }, { type: 'paint:head' }, { type: 'morph:push' }]))
    await engine.addFilter(filter('more', [{ type: 'paint:head' }]))
    await engine.pushFrame(frameImage(), 0.5)
    const stages = view.rendered.at(-1)!
    expect(stages.face).toEqual(painted)
    expect(stages.warp[0]).toBeInstanceOf(MorphPass)
    expect(stages.warp.slice(1)).toEqual([...heads, warp])
    // Without a morph in the stack, they still open the warp stage; they leave it with their layer.
    first.remove()
    await engine.pushFrame(frameImage(), 0.6)
    expect(view.rendered.at(-1)!.warp).toEqual([heads[1]])
    engine.dispose()
  })

  it('leaves the stack alone when a filter has no morph', async () => {
    const tracker = fakeTrackerPlugin()
    const { engine, view } = nodeEngine({ plugins: [tracker.plugin] })
    await engine.addFilter(memorySource({ manifest: manifest('flat', { requires: { face: true, plugins: ['test@^1'] } }) }))
    await engine.pushFrame(frameImage(), 0)
    expect(view.rendered.at(-1)!.warp).toHaveLength(0)
  })
})

describe('morphs do not allocate per frame', () => {
  it('FaceShape, a region morph, the geometry and the pass', () => {
    const faces = faceAt({ yaw: 30 })
    const { pass, shape, frame } = passSetup(faces)
    const nose = morphAnchor('noseTip')
    const head = morphAnchor('head')
    const snout = values({ center: [0, -0.3, 0], radius: [1.1, 1.1, 1.1], offset: [0, -0.05, 0.55], scale: [1.3, 1, 1] })
    const round = values({ radius: [1.8, 1.8, 1.8], scale: [1.12, 1.1, 1.05] })
    const scratch = new Float32Array(SHAPE_STRIDE)
    const full = o(1)
    const half = o(0.5)
    let mirrored = false
    const bytes = bytesPerCall(() => {
      mirrored = !mirrored
      shape.begin(faces, mirrored)
      if (!shape.usable(0)) return
      scratch.fill(0)
      addRegionMorph(scratch, nose, mirrored, snout)
      shape.add(0, scratch, full)
      scratch.fill(0)
      addRegionMorph(scratch, head, mirrored, round)
      shape.local(0)
      shape.add(0, scratch, half)
      shape.finish(0)
      pass.setFrame(shape, frame)
    }, { warmup: 3_000, calls: 1_000 })
    expect(pass.active).toBe(true)
    expect(bytes).toBeLessThan(1)
  }, 60_000)
})
