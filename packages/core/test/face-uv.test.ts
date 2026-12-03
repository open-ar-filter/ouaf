import { describe, expect, it } from 'vitest'
import { CANONICAL_FACE } from '../src/anchoring/canonical-face.ts'
import { FACE_MESH_TRIANGLES, FACE_MESH_VERTICES } from '../src/anchoring/face-mesh.ts'
import { FACE_HOLES, FACE_MESH_UVS, FACE_TEXTURE_TRIANGLES } from '../src/anchoring/face-uv.ts'

const uv = (i: number): [number, number] => [FACE_MESH_UVS[2 * i]!, FACE_MESH_UVS[2 * i + 1]!]

/** The triangles of `triangles` as sorted keys, to compare sets of triangles whatever their winding. */
function keys(triangles: ArrayLike<number>): Set<string> {
  const out = new Set<string>()
  for (let t = 0; t < triangles.length; t += 3) {
    out.add([triangles[t]!, triangles[t + 1]!, triangles[t + 2]!].sort((a, b) => a - b).join(','))
  }
  return out
}

describe('face mesh UVs', () => {
  it('give one u, v pair in [0, 1] to each face mesh vertex', () => {
    expect(FACE_MESH_UVS).toHaveLength(2 * FACE_MESH_VERTICES)
    for (const value of FACE_MESH_UVS) {
      expect(value).toBeGreaterThan(0)
      expect(value).toBeLessThan(1)
    }
  })

  it('show the face from the front, forehead at the top (v down, as in the image file)', () => {
    const [, forehead] = uv(10)
    const [, chin] = uv(152)
    expect(forehead).toBeCloseTo(0.107, 3)
    expect(chin).toBeCloseTo(0.954, 3)
    // The person's right eye (33, +x towards the person's left in model space) is on the left of the image.
    expect(uv(33)[0]).toBeLessThan(0.5)
    expect(uv(263)[0]).toBeGreaterThan(0.5)
    expect(uv(1)[0]).toBeCloseTo(0.5, 3) // nose tip, on the midline
  })

  it('follow the canonical face: u grows with model x, v falls as model y rises', () => {
    const points = Object.entries(CANONICAL_FACE).map(([i, p]) => ({ i: Number(i), p }))
    for (const a of points) {
      for (const b of points) {
        if (a.p[0] < b.p[0] - 0.5) expect(uv(a.i)[0]).toBeLessThan(uv(b.i)[0])
        if (a.p[1] < b.p[1] - 0.5) expect(uv(a.i)[1]).toBeGreaterThan(uv(b.i)[1])
      }
    }
  })

  it('are symmetric: mirrored vertices of the canonical face have u summing to 1 and the same v', () => {
    const points = Object.entries(CANONICAL_FACE)
    let pairs = 0
    for (const [i, [x, y, z]] of points) {
      if (x <= 0) continue
      const mirror = points.find(([, q]) => Math.hypot(q[0] + x, q[1] - y, q[2] - z) < 1e-4)
      if (!mirror) continue
      pairs++
      const [ua, va] = uv(Number(i))
      const [ub, vb] = uv(Number(mirror[0]))
      expect(ua + ub).toBeCloseTo(1, 2)
      expect(va).toBeCloseTo(vb, 2)
    }
    expect(pairs).toBeGreaterThan(10)
  })
})

describe('face texture triangles', () => {
  it('are the face mesh without the 14 triangles of each eye and the 18 of the mouth', () => {
    expect(FACE_TEXTURE_TRIANGLES.length).toBe(FACE_MESH_TRIANGLES.length - 3 * (14 + 14 + 18))
    const kept = keys(FACE_TEXTURE_TRIANGLES)
    const all = keys(FACE_MESH_TRIANGLES)
    for (const k of kept) expect(all.has(k)).toBe(true)
  })

  it('keep the winding of the face mesh', () => {
    const order = new Map<string, string>()
    for (let t = 0; t < FACE_MESH_TRIANGLES.length; t += 3) {
      const tri = [FACE_MESH_TRIANGLES[t]!, FACE_MESH_TRIANGLES[t + 1]!, FACE_MESH_TRIANGLES[t + 2]!]
      order.set([...tri].sort((a, b) => a - b).join(','), tri.join(','))
    }
    for (let t = 0; t < FACE_TEXTURE_TRIANGLES.length; t += 3) {
      const tri = [FACE_TEXTURE_TRIANGLES[t]!, FACE_TEXTURE_TRIANGLES[t + 1]!, FACE_TEXTURE_TRIANGLES[t + 2]!]
      expect(order.get([...tri].sort((a, b) => a - b).join(','))).toBe(tri.join(','))
    }
  })

  it('leave each hole open: no kept triangle lies inside the contour of an eye or the mouth', () => {
    for (const [name, contour] of Object.entries(FACE_HOLES)) {
      const polygon = contour.map(uv)
      for (let t = 0; t < FACE_TEXTURE_TRIANGLES.length; t += 3) {
        const a = uv(FACE_TEXTURE_TRIANGLES[t]!)
        const b = uv(FACE_TEXTURE_TRIANGLES[t + 1]!)
        const c = uv(FACE_TEXTURE_TRIANGLES[t + 2]!)
        const centroid: [number, number] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3]
        expect(inside(centroid, polygon), `${name}: triangle ${t / 3}`).toBe(false)
      }
    }
  })

  it('keep the lips and eyelids: every hole contour edge still borders a painted triangle', () => {
    const edges = new Set<string>()
    for (let t = 0; t < FACE_TEXTURE_TRIANGLES.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = FACE_TEXTURE_TRIANGLES[t + k]!
        const b = FACE_TEXTURE_TRIANGLES[t + ((k + 1) % 3)]!
        edges.add(`${Math.min(a, b)},${Math.max(a, b)}`)
      }
    }
    for (const contour of Object.values(FACE_HOLES)) {
      contour.forEach((a, k) => {
        const b = contour[(k + 1) % contour.length]!
        expect(edges.has(`${Math.min(a, b)},${Math.max(a, b)}`), `edge ${a}-${b}`).toBe(true)
      })
    }
  })
})

/** Even-odd test of a point against a closed polygon. */
function inside([x, y]: [number, number], polygon: [number, number][]): boolean {
  let result = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!
    const [xj, yj] = polygon[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) result = !result
  }
  return result
}

describe('face texture winding', () => {
  it('is counter-clockwise as the template shows the face (an unmirrored camera image): the front side faces the camera', () => {
    let ccw = 0
    for (let t = 0; t < FACE_TEXTURE_TRIANGLES.length; t += 3) {
      const [ax, ay] = uv(FACE_TEXTURE_TRIANGLES[t]!)
      const [bx, by] = uv(FACE_TEXTURE_TRIANGLES[t + 1]!)
      const [cx, cy] = uv(FACE_TEXTURE_TRIANGLES[t + 2]!)
      // Signed area with y up (v runs down).
      if ((bx - ax) * (ay - cy) - (ay - by) * (cx - ax) > 0) ccw++
    }
    expect(ccw).toBe(FACE_TEXTURE_TRIANGLES.length / 3)
  })
})
