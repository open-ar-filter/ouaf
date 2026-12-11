import { describe, expect, it } from 'vitest'
import { CANONICAL_MESH } from '../src/anchoring/canonical-mesh.ts'
import { FACE_OVAL } from '../src/anchoring/face-mesh.ts'
import { FACE_MESH_UVS } from '../src/anchoring/face-uv.ts'
import { HEAD_CENTER, HEAD_RADII, writeHeadSkirt } from '../src/anchoring/head-skirt.ts'
import {
  HEAD_COLUMNS,
  HEAD_RINGS,
  HEAD_SUBDIVISIONS,
  HEAD_UVS,
  HEAD_UV_FACE_CENTER,
  HEAD_UV_FACE_SCALE,
  HEAD_VERTICES,
  headTriangles,
  headUv,
  writeHeadMesh,
} from '../src/anchoring/head-uv.ts'
import { bytesPerCall } from './allocation.ts'

const N = FACE_OVAL.length
/** A head frame of unit `s` at `t` (column-major), not turned. */
const frame = (s: number, t: readonly [number, number, number]) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, ...t, 1]
/** The canonical face in camera space for `frame(s, t)`. */
const meshIn = (s: number, t: readonly [number, number, number]) => CANONICAL_MESH.map((v, i) => v * s + t[i % 3]!)
type V3 = [number, number, number]
const at = (out: ArrayLike<number>, i: number): V3 => [out[i * 3]!, out[i * 3 + 1]!, out[i * 3 + 2]!]
/** Distance to the centre of the head ellipsoid, in its unit sphere (1 on the ellipsoid). */
const radius = (p: V3) => Math.hypot(...p.map((v, k) => (v - HEAD_CENTER[k]!) / HEAD_RADII[k]!))

describe('head skirt', () => {
  it('follows the meridians of the head ellipsoid from the contour of the face to the back pole', () => {
    const out = new Float32Array(N * 5 * 3)
    expect(writeHeadSkirt(CANONICAL_MESH, frame(1, [0, 0, 0]), 5, 6, false, out, 0)).toBe(true)
    for (let j = 0; j < 5; j++) {
      for (let i = 0; i < N; i++) {
        const p = at(out, j * N + i)
        expect(radius(p)).toBeCloseTo(1, 5)
        // Each ring is farther back than the one before, and than the contour.
        const before = j === 0 ? at(CANONICAL_MESH, FACE_OVAL[i]!) : at(out, (j - 1) * N + i)
        expect(p[2]).toBeLessThan(before[2])
      }
    }
  })

  it('eased, leaves the contour without a ledge and reaches the ellipsoid at the pole', () => {
    const plain = new Float32Array(N * HEAD_RINGS * 3)
    const eased = new Float32Array(N * HEAD_RINGS * 3)
    writeHeadSkirt(CANONICAL_MESH, frame(1, [0, 0, 0]), HEAD_RINGS, HEAD_RINGS, false, plain, 0)
    writeHeadSkirt(CANONICAL_MESH, frame(1, [0, 0, 0]), HEAD_RINGS, HEAD_RINGS, true, eased, 0)
    for (let i = 0; i < N; i++) {
      const r0 = radius(at(CANONICAL_MESH, FACE_OVAL[i]!))
      let last = r0
      for (let j = 0; j < HEAD_RINGS; j++) {
        const r = radius(at(eased, j * N + i))
        const t = (j + 1) / HEAD_RINGS
        expect(r).toBeCloseTo(1 + (r0 - 1) * (1 - t) ** 2, 4)
        // Towards the ellipsoid, never past it.
        expect(Math.abs(r - 1)).toBeLessThanOrEqual(Math.abs(last - 1) + 1e-6)
        last = r
      }
      // The last ring is the back pole of the ellipsoid, for both.
      for (const out of [plain, eased]) {
        const pole = at(out, (HEAD_RINGS - 1) * N + i)
        expect(pole[0]).toBeCloseTo(HEAD_CENTER[0], 5)
        expect(pole[1]).toBeCloseTo(HEAD_CENTER[1], 5)
        expect(pole[2]).toBeCloseTo(HEAD_CENTER[2] - HEAD_RADII[2], 5)
      }
    }
    // Not eased, the first ring is already on the ellipsoid: a step from the forehead, which stands outside it.
    expect(radius(at(plain, 0))).toBeCloseTo(1, 5)
    expect(radius(at(eased, 0))).toBeGreaterThan(1.1)
  })

  it('is placed by the head frame, and gives up on a degenerate one', () => {
    const local = new Float32Array(N * 2 * 3)
    const placed = new Float32Array(N * 2 * 3 + 9).fill(7)
    writeHeadSkirt(CANONICAL_MESH, frame(1, [0, 0, 0]), 2, 4, true, local, 0)
    expect(writeHeadSkirt(meshIn(6.5, [3, -2, -50]), frame(6.5, [3, -2, -50]), 2, 4, true, placed, 3)).toBe(true)
    for (let v = 0; v < N * 2; v++) {
      const p = at(local, v)
      const q = at(placed, v + 3)
      expect(q[0]).toBeCloseTo(p[0] * 6.5 + 3, 3)
      expect(q[1]).toBeCloseTo(p[1] * 6.5 - 2, 3)
      expect(q[2]).toBeCloseTo(p[2] * 6.5 - 50, 3)
    }
    expect([...placed.subarray(0, 9)]).toEqual(Array(9).fill(7)) // nothing before the offset
    const untouched = new Float32Array(N * 3).fill(7)
    expect(writeHeadSkirt(CANONICAL_MESH, new Array(16).fill(0), 1, 1, true, untouched, 0)).toBe(false)
    expect(untouched.every((v) => v === 7)).toBe(true)
  })
})

describe('head mesh (faceTexture head)', () => {
  const positions = new Float32Array(HEAD_VERTICES * 3)
  writeHeadMesh(CANONICAL_MESH, frame(1, [0, 0, 0]), positions)

  it('starts on the contour of the face and ends at the back pole', () => {
    expect(HEAD_COLUMNS).toBe(N * HEAD_SUBDIVISIONS)
    expect(HEAD_VERTICES).toBe(HEAD_COLUMNS * (HEAD_RINGS + 1))
    for (let c = 0; c < HEAD_COLUMNS; c++) {
      // Ring 0: the contour vertices, and points on the straight edges between them (the edges of the face mesh).
      const i = Math.floor(c / HEAD_SUBDIVISIONS)
      const s = c / HEAD_SUBDIVISIONS - i
      const a = at(CANONICAL_MESH, FACE_OVAL[i]!)
      const b = at(CANONICAL_MESH, FACE_OVAL[(i + 1) % N]!)
      const p = at(positions, c)
      for (let k = 0; k < 3; k++) expect(p[k]).toBeCloseTo(a[k]! + (b[k]! - a[k]!) * s, 5)
      if (s === 0) expect(p).toEqual(a)
      expect(at(positions, HEAD_RINGS * HEAD_COLUMNS + c)[2]).toBeCloseTo(HEAD_CENTER[2] - HEAD_RADII[2], 5)
    }
    // After the face mesh in one buffer, as the layer writes it.
    const both = new Float32Array(CANONICAL_MESH.length + HEAD_VERTICES * 3)
    both.set(CANONICAL_MESH)
    expect(writeHeadMesh(both, frame(1, [0, 0, 0]), both, CANONICAL_MESH.length / 3)).toBe(true)
    expect([...both.subarray(CANONICAL_MESH.length)]).toEqual([...positions])
    const untouched = new Float32Array(HEAD_VERTICES * 3).fill(7)
    expect(writeHeadMesh(CANONICAL_MESH, new Array(16).fill(0), untouched)).toBe(false)
    expect(untouched.every((v) => v === 7)).toBe(true)
  })

  it('is wound like the face mesh: every triangle faces away from the head', () => {
    const triangles = headTriangles()
    expect(triangles.length).toBe(HEAD_COLUMNS * (2 * HEAD_RINGS - 1) * 3)
    expect(Math.max(...triangles)).toBe(HEAD_VERTICES - 1)
    expect([...headTriangles(468)]).toEqual([...triangles].map((v) => v + 468))
    for (let t = 0; t < triangles.length; t += 3) {
      const [a, b, c] = [at(positions, triangles[t]!), at(positions, triangles[t + 1]!), at(positions, triangles[t + 2]!)]
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
      const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const
      const normal = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as const
      const out = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3 - HEAD_CENTER[k]!)
      expect(normal[0] * out[0]! + normal[1] * out[1]! + normal[2] * out[2]!).toBeGreaterThan(0)
    }
    // A closed band: every edge is shared by two triangles, but for the contour (the face continues it) and the
    // edges to the last ring, which is one point of the head.
    const edges = new Map<string, number>()
    for (let t = 0; t < triangles.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const [p, q] = [triangles[t + k]!, triangles[t + ((k + 1) % 3)]!]
        const key = `${Math.min(p, q)},${Math.max(p, q)}`
        edges.set(key, (edges.get(key) ?? 0) + 1)
      }
    }
    const open = [...edges].filter(([, n]) => n === 1).map(([key]) => key.split(',').map(Number))
    expect(open.filter(([p, q]) => p! < HEAD_COLUMNS && q! < HEAD_COLUMNS)).toHaveLength(HEAD_COLUMNS)
    expect(open.filter(([, q]) => q! >= HEAD_RINGS * HEAD_COLUMNS)).toHaveLength(2 * HEAD_COLUMNS)
    expect(open).toHaveLength(3 * HEAD_COLUMNS)
    expect(Math.max(...edges.values())).toBe(2)
  })

  it('lays the head out around the face: the contour of the face template in the middle, the back pole on the circle', () => {
    expect(HEAD_UVS.length).toBe(HEAD_VERTICES * 2)
    for (let i = 0; i < N; i++) {
      const fu = FACE_MESH_UVS[FACE_OVAL[i]! * 2]!
      const fv = FACE_MESH_UVS[FACE_OVAL[i]! * 2 + 1]!
      const c = i * HEAD_SUBDIVISIONS
      expect(HEAD_UVS[c * 2]).toBeCloseTo(0.5 + (fu - HEAD_UV_FACE_CENTER[0]) * HEAD_UV_FACE_SCALE, 6)
      expect(HEAD_UVS[c * 2 + 1]).toBeCloseTo(0.5 + (fv - HEAD_UV_FACE_CENTER[1]) * HEAD_UV_FACE_SCALE, 6)
    }
    for (let c = 0; c < HEAD_COLUMNS; c++) {
      let last = 0
      for (let j = 0; j <= HEAD_RINGS; j++) {
        const u = HEAD_UVS[(j * HEAD_COLUMNS + c) * 2]!
        const v = HEAD_UVS[(j * HEAD_COLUMNS + c) * 2 + 1]!
        expect(u).toBe(Math.fround(headUv(c / HEAD_SUBDIVISIONS, j / HEAD_RINGS, 0)))
        expect(u).toBeGreaterThanOrEqual(0)
        expect(u).toBeLessThanOrEqual(1)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
        // Straight spokes away from the centre, at a constant pace.
        const r = Math.hypot(u - 0.5, v - 0.5)
        expect(r).toBeGreaterThan(last)
        if (j > 0) expect(r - last).toBeCloseTo((0.5 - Math.hypot(HEAD_UVS[c * 2]! - 0.5, HEAD_UVS[c * 2 + 1]! - 0.5)) / HEAD_RINGS, 5)
        last = r
      }
      expect(last).toBeCloseTo(0.5, 5)
    }
    // Upright like the face template: the forehead (first contour vertex) above the hole, the chin below; the
    // person's left (contour vertex 8, landmark 454) on the right.
    expect(headUv(0, 0.5, 1)).toBeLessThan(0.3)
    expect(headUv(18, 0.5, 1)).toBeGreaterThan(0.7)
    expect(FACE_OVAL[8]).toBe(454)
    expect(headUv(8, 0.5, 0)).toBeGreaterThan(0.7)
  })

  it('does not allocate', () => {
    const head = frame(6.5, [3, -2, -50])
    const mesh = meshIn(6.5, [3, -2, -50])
    const out = new Float32Array(HEAD_VERTICES * 3)
    expect(bytesPerCall(() => void writeHeadMesh(mesh, head, out))).toBeLessThan(1)
  })
})
