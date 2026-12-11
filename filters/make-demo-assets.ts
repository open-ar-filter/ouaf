/**
 * Rebuilds the generated assets of the demo filters (#37): `glasses/assets/glasses.glb`, `wink-crown/assets/crown.glb`
 * and their copies in `stress/assets/`, and the dog's (`dog/assets/`, #263: fur, ears, tongue, bubble). Every shape and
 * image is computed here, from code (tubes along curves, discs, spheres, a zig-zag band, swept surfaces, noise and
 * strokes on the face's UV template): no third-party model or image. Our own work, dedicated to the public domain
 * (CC0-1.0), like the demos. No npm dependency: a small glTF 2.0 / GLB writer and a PNG writer are below. The dog's
 * fur, a fine grain a PNG barely compresses (5 MB), is then encoded as lossy WebP (about 1 MB) by libwebp's `cwebp`,
 * which must be on the PATH (`apt install webp`, `brew install webp`). Seeded: the same files every run.
 *
 *   node filters/make-demo-assets.ts
 *
 * Units are face units (spec §5.1: 1 = the distance between the eye centres), +x right, +y up, +z towards the camera,
 * so the models need no `scale` on their anchor.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { CANONICAL_MESH } from '../packages/core/src/anchoring/canonical-mesh.ts'
import { FACE_MESH_TRIANGLES, FACE_OVAL } from '../packages/core/src/anchoring/face-mesh.ts'
import { FACE_MESH_UVS } from '../packages/core/src/anchoring/face-uv.ts'
import { writeSkirt } from '../packages/core/src/anchoring/head-skirt.ts'
import { headUv } from '../packages/core/src/anchoring/head-uv.ts'

const here = dirname(fileURLToPath(import.meta.url))

type V3 = [number, number, number]

/** Triangles with per-vertex normals, and optionally vertex colors (linear RGBA). */
interface Geometry {
  positions: number[]
  normals: number[]
  indices: number[]
  colors?: number[]
  /** Texture coordinates (`TEXCOORD_0`). */
  uvs?: number[]
}

const geometry = (): Geometry => ({ positions: [], normals: [], indices: [] })

function merge(...parts: Geometry[]): Geometry {
  const out = geometry()
  for (const g of parts) {
    const base = out.positions.length / 3
    out.positions.push(...g.positions)
    out.normals.push(...g.normals)
    out.indices.push(...g.indices.map((i) => i + base))
  }
  return out
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function normalize(a: V3): V3 {
  const l = Math.hypot(...a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/**
 * A tube of radius `r` along `path` (`sides` vertices around), with a rotation-minimizing frame so it does not
 * twist. `closed`: the path loops (a rim). Open ends are left open: they sit inside other parts or behind the head.
 */
function tube(path: V3[], r: number, sides = 12, closed = false): Geometry {
  const g = geometry()
  const n = path.length
  const tangent = (i: number): V3 => {
    const prev = path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!
    const next = path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!
    return normalize(sub(next, prev))
  }
  // Initial normal: any vector perpendicular to the first tangent.
  const t0 = tangent(0)
  let normal = normalize(cross(t0, Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
  let prevT = t0
  for (let i = 0; i < n; i++) {
    const t = tangent(i)
    // Parallel transport: remove the component of the previous normal along the new tangent.
    if (i > 0) {
      const d = dot(normal, t)
      normal = normalize([normal[0] - d * t[0], normal[1] - d * t[1], normal[2] - d * t[2]])
    }
    prevT = t
    const binormal = cross(prevT, normal)
    const p = path[i]!
    for (let s = 0; s < sides; s++) {
      const a = (2 * Math.PI * s) / sides
      const dir: V3 = [
        Math.cos(a) * normal[0] + Math.sin(a) * binormal[0],
        Math.cos(a) * normal[1] + Math.sin(a) * binormal[1],
        Math.cos(a) * normal[2] + Math.sin(a) * binormal[2],
      ]
      g.positions.push(p[0] + r * dir[0], p[1] + r * dir[1], p[2] + r * dir[2])
      g.normals.push(...dir)
    }
  }
  const rings = closed ? n : n - 1
  for (let i = 0; i < rings; i++) {
    const a = i * sides
    const b = ((i + 1) % n) * sides
    for (let s = 0; s < sides; s++) {
      const s1 = (s + 1) % sides
      g.indices.push(a + s, b + s, b + s1, a + s, b + s1, a + s1)
    }
  }
  return g
}

/** Points of a superellipse (a rounded rectangle for n ≈ 4) of half-axes `a`, `b`, centred on `c`, in the xy plane. */
function superellipse(c: V3, a: number, b: number, n: number, count: number): V3[] {
  const pts: V3[] = []
  for (let i = 0; i < count; i++) {
    const t = (2 * Math.PI * i) / count
    const cos = Math.cos(t)
    const sin = Math.sin(t)
    pts.push([c[0] + a * Math.sign(cos) * Math.abs(cos) ** (2 / n), c[1] + b * Math.sign(sin) * Math.abs(sin) ** (2 / n), c[2]])
  }
  return pts
}

/** A flat polygon facing +z (and -z: two layers), filled as a fan from its centre. */
function fan(center: V3, outline: V3[]): Geometry {
  const g = geometry()
  for (const z of [1, -1]) {
    const base = g.positions.length / 3
    g.positions.push(...center)
    g.normals.push(0, 0, z)
    for (const p of outline) {
      g.positions.push(...p)
      g.normals.push(0, 0, z)
    }
    for (let i = 0; i < outline.length; i++) {
      const a = base + 1 + i
      const b = base + 1 + ((i + 1) % outline.length)
      if (z > 0) g.indices.push(base, a, b)
      else g.indices.push(base, b, a)
    }
  }
  return g
}

function sphere(c: V3, r: number, segments = 12, rings = 8): Geometry {
  const g = geometry()
  for (let i = 0; i <= rings; i++) {
    const v = (Math.PI * i) / rings
    for (let j = 0; j <= segments; j++) {
      const u = (2 * Math.PI * j) / segments
      const n: V3 = [Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u)]
      g.positions.push(c[0] + r * n[0], c[1] + r * n[1], c[2] + r * n[2])
      g.normals.push(...n)
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * (segments + 1) + j
      const b = a + segments + 1
      g.indices.push(a, a + 1, b, b, a + 1, b + 1)
    }
  }
  return g
}

// ---------------------------------------------------------------------------------------------
// A small glTF 2.0 writer: one binary buffer (the GLB BIN chunk), 4-byte aligned views, PBR materials.

interface Material {
  name: string
  color: [number, number, number, number]
  metallic: number
  roughness: number
  emissive?: V3
  blend?: boolean
  doubleSided?: boolean
  /** A base colour texture: a PNG file, embedded, repeated. */
  texture?: Uint8Array
}

class Gltf {
  json: any = {
    asset: { version: '2.0', generator: 'ouaf make-demo-assets' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    accessors: [],
    bufferViews: [],
    buffers: [{ byteLength: 0 }],
  }
  chunks: Uint8Array[] = []
  length = 0

  view(bytes: Uint8Array, target?: number): number {
    const byteOffset = this.length
    this.chunks.push(bytes)
    this.length += bytes.length
    const pad = (4 - (this.length % 4)) % 4
    if (pad) {
      this.chunks.push(new Uint8Array(pad))
      this.length += pad
    }
    this.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.length, ...(target ? { target } : {}) })
    return this.json.bufferViews.length - 1
  }

  floats(values: number[], type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', target?: number): number {
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type]
    const data = new Float32Array(values)
    const min = Array.from({ length: n }, (_, k) => Math.min(...data.filter((_, i) => i % n === k)))
    const max = Array.from({ length: n }, (_, k) => Math.max(...data.filter((_, i) => i % n === k)))
    const bufferView = this.view(new Uint8Array(data.buffer), target)
    this.json.accessors.push({ bufferView, componentType: 5126, count: data.length / n, type, min, max })
    return this.json.accessors.length - 1
  }

  material(m: Material): number {
    const baseColorTexture = m.texture ? { baseColorTexture: { index: this.texture(m.texture) } } : {}
    this.json.materials.push({
      name: m.name,
      pbrMetallicRoughness: { baseColorFactor: m.color, metallicFactor: m.metallic, roughnessFactor: m.roughness, ...baseColorTexture },
      ...(m.emissive ? { emissiveFactor: m.emissive } : {}),
      ...(m.blend ? { alphaMode: 'BLEND' } : {}),
      ...(m.doubleSided ? { doubleSided: true } : {}),
    })
    return this.json.materials.length - 1
  }

  /** An embedded PNG image, repeated, with mipmaps. */
  texture(png: Uint8Array): number {
    ;(this.json.images ??= []).push({ bufferView: this.view(png), mimeType: 'image/png' })
    this.json.samplers ??= [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }]
    ;(this.json.textures ??= []).push({ sampler: 0, source: this.json.images.length - 1 })
    return this.json.textures.length - 1
  }

  /** A mesh with one primitive per (geometry, material) pair. */
  mesh(name: string, parts: Array<[Geometry, number]>): number {
    const primitives = parts.map(([g, material]) => {
      const POSITION = this.floats(g.positions, 'VEC3', 34962)
      const NORMAL = this.floats(g.normals, 'VEC3', 34962)
      const COLOR_0 = g.colors ? this.floats(g.colors, 'VEC4', 34962) : undefined
      const TEXCOORD_0 = g.uvs ? this.floats(g.uvs, 'VEC2', 34962) : undefined
      const big = g.positions.length / 3 > 65535
      const indices = big ? new Uint32Array(g.indices) : new Uint16Array(g.indices)
      const bufferView = this.view(new Uint8Array(indices.buffer), 34963)
      this.json.accessors.push({ bufferView, componentType: big ? 5125 : 5123, count: indices.length, type: 'SCALAR' })
      const attributes = { POSITION, NORMAL, ...(COLOR_0 === undefined ? {} : { COLOR_0 }), ...(TEXCOORD_0 === undefined ? {} : { TEXCOORD_0 }) }
      return { attributes, indices: this.json.accessors.length - 1, material }
    })
    this.json.meshes.push({ name, primitives })
    return this.json.meshes.length - 1
  }

  node(def: { name: string; mesh?: number; children?: number[]; translation?: V3 }, root = false): number {
    this.json.nodes.push(def)
    const index = this.json.nodes.length - 1
    if (root) this.json.scenes[0].nodes.push(index)
    return index
  }

  /** A named animation: channels sampled at `times` (s), linear interpolation. */
  animation(name: string, channels: Array<{ node: number; path: 'translation' | 'rotation'; times: number[]; values: number[] }>): void {
    const samplers = channels.map((c) => ({
      input: this.floats(c.times, 'SCALAR'),
      output: this.floats(c.values, c.path === 'rotation' ? 'VEC4' : 'VEC3'),
      interpolation: 'LINEAR',
    }))
    ;(this.json.animations ??= []).push({
      name,
      samplers,
      channels: channels.map((c, i) => ({ sampler: i, target: { node: c.node, path: c.path } })),
    })
  }

  glb(): Uint8Array {
    this.json.buffers[0].byteLength = this.length
    let json = new TextEncoder().encode(JSON.stringify(this.json))
    const jsonPad = (4 - (json.length % 4)) % 4
    json = Uint8Array.from([...json, ...new Array<number>(jsonPad).fill(0x20)])
    const total = 12 + 8 + json.length + 8 + this.length
    const glb = new Uint8Array(total)
    const view = new DataView(glb.buffer)
    view.setUint32(0, 0x46546c67, true) // "glTF"
    view.setUint32(4, 2, true)
    view.setUint32(8, total, true)
    view.setUint32(12, json.length, true)
    view.setUint32(16, 0x4e4f534a, true) // "JSON"
    glb.set(json, 20)
    let p = 20 + json.length
    view.setUint32(p, this.length, true)
    view.setUint32(p + 4, 0x004e4942, true) // "BIN"
    p += 8
    for (const c of this.chunks) {
      glb.set(c, p)
      p += c.length
    }
    return glb
  }
}

/** Samples `fn(t)` every 1/30 s over `duration` (s), the end included. */
function sample(duration: number, fn: (t: number) => number[]): { times: number[]; values: number[] } {
  const steps = Math.round(duration * 30)
  const times: number[] = []
  const values: number[] = []
  for (let i = 0; i <= steps; i++) {
    const t = (duration * i) / steps
    times.push(t)
    values.push(...fn(t))
  }
  return { times, values }
}

// ---------------------------------------------------------------------------------------------
// Glasses: two rounded rims around the eyes (x = ±0.5), a bridge, temples going back over the ears (hidden by the
// head with `occlusion: "head"`), and tinted, half-transparent lenses. Origin: the `eyes` anchor.

function glasses(): Gltf {
  const g = new Gltf()
  const acetate = g.material({ name: 'frame', color: [0.55, 0.03, 0.08, 1], metallic: 0, roughness: 0.25 })
  const lens = g.material({ name: 'lens', color: [0.1, 0.35, 0.45, 0.35], metallic: 0, roughness: 0.05, blend: true, doubleSided: true })
  const rimR = 0.045
  const rims = [-1, 1].map((side) => superellipse([0.52 * side, 0, 0], 0.4, 0.29, 3.5, 64))
  const frame = merge(
    ...rims.map((pts) => tube(pts, rimR, 10, true)),
    // Bridge: a small arch between the inner edges of the rims.
    tube(Array.from({ length: 13 }, (_, i) => {
      const x = -0.14 + (0.28 * i) / 12
      return [x, 0.1 + 0.05 * Math.cos((Math.PI * x) / 0.28), 0.01] as V3
    }), 0.035, 10),
    // Temples: from the outer edge of each rim (x = ±0.92), back along -z to behind the ears, opening to ±1.2 (about the
    // width of a head near the ear, so that they rest on it) and bending down at the end.
    ...[-1, 1].map((side) =>
      tube(Array.from({ length: 24 }, (_, i) => {
        const u = i / 23
        const z = -0.05 - 1.75 * u
        const y = 0.1 - (u > 0.75 ? 0.6 * ((u - 0.75) / 0.25) ** 2 : 0)
        return [side * (0.92 + 0.28 * Math.sin(Math.min(1, u * 2.5) * (Math.PI / 2))), y, z] as V3
      }), 0.035, 8),
    ),
  )
  const lenses = merge(...rims.map((pts, i) => fan([0.52 * (i === 0 ? -1 : 1), 0, -0.005], pts.map(([x, y]) => [x, y, -0.005] as V3))))
  const mesh = g.mesh('glasses', [[frame, acetate], [lenses, lens]])
  g.node({ name: 'glasses', mesh }, true)
  return g
}

// ---------------------------------------------------------------------------------------------
// Crown: a gold band of 8 spikes with gems, centred on its axis (y up), base at y = 0. Two animations:
// - `drop` (0.9 s, on the root node): falls from above and bounces into place; played when a face appears.
// - `spin` (1 s, on the inner node): a full turn around y with a little hop; the wink-crown script plays it.
// Both end at the rest pose, so either can follow the other.

function crown(): Gltf {
  const g = new Gltf()
  const gold = g.material({ name: 'gold', color: [1, 0.72, 0.25, 1], metallic: 1, roughness: 0.3, doubleSided: true })
  const ruby = g.material({ name: 'ruby', color: [0.85, 0.02, 0.08, 1], metallic: 0, roughness: 0.15, emissive: [0.25, 0, 0.02] })
  const sapphire = g.material({ name: 'sapphire', color: [0.05, 0.2, 0.9, 1], metallic: 0, roughness: 0.15, emissive: [0, 0.03, 0.2] })
  const R = 0.72
  const H = 0.28
  const SPIKE = 0.32
  const N = 8
  const SEG = 96
  // Spike profile: peaks at θ = 2πk/N, so one peak faces the camera (θ = π/2 is +z).
  const top = (theta: number) => {
    const u = (((theta * N) / (2 * Math.PI) + 0.25 * N + 0.5) % 1 + 1) % 1
    return H + SPIKE * (1 - Math.abs(2 * u - 1))
  }
  const band = geometry()
  for (let i = 0; i <= SEG; i++) {
    const t = (2 * Math.PI * i) / SEG
    const c = Math.cos(t)
    const s = Math.sin(t)
    band.positions.push(R * c, 0, R * s, R * c, top(t), R * s)
    band.normals.push(c, 0, s, c, 0, s)
    if (i < SEG) {
      const a = 2 * i
      band.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
    }
  }
  const circle = (r: number, y: number): V3[] => Array.from({ length: 96 }, (_, i) => [r * Math.cos((2 * Math.PI * i) / 96), y, r * Math.sin((2 * Math.PI * i) / 96)] as V3)
  const goldParts = merge(band, tube(circle(R, 0), 0.05, 10, true), tube(circle(R, H * 0.55), 0.025, 8, true))
  const peaks: V3[] = Array.from({ length: N }, (_, k) => {
    const t = (2 * Math.PI * k) / N + Math.PI / 2
    return [R * Math.cos(t), H + SPIKE + 0.03, R * Math.sin(t)]
  })
  const bandGems: V3[] = Array.from({ length: N }, (_, k) => {
    const t = (2 * Math.PI * (k + 0.5)) / N + Math.PI / 2
    return [(R + 0.03) * Math.cos(t), H * 0.55, (R + 0.03) * Math.sin(t)]
  })
  const mesh = g.mesh('crown', [
    [goldParts, gold],
    [merge(...peaks.map((p) => sphere(p, 0.06))), ruby],
    [merge(...bandGems.map((p) => sphere(p, 0.07))), sapphire],
  ])
  const inner = g.node({ name: 'spin', mesh })
  const root = g.node({ name: 'crown', children: [inner] }, true)

  // A fall with a bounce: y = 3 → 0 by 0.45 s (accelerating), up to 0.3 and back by 0.75 s, then rest.
  const drop = sample(0.9, (t) => {
    let y = 0
    if (t < 0.45) y = 3 * (1 - (t / 0.45) ** 2)
    else if (t < 0.75) y = 0.3 * Math.sin((Math.PI * (t - 0.45)) / 0.3)
    return [0, y, 0]
  })
  g.animation('drop', [{ node: root, path: 'translation', ...drop }])
  // A turn around y, eased in and out; the hop peaks halfway.
  const ease = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * t)
  const turn = sample(1, (t) => {
    const a = Math.PI * ease(t) // half the angle: quaternion (0, sin(a), 0, cos(a)) turns by 2a
    return [0, Math.sin(a), 0, Math.cos(a)]
  })
  const hop = sample(1, (t) => [0, 0.45 * Math.sin(Math.PI * t), 0])
  g.animation('spin', [
    { node: inner, path: 'rotation', ...turn },
    { node: inner, path: 'translation', ...hop },
  ])
  return g
}

// ---------------------------------------------------------------------------------------------
// The dog "Ouaf" (#263), in the plush style: floppy ears (one model per ear, so that each can swing and rise on its
// own) and the fur painted on the face's UV template. Colours of the plush sketch, golden coat.

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
const lerp3 = (a: V3, b: V3, t: number): V3 => add(mul(a, 1 - t), mul(b, t))
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
const hex = (h: string): V3 => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as V3
/** sRGB 0–255 → linear 0–1, for glTF vertex colors. */
const linear = (c: V3): V3 => c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as V3

/** WebP quality of the fur (cwebp `-q`): the grain holds up to the eye at this level. */
const FUR_QUALITY = 90

const COAT = {
  fur: hex('#E9A35B'),
  cream: hex('#FFF1DC'),
  spot: hex('#B5652B'),
  patch: hex('#C9813F'),
  seam: hex('#B97A45'),
  nose: hex('#3B2416'),
  ear: hex('#C97B3A'),
  earTip: hex('#A8612A'),
  earInner: hex('#F6C99A'),
  tongue: hex('#EE7B86'),
  tongueGroove: hex('#C9505F'),
}

/** Seeded random in [0, 1) (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function bezier(p: V3[], t: number): V3 {
  const [a, b, c, d] = p as [V3, V3, V3, V3]
  const s = 1 - t
  return add(add(mul(a, s * s * s), mul(b, 3 * s * s * t)), add(mul(c, 3 * s * t * t), mul(d, t * t * t)))
}

/**
 * Where each ear is attached in the frame of the `head` anchor: the filter places the ear models there, and turns them
 * around it. The ear of +x; the other one is its mirror.
 */
const EAR_ROOT: V3 = [0.68, 1.25, 0.4]

/**
 * A floppy ear, its root at the origin: a surface swept along a Bézier spine (up from the top of the head, then folding
 * down beside it), a leaf outline, a cupped cross-section, smooth normals, vertex colours (the coat outside, darker
 * towards the tip, pink inside). `side` 1: the ear of +x; -1: its mirror.
 */
function earGeometry(side: 1 | -1): Geometry {
  const ALONG = 48
  const AROUND = 40
  const spine: V3[] = [[0.68, 1.25, 0.4], [1.2, 1.95, 0.6], [1.7, 1.25, 0.7], [1.6, 0.05, 0.8]].map((p) =>
    sub(p as V3, EAR_ROOT),
  )
  const outside = linear(COAT.ear)
  const tipColor = linear(COAT.earTip)
  const inside = linear(COAT.earInner)
  const g: Geometry = { positions: [], normals: [], indices: [], colors: [], uvs: [] }
  for (let i = 0; i <= ALONG; i++) {
    const u = i / ALONG
    const p = bezier(spine, u)
    const t = normalize(sub(bezier(spine, Math.min(1, u + 0.01)), bezier(spine, Math.max(0, u - 0.01))))
    const across = normalize(cross(t, [0.35, 0, 1])) // across the ear, in the plane of the face
    const out = cross(across, t) // out of the ear, mostly +x (away from the head)
    // Outline: narrow at the root (sunk in the head), widest low, a round tip.
    const tip = u > 0.68 ? Math.sqrt(Math.max(0, 1 - ((u - 0.68) / 0.32) ** 2)) : 1
    const ends = tip * Math.min(1, Math.sqrt(u / 0.05))
    const half = (0.2 + 0.3 * smooth(0, 0.8, u)) * ends
    const thick = (0.035 + 0.04 * (1 - u)) * ends
    const cup = 0.1 * half
    for (let j = 0; j < AROUND; j++) {
      const v = (2 * Math.PI * j) / AROUND
      const c = Math.cos(v)
      const s = Math.sin(v)
      const q = add(add(p, mul(across, half * c)), mul(out, thick * s - cup * c * c))
      g.positions.push(side * q[0], q[1], q[2])
      // The felt's hairs run along the ear, towards the tip: the ear is about 2.6 face units long, 1.2 around.
      g.uvs!.push((j / AROUND) * EAR_AROUND / FELT_TILE, (u * EAR_LENGTH) / FELT_TILE)
      const fur = lerp3(outside, tipColor, smooth(0.45, 1, u) * 0.85 + 0.15 * Math.abs(c) ** 4)
      const inner = lerp3(inside, fur, Math.min(1, smooth(0.55, 0.9, Math.abs(c)) + smooth(0.8, 1, u)))
      g.colors!.push(...lerp3(inner, fur, smooth(-0.25, 0.25, s)), 1)
    }
  }
  for (let i = 0; i < ALONG; i++) {
    for (let j = 0; j < AROUND; j++) {
      const a = i * AROUND + j
      const b = i * AROUND + ((j + 1) % AROUND)
      // The mirror reverses the winding.
      if (side === 1) g.indices.push(a, a + AROUND, b, b, a + AROUND, b + AROUND)
      else g.indices.push(a, b, a + AROUND, b, b + AROUND, a + AROUND)
    }
  }
  // Smooth normals: the sum of the adjacent triangle normals (area weighted).
  const n = new Array<number>(g.positions.length).fill(0)
  const at = (k: number): V3 => [g.positions[3 * k]!, g.positions[3 * k + 1]!, g.positions[3 * k + 2]!]
  for (let k = 0; k < g.indices.length; k += 3) {
    const [a, b, c] = [g.indices[k]!, g.indices[k + 1]!, g.indices[k + 2]!]
    const f = cross(sub(at(b), at(a)), sub(at(c), at(a)))
    for (const v of [a, b, c]) for (let d = 0; d < 3; d++) n[3 * v + d]! += f[d]!
  }
  for (let k = 0; k < n.length; k += 3) g.normals.push(...normalize([n[k]!, n[k + 1]!, n[k + 2]!]))
  return g
}

function dogEar(side: 1 | -1): Gltf {
  const g = new Gltf()
  const felt = g.material(FELT)
  g.node({ name: side === 1 ? 'ear.R' : 'ear.L', mesh: g.mesh('ear', [[earGeometry(side), felt]]) }, true)
  return g
}

/**
 * The material of the ears: matte felt, the vertex colours give the coat. Its colour factor darkens them
 * to match the fur, which is not lit (a face texture) while the models are (image-based lighting brightens them).
 */
/** Face units covered by one repeat of the felt texture, and the size of the ears for its texture coordinates. */
const FELT_TILE = 0.6
const EAR_LENGTH = 2.6
const EAR_AROUND = 1.2

/**
 * The felt of the ears: a light grey tile (it multiplies the coat colours) of fine grain and short hairs
 * along +v, repeated without seams (the noise lattice and the hairs wrap around). 256 px for `FELT_TILE` face units:
 * the grain and hairs about the size of the fur's.
 */
function feltTile(): Uint8Array {
  const S = 256
  const fine = valueNoise(21, 2, S / 2)
  const coarse = valueNoise(22, 8, S / 8)
  const value = new Float32Array(S * S)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) value[y * S + x] = 1 + (fine(x, y) - 0.5) * 0.2 + (coarse(x, y) - 0.5) * 0.14
  }
  const rand = rng(23)
  for (let h = 0; h < 9000; h++) {
    const x = rand() * S
    const y = rand() * S
    const angle = Math.PI / 2 + (rand() - 0.5) * 0.8
    const shade = 1 + (rand() - 0.5) * 0.5
    const steps = Math.ceil(4 + rand() * 8)
    for (let s = 0; s < steps; s++) {
      const px = (((Math.round(x + Math.cos(angle) * s)) % S) + S) % S
      const py = (((Math.round(y + Math.sin(angle) * s)) % S) + S) % S
      const i = py * S + px
      value[i] = value[i]! * (1 + (shade - 1) * 0.6 * (1 - s / steps))
    }
  }
  const rgba = new Uint8Array(S * S * 4)
  for (let i = 0; i < S * S; i++) {
    const v = Math.max(0, Math.min(255, Math.round(232 * value[i]!)))
    rgba.set([v, v, v, 255], i * 4)
  }
  return png(bleed(rgba, S), S, S)
}

const FELT_TEXTURE = feltTile()
const FELT: Material = { name: 'felt', color: [0.8, 0.67, 0.5, 1], metallic: 0, roughness: 1, doubleSided: true, texture: FELT_TEXTURE }
/** The tongue's felt: lighter than the ears' (it is lit too, and should stay pink). */
const TONGUE_FELT: Material = { name: 'tongue', color: [0.9, 0.85, 0.85, 1], metallic: 0, roughness: 1, doubleSided: true, texture: FELT_TEXTURE }

/**
 * The tongue, its root at the origin (in the mouth): a flat felt strip that comes out forward, then hangs down over
 * the lower lip and the chin, with a groove down its middle and a round tip. About 0.55 face units wide and 0.85 long.
 */
function tongueGeometry(): Geometry {
  const ALONG = 32
  const AROUND = 36
  const spine: V3[] = [[0, 0, 0], [0, -0.02, 0.32], [0, -0.5, 0.42], [0, -0.78, 0.3]]
  const g: Geometry = { positions: [], normals: [], indices: [], colors: [], uvs: [] }
  for (let i = 0; i <= ALONG; i++) {
    const u = i / ALONG
    const p = bezier(spine, u)
    const t = normalize(sub(bezier(spine, Math.min(1, u + 0.01)), bezier(spine, Math.max(0, u - 0.01))))
    const across: V3 = [1, 0, 0]
    const out = cross(t, across) // the top of the tongue (towards the camera, then forward and up)
    const tip = u > 0.7 ? Math.sqrt(Math.max(0, 1 - ((u - 0.7) / 0.3) ** 2)) : 1
    const ends = tip * Math.min(1, Math.sqrt(0.3 + u / 0.1))
    const half = (0.22 + 0.06 * smooth(0, 0.7, u)) * ends
    const thick = 0.06 * ends
    for (let j = 0; j < AROUND; j++) {
      const v = (2 * Math.PI * j) / AROUND
      const c = Math.cos(v)
      const sn = Math.sin(v)
      // The groove: the top dips along the middle.
      const groove = sn > 0 ? 0.035 * ends * Math.exp(-((c / 0.25) ** 2)) : 0
      const q = add(add(p, mul(across, half * c)), mul(out, thick * sn - groove))
      g.positions.push(q[0], q[1], q[2])
      g.uvs!.push((j / AROUND) * 1.2 / FELT_TILE, (u * 0.9) / FELT_TILE)
      const shade = lerp3(COAT.tongue, COAT.tongueGroove, sn > 0 ? Math.exp(-((c / 0.18) ** 2)) * 0.8 : 0.35)
      g.colors!.push(...linear(shade), 1)
    }
  }
  for (let i = 0; i < ALONG; i++) {
    for (let j = 0; j < AROUND; j++) {
      const a = i * AROUND + j
      const b = i * AROUND + ((j + 1) % AROUND)
      g.indices.push(a, b, a + AROUND, b, b + AROUND, a + AROUND)
    }
  }
  const n = new Array<number>(g.positions.length).fill(0)
  const at = (k: number): V3 => [g.positions[3 * k]!, g.positions[3 * k + 1]!, g.positions[3 * k + 2]!]
  for (let k = 0; k < g.indices.length; k += 3) {
    const [a, b, c] = [g.indices[k]!, g.indices[k + 1]!, g.indices[k + 2]!]
    const f = cross(sub(at(b), at(a)), sub(at(c), at(a)))
    for (const v of [a, b, c]) for (let d = 0; d < 3; d++) n[3 * v + d]! += f[d]!
  }
  for (let k = 0; k < n.length; k += 3) g.normals.push(...normalize([n[k]!, n[k + 1]!, n[k + 2]!]))
  return g
}

function dogTongue(): Gltf {
  const g = new Gltf()
  g.node({ name: 'tongue', mesh: g.mesh('tongue', [[tongueGeometry(), g.material(TONGUE_FELT)]]) }, true)
  return g
}

/**
 * The speech bubble of the bark: a cream felt patch with a stitched edge and a tail at the bottom left (towards the
 * face, the bubble being on the right of the head), as an SVG, 400 × 300.
 */
function dogBubble(): string {
  const brown = '#8A5530'
  const path = 'M60,40 Q60,20 80,20 L340,20 Q380,20 380,60 L380,180 Q380,220 340,220 L150,220 L70,285 L95,220 L80,220 Q40,220 40,180 L40,60 Q40,40 60,40 Z'
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">',
    `<path d="${path}" fill="#FFF1DC" stroke="${brown}" stroke-width="10" stroke-linejoin="round"/>`,
    `<path d="${path}" fill="none" stroke="#B97A45" stroke-width="4" stroke-dasharray="14 10" stroke-linecap="round" transform="translate(210 152.5) scale(0.9) translate(-210 -152.5)"/>`,
    '</svg>',
    '',
  ].join('\n')
}



/** Size of the fur texture, and the scale from the 1024 px of the UV template. */
const FUR_SIZE = 1024
const FK = FUR_SIZE / 1024

/**
 * Smooth value noise in [0, 1], `cell` pixels per lattice cell; it repeats every `period` cells (a power of two up to
 * 256).
 */
function valueNoise(seed: number, cell: number, period = 256): (x: number, y: number) => number {
  const r = rng(seed)
  const N = 256
  const table = Float32Array.from({ length: N * N }, () => r())
  const at = (x: number, y: number) => table[(y & (period - 1)) * N + (x & (period - 1))]!
  const fade = (t: number) => t * t * (3 - 2 * t)
  return (x, y) => {
    const fx = x / cell
    const fy = y / cell
    const x0 = Math.floor(fx)
    const y0 = Math.floor(fy)
    const tx = fade(fx - x0)
    const ty = fade(fy - y0)
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx
    return a + (b - a) * ty
  }
}

/** Calls `fn` for each texel of each triangle of the face mesh in UV space, with its barycentric weights. */
function rasterizeFace(fn: (texel: number, ids: readonly [number, number, number], w: V3) => void): void {
  const S = FUR_SIZE
  const tri = FACE_MESH_TRIANGLES
  for (let t = 0; t < tri.length; t += 3) {
    const ids = [tri[t]!, tri[t + 1]!, tri[t + 2]!] as const
    const [a, b, c] = ids.map((i) => [FACE_MESH_UVS[i * 2]! * S, FACE_MESH_UVS[i * 2 + 1]! * S] as const) as [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ]
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    if (area === 0) continue
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])))
    const maxX = Math.min(S - 1, Math.ceil(Math.max(a[0], b[0], c[0])))
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])))
    const maxY = Math.min(S - 1, Math.ceil(Math.max(a[1], b[1], c[1])))
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5
        const py = y + 0.5
        const w0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area
        const w1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area
        const w2 = 1 - w0 - w1
        if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) fn(y * S + x, ids, [w0, w1, w2])
      }
    }
  }
}

/** Coverage of the face in UV space (1 inside), feathered over its last `feather` template pixels. */
function faceMask(feather: number): Float32Array {
  const S = FUR_SIZE
  const mask = new Float32Array(S * S)
  rasterizeFace((i) => (mask[i] = 1))
  const r = Math.max(1, Math.round(feather * FK))
  const clamp = (v: number) => Math.min(S - 1, Math.max(0, v))
  // A box blur, twice: rows then columns.
  const blur = (src: Float32Array) => {
    const tmp = new Float32Array(S * S)
    const out = new Float32Array(S * S)
    for (let y = 0; y < S; y++) {
      let acc = 0
      for (let x = -r; x <= r; x++) acc += src[y * S + clamp(x)]!
      for (let x = 0; x < S; x++) {
        tmp[y * S + x] = acc / (2 * r + 1)
        acc += src[y * S + clamp(x + r + 1)]! - src[y * S + clamp(x - r)]!
      }
    }
    for (let x = 0; x < S; x++) {
      let acc = 0
      for (let y = -r; y <= r; y++) acc += tmp[clamp(y) * S + x]!
      for (let y = 0; y < S; y++) {
        out[y * S + x] = acc / (2 * r + 1)
        acc += tmp[clamp(y + r + 1) * S + x]! - tmp[clamp(y - r) * S + x]!
      }
    }
    return out
  }
  const soft = blur(blur(mask))
  for (let i = 0; i < soft.length; i++) soft[i] = mask[i] ? smooth(0.5, 0.98, soft[i]!) : 0
  return soft
}

/** Where the face fur is painted: the face mesh in UV space, grown by `grow` texels so that the texture is opaque up
 * to the contour of the face, where the head part (`dogFurHead`) takes over. */
function faceRegion(grow: number): Uint8Array {
  const S = FUR_SIZE
  const raw = new Uint8Array(S * S)
  rasterizeFace((i) => (raw[i] = 1))
  const out = new Uint8Array(S * S)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (!raw[y * S + x]) continue
      for (let dy = -grow; dy <= grow; dy++) {
        for (let dx = -grow; dx <= grow; dx++) {
          const px = x + dx
          const py = y + dy
          if (px >= 0 && py >= 0 && px < S && py < S) out[py * S + px] = 1
        }
      }
    }
  }
  return out
}

/** The vertex normals of the neutral face (head frame: +y up, +z towards the camera), 3 floats per vertex. */
function vertexNormals(): Float32Array {
  const V = CANONICAL_MESH.length / 3
  const vn = new Float32Array(V * 3)
  const tri = FACE_MESH_TRIANGLES
  const P = (i: number): V3 => [CANONICAL_MESH[i * 3]!, CANONICAL_MESH[i * 3 + 1]!, CANONICAL_MESH[i * 3 + 2]!]
  for (let t = 0; t < tri.length; t += 3) {
    const [a, b, c] = [P(tri[t]!), P(tri[t + 1]!), P(tri[t + 2]!)]
    const n = cross(sub(b, a), sub(c, a))
    for (let j = 0; j < 3; j++) for (let d = 0; d < 3; d++) vn[tri[t + j]! * 3 + d]! += n[d]!
  }
  // Towards the camera at the nose tip (landmark 1).
  const flip = vn[1 * 3 + 2]! < 0 ? -1 : 1
  for (let i = 0; i < V; i++) {
    const l = Math.hypot(vn[i * 3]!, vn[i * 3 + 1]!, vn[i * 3 + 2]!) || 1
    for (let d = 0; d < 3; d++) vn[i * 3 + d] = (flip * vn[i * 3 + d]!) / l
  }
  return vn
}

/**
 * A value of the neutral face's vertices (3 floats per vertex: a position, a normal) at each texel of the face
 * template, interpolated over the triangles; beyond the contour (where the fur is painted a little past the face),
 * the value of the nearest texel inside.
 */
function faceMap(values: ArrayLike<number>): Float32Array {
  const S = FUR_SIZE
  const out = new Float32Array(S * S * 3)
  const set = new Uint8Array(S * S)
  rasterizeFace((i, ids, w) => {
    set[i] = 1
    for (let d = 0; d < 3; d++) out[i * 3 + d] = w[0] * values[ids[0] * 3 + d]! + w[1] * values[ids[1] * 3 + d]! + w[2] * values[ids[2] * 3 + d]!
  })
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < S * S; i++) {
      if (set[i]) continue
      const x = i % S
      for (const j of [i - 1, i + 1, i - S, i + S]) {
        if (j < 0 || j >= S * S || Math.abs((j % S) - x) > 1 || set[j] !== 1) continue
        for (let d = 0; d < 3; d++) out[i * 3 + d] = out[j * 3 + d]!
        set[i] = 2 // filled in this pass: not a source before the next one
        break
      }
    }
    for (let i = 0; i < S * S; i++) if (set[i] === 2) set[i] = 1
  }
  return out
}

/** Smooth value noise in 3D, in [0, 1], `cell` face units per lattice cell: the same on the face and the head. */
function valueNoise3(seed: number, cell: number): (p: ArrayLike<number>) => number {
  const hash = (x: number, y: number, z: number) => {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(seed, 0x165667b1)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296
  }
  const fade = (t: number) => t * t * (3 - 2 * t)
  return (p) => {
    const fx = p[0]! / cell, fy = p[1]! / cell, fz = p[2]! / cell
    const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz)
    const tx = fade(fx - x0), ty = fade(fy - y0), tz = fade(fz - z0)
    let v = 0
    for (let k = 0; k < 8; k++) {
      const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1
      v += hash(x0 + dx, y0 + dy, z0 + dz) * (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz)
    }
    return v
  }
}

/**
 * The texture of the coat, in 3D on the head (so it is continuous where the face part meets the head part, whatever
 * the texel size of each template): fine and coarse felt grain, and large tone patches. Cells in face units.
 */
const COAT_GRAIN = valueNoise3(11, 0.0053)
const COAT_GRAIN_COARSE = valueNoise3(12, 0.0144)
const COAT_TONE = valueNoise3(13, 0.22)
const coatGrain = (p: ArrayLike<number>) => 1 + (COAT_GRAIN(p) - 0.5) * 0.16 + (COAT_GRAIN_COARSE(p) - 0.5) * 0.1
/** The light baked into the fur, from above and in front (head frame), and its shading of a normal. */
const LIGHT: V3 = normalize([0, 0.5, 0.87])
const shade = (n: V3) => 0.6 + 0.5 * Math.max(0, dot(n, LIGHT))

/**
 * The fur, RGBA, painted on the UV template (the face from the front, the person's right on the left; positions below
 * in template pixels): felt grain, a cream muzzle panel with an embroidered nose and a blaze up to the forehead, brow
 * spots, a darker patch round one eye and tone patches, short hairs along the flow from the nose and longer tufts on
 * the edges, a dashed seam that wobbles round the muzzle; lit from above and in front with the neutral face's normals,
 * a domed muzzle. Transparent outside the face, with a soft edge.
 */
function dogFur(): Uint8Array {
  const S = FUR_SIZE
  const rand = rng(2630)
  // Painted on the face and a little beyond; opaque except along the jaw, where it fades out (the head part is
  // transparent there, in front of the neck); the tone patches fade out near the contour, to meet the head part.
  const mask = faceRegion(4 * FK)
  const edge = faceMask(18)
  const normals = faceMap(vertexNormals())
  const positions = faceMap(CANONICAL_MESH)
  const felt2 = valueNoise(12, 6 * FK)
  const tone = valueNoise(13, 90 * FK)
  /** Elliptical radius around a point of the template: below 1 inside. */
  const ell = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) =>
    Math.hypot((x - cx * FK) / (rx * FK), (y - cy * FK) / (ry * FK))
  const img = new Float32Array(S * S * 3)

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x
      if (!mask[i]) continue
      let c: V3 = COAT.fur
      const paint = (to: V3, t: number) => (c = lerp3(c, to, Math.min(1, Math.max(0, t))))
      const ty = y / FK
      paint(COAT.patch, 1 - smooth(0.92, 1, ell(x, y, 700, 380, 120, 95) + (tone(x + 300, y) - 0.5) * 0.35))
      const p = positions.subarray(i * 3, i * 3 + 3)
      paint(COAT.spot, (COAT_TONE(p) - 0.5) * 0.35 + 0.05)
      paint(COAT.spot, 1 - smooth(0.9, 1, ell(x, y, 340, 265, 62, 30)))
      paint(COAT.spot, 1 - smooth(0.9, 1, ell(x, y, 684, 265, 62, 30)))
      if (ty > 170 && ty < 560) {
        const half = 10 + (ty - 170) * 0.1
        paint(COAT.cream, 0.75 * smooth(170, 300, ty) * (1 - smooth(half - 16, half + 4, Math.abs(x / FK - 512))))
      }
      const muzzle = ell(x, y, 512, 668, 178, 158)
      paint(COAT.cream, 1 - smooth(0.97, 1, muzzle))
      paint(COAT.nose, 1 - smooth(0.95, 1, ell(x, y, 512, 572, 74, 46) + Math.max(0, (ty - 572) / 46) * 0.25))
      if (Math.abs(x / FK - 512) < 4 && ty > 612 && ty < 662) paint(COAT.nose, 0.9)
      const grain = coatGrain(p)
      let lit = shade([normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!])
      lit *= muzzle < 1 ? 1 + 0.1 * (1 - muzzle * muzzle) : 1 - 0.18 * (1 - smooth(1, 1.12, muzzle))
      lit *= 1 - 0.1 * (1 - smooth(0.6, 1, Math.min(ell(x, y, 358, 345, 120, 45), ell(x, y, 666, 345, 120, 45))))
      for (let d = 0; d < 3; d++) img[i * 3 + d] = c[d]! * grain * lit
    }
  }

  // Hairs: strokes along the flow (outward from the nose), a shade lighter or darker than what is under them.
  const flow = (x: number, y: number) => Math.atan2(y / FK - 600, x / FK - 512) + (felt2(x * 0.7, y * 0.7) - 0.5) * 0.8
  const hairs = Math.round(140_000 * FK * FK)
  for (let h = 0; h < hairs; h++) {
    const x = rand() * S
    const y = rand() * S
    if (!(mask[(y | 0) * S + (x | 0)]! > 0.5)) continue
    const tuft = (y / FK < 200 || ell(x, y, 512, 560, 470, 330) > 0.95) && rand() < 0.35
    const length = (tuft ? 22 + rand() * 22 : 4 + rand() * 6) * FK
    const angle = flow(x, y) + (tuft ? (rand() - 0.5) * 1.2 : 0)
    const tint = 1 + (rand() - 0.5) * (tuft ? 0.6 : 0.45)
    const steps = Math.ceil(length)
    for (let s = 0; s < steps; s++) {
      const curl = tuft ? Math.sin((s / steps) * Math.PI) * 0.6 : 0
      const px = Math.round(x + Math.cos(angle + curl) * s)
      const py = Math.round(y + Math.sin(angle + curl) * s)
      if (px < 0 || py < 0 || px >= S || py >= S) break
      const i = py * S + px
      if (!mask[i]) break
      const o = (tuft ? 0.8 : 0.6) * (1 - s / steps)
      for (let d = 0; d < 3; d++) img[i * 3 + d] = img[i * 3 + d]! * (1 + (tint - 1) * o)
    }
  }

  // Seam: dashes round the muzzle panel.
  const stitch = (points: Array<[number, number]>) => {
    let along = 0
    for (let p = 1; p < points.length; p++) {
      const [x0, y0] = points[p - 1]!
      const [x1, y1] = points[p]!
      const length = Math.hypot(x1 - x0, y1 - y0)
      for (let s = 0; s < length; s += 0.5) {
        along += 0.5
        if (along % (14 * FK) > 8 * FK) continue
        const x = x0 + ((x1 - x0) * s) / length
        const y = y0 + ((y1 - y0) * s) / length
        for (let oy = -3; oy <= 3; oy++) {
          for (let ox = -3; ox <= 3; ox++) {
            const px = Math.round(x + ox)
            const py = Math.round(y + oy)
            if (px < 0 || py < 0 || px >= S || py >= S || !mask[py * S + px]) continue
            const i = py * S + px
            const o = Math.max(0, 1 - Math.hypot(ox, oy) / (2.2 * FK)) * 0.9
            for (let d = 0; d < 3; d++) img[i * 3 + d] = img[i * 3 + d]! * (1 - o) + COAT.seam[d]! * 0.8 * o
          }
        }
      }
    }
  }
  const wobble = (t: number) => Math.sin(t * 5 + 1) * 5 + Math.sin(t * 13) * 1.5
  const round: Array<[number, number]> = []
  for (let t = 0; t <= Math.PI * 2 + 0.01; t += 0.01) {
    round.push([(512 + Math.cos(t) * (178 * 0.965 + wobble(t))) * FK, (668 + Math.sin(t) * (158 * 0.965 + wobble(t))) * FK])
  }
  stitch(round)

  const rgba = new Uint8Array(S * S * 4)
  for (let i = 0; i < S * S; i++) {
    for (let d = 0; d < 3; d++) rgba[i * 4 + d] = Math.max(0, Math.min(255, Math.round(img[i * 3 + d]!)))
    const jaw = smooth(JAW_V - 0.04, JAW_V + 0.02, Math.floor(i / S) / S)
    rgba[i * 4 + 3] = mask[i] ? Math.round((1 - jaw + jaw * edge[i]!) * 255) : 0
  }
  return png(bleed(rgba, S), S, S)
}

/** The contour vertices (indices in `FACE_OVAL`) of the jaw: the head part is transparent from them (in front of the
 * neck), as the head template shows (`HEAD_TEMPLATE_JAW` in `packages/core/scripts/build-uv-template.ts`). */
const JAW_FROM = 11
const JAW_TO = 25
/** Where the jaw starts on the face template (v): the face fur fades out below it. */
const JAW_V = Math.min(FACE_MESH_UVS[FACE_OVAL[JAW_FROM]! * 2 + 1]!, FACE_MESH_UVS[FACE_OVAL[JAW_TO]! * 2 + 1]!)

/** Size of the head fur texture: the head template gives the head fewer texels than the face template gives the face
 * (the face is 0.4 of its size there), so it is larger. */
const FUR_HEAD_SIZE = 2048

/**
 * The fur of the head beyond the face (`faceTexture.head`, #264), RGBA, on the head UV template: the head opened flat
 * around the face (the face is the hole in the middle, a spoke runs from each contour position to the outer circle,
 * the back of the head). Each texel is placed on the average head (`writeSkirt` from the contour of the neutral face,
 * as the engine places the head mesh), so the coat's grain and tone patches (in 3D) and its light continue those of
 * the face part across the contour: the normal starts as the face's on the contour and turns into the head's. The
 * hairs run away from the face along the spokes, as long on the head as on the face; transparent under the jaw.
 */
function dogFurHead(): Uint8Array {
  const S = FUR_HEAD_SIZE
  const C = FACE_OVAL.length
  const STEPS = 64
  const SUB = 8 // points per contour edge, for the table below
  const N = C * SUB
  // The head of the neutral face: ring 0 the contour (its edges divided), then STEPS rings to the back pole.
  const table = new Float32Array(N * (STEPS + 1) * 3)
  for (let c = 0; c < N; c++) {
    const a = FACE_OVAL[Math.floor(c / SUB)]! * 3
    const b = FACE_OVAL[(Math.floor(c / SUB) + 1) % C]! * 3
    const s = (c % SUB) / SUB
    for (let d = 0; d < 3; d++) table[c * 3 + d] = CANONICAL_MESH[a + d]! + (CANONICAL_MESH[b + d]! - CANONICAL_MESH[a + d]!) * s
  }
  writeSkirt(table, null, 0, N, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], STEPS, STEPS, true, table, N)
  const at = (c: number, j: number): V3 => {
    const o = (j * N + (c % N)) * 3
    return [table[o]!, table[o + 1]!, table[o + 2]!]
  }
  /** The point of the head at contour position f (0 to C) and meridian fraction t. */
  const point = (f: number, t: number): V3 => {
    const cf = f * SUB
    const c = Math.floor(cf)
    const jf = Math.min(STEPS - 1e-6, Math.max(0, t * STEPS))
    const j = Math.floor(jf)
    const row = (k: number) => lerp3(at(c, k), at(c + 1, k), cf - c)
    return lerp3(row(j), row(j + 1), jf - j)
  }
  /** Length of the meridian at contour position f, face units. */
  const lengths = Array.from({ length: N }, (_, c) => {
    let l = 0
    for (let j = 1; j <= STEPS; j++) l += Math.hypot(...sub(at(c, j), at(c, j - 1)))
    return l
  })
  const meridian = (f: number) => {
    const cf = f * SUB
    const c = Math.floor(cf)
    return lengths[c % N]! + (lengths[(c + 1) % N]! - lengths[c % N]!) * (cf - c)
  }
  // Texels per face unit of the face template (across the face), the scale of the face part's hairs.
  const across = (i: number) => FACE_MESH_UVS[FACE_OVAL[i]! * 2]!
  const faceDensity = (FUR_SIZE * Math.abs(across(8) - across(28))) / Math.abs(CANONICAL_MESH[FACE_OVAL[8]! * 3]! - CANONICAL_MESH[FACE_OVAL[28]! * 3]!)
  const normals = vertexNormals()
  const contourNormal = (f: number): V3 => {
    const k = Math.floor(f)
    const a = FACE_OVAL[k % C]! * 3
    const b = FACE_OVAL[(k + 1) % C]! * 3
    const s = f - k
    return normalize([0, 1, 2].map((d) => normals[a + d]! + (normals[b + d]! - normals[a + d]!) * s) as V3)
  }
  // The spokes of the template: the angle of each contour vertex around the centre, and its inner radius.
  const spokes = Array.from({ length: C }, (_, i) => {
    const dx = headUv(i, 0, 0) - 0.5
    const dy = headUv(i, 0, 1) - 0.5
    return { angle: Math.atan2(dy, dx), inner: Math.hypot(dx, dy) }
  })
  /** Contour position (0 to C), meridian fraction t and inner radius at a point of the template. */
  const locate = (u: number, v: number): [number, number, number] => {
    const angle = Math.atan2(v - 0.5, u - 0.5)
    const rho = Math.hypot(u - 0.5, v - 0.5)
    for (let i = 0; i < C; i++) {
      const a = spokes[i]!
      const b = spokes[(i + 1) % C]!
      const span = Math.atan2(Math.sin(b.angle - a.angle), Math.cos(b.angle - a.angle))
      const to = Math.atan2(Math.sin(angle - a.angle), Math.cos(angle - a.angle))
      const s = to / span
      if (s >= 0 && s <= 1) {
        // The contour runs straight between two spokes in the template (`headUv`): its distance along this ray.
        const ax = headUv(i, 0, 0) - 0.5, ay = headUv(i, 0, 1) - 0.5
        const bx = headUv(i + 1, 0, 0) - 0.5, by = headUv(i + 1, 0, 1) - 0.5
        const cx = Math.cos(angle), cy = Math.sin(angle)
        const den = cx * (by - ay) - cy * (bx - ax)
        const inner = den ? (ax * (by - ay) - ay * (bx - ax)) / den : a.inner
        return [i + s, (rho - inner) / (0.5 - inner), inner]
      }
    }
    return [0, 0, spokes[0]!.inner]
  }
  const center: V3 = [0, 0.1, -0.1]
  const radii: V3 = [1.15, 1.75, 1.4]
  const img = new Float32Array(S * S * 3)
  const alpha = new Float32Array(S * S)
  const density = new Float32Array(S * S) // texels per face unit along the spokes
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x
      const u = (x + 0.5) / S
      const v = (y + 0.5) / S
      if (Math.hypot(u - 0.5, v - 0.5) > 0.5 + 2 / S) continue
      const [f, t0, inner] = locate(u, v)
      const t = Math.max(0, Math.min(1, t0))
      // Transparent from the jaw down (in front of the neck), with a soft edge.
      alpha[i] = 1 - smooth(JAW_FROM - 0.7, JAW_FROM, f) * (1 - smooth(JAW_TO, JAW_TO + 0.7, f))
      if (!alpha[i]) continue
      density[i] = ((0.5 - inner) * S) / meridian(f)
      const p = point(f, t)
      const ellipsoid = normalize([(p[0] - center[0]) / radii[0] ** 2, (p[1] - center[1]) / radii[1] ** 2, (p[2] - center[2]) / radii[2] ** 2])
      const n = normalize(lerp3(contourNormal(f), ellipsoid, smooth(0, 0.35, t)))
      const c = lerp3(COAT.fur, COAT.spot, Math.min(1, Math.max(0, (COAT_TONE(p) - 0.5) * 0.35 + 0.05)))
      const lit = coatGrain(p) * shade(n)
      for (let d = 0; d < 3; d++) img[i * 3 + d] = c[d]! * lit
    }
  }
  // Hairs along the spokes, away from the face, the size they have on the face; a few tufts.
  const rand = rng(2631)
  const felt2 = valueNoise(32, 12)
  const hairs = Math.round(140_000 * (S / 1024) ** 2)
  for (let h = 0; h < hairs; h++) {
    const x = rand() * S
    const y = rand() * S
    const i0 = (y | 0) * S + (x | 0)
    if (!(alpha[i0]! > 0.5)) continue
    const scale = density[i0]! / faceDensity
    const tuft = rand() < 0.15
    const length = (tuft ? 22 + rand() * 22 : 4 + rand() * 6) * scale
    const angle = Math.atan2(y / S - 0.5, x / S - 0.5) + (felt2(x, y) - 0.5) * 0.8 + (tuft ? (rand() - 0.5) * 1.2 : 0)
    const tint = 1 + (rand() - 0.5) * (tuft ? 0.6 : 0.45)
    const steps = Math.max(1, Math.ceil(length))
    for (let s = 0; s < steps; s++) {
      const curl = tuft ? Math.sin((s / steps) * Math.PI) * 0.6 : 0
      const px = Math.round(x + Math.cos(angle + curl) * s)
      const py = Math.round(y + Math.sin(angle + curl) * s)
      if (px < 0 || py < 0 || px >= S || py >= S) break
      const i = py * S + px
      if (!alpha[i]) break
      const o = (tuft ? 0.8 : 0.6) * (1 - s / steps)
      for (let d = 0; d < 3; d++) img[i * 3 + d] = img[i * 3 + d]! * (1 + (tint - 1) * o)
    }
  }
  const rgba = new Uint8Array(S * S * 4)
  for (let i = 0; i < S * S; i++) {
    for (let d = 0; d < 3; d++) rgba[i * 4 + d] = Math.max(0, Math.min(255, Math.round(img[i * 3 + d]!)))
    rgba[i * 4 + 3] = Math.round(alpha[i]! * 255)
  }
  return png(bleed(rgba, S), S, S)
}

/**
 * Gives the transparent texels of an RGBA image the colour of the nearest painted ones (in place), so that filtering
 * and mipmaps, which mix in the texels around, do not darken the edges of what is painted with their black.
 */
function bleed(rgba: Uint8Array, size: number): Uint8Array {
  const done = new Uint8Array(size * size)
  for (let i = 0; i < size * size; i++) done[i] = rgba[i * 4 + 3]! > 0 ? 1 : 0
  let next: number[] = []
  for (let i = 0; i < size * size; i++) if (!done[i]) next.push(i)
  while (next.length) {
    const filled: Array<[number, number, number, number]> = []
    const rest: number[] = []
    for (const i of next) {
      const x = i % size
      let r = 0, g = 0, b = 0, n = 0
      for (const j of [i - 1, i + 1, i - size, i + size]) {
        if (j < 0 || j >= size * size || Math.abs((j % size) - x) > 1 || !done[j]) continue
        r += rgba[j * 4]!
        g += rgba[j * 4 + 1]!
        b += rgba[j * 4 + 2]!
        n++
      }
      if (n) filled.push([i, r / n, g / n, b / n])
      else rest.push(i)
    }
    if (!filled.length) break
    for (const [i, r, g, b] of filled) {
      rgba[i * 4] = Math.round(r)
      rgba[i * 4 + 1] = Math.round(g)
      rgba[i * 4 + 2] = Math.round(b)
      done[i] = 1
    }
    next = rest
  }
  return rgba
}

/** A PNG file (8-bit RGBA, no filter, zlib level 9). */
function png(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const row = width * 4 + 1
  const raw = new Uint8Array(row * height)
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * row + 1)
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8) // 8 bits, RGBA, deflate, no filter, no interlace
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let p = 0
  for (const part of parts) (out.set(part, p), (p += part.length))
  return out
}

const outputs: Array<[string, Gltf]> = [
  ['glasses/assets/glasses.glb', glasses()],
  ['wink-crown/assets/crown.glb', crown()],
  ['dog/assets/ear-right.glb', dogEar(1)],
  ['dog/assets/ear-left.glb', dogEar(-1)],
  ['dog/assets/tongue.glb', dogTongue()],
]
for (const [path, gltf] of outputs) {
  const file = resolve(here, path)
  mkdirSync(dirname(file), { recursive: true })
  const bytes = gltf.glb()
  writeFileSync(file, bytes)
  console.log(`${path}: ${bytes.length} bytes`)
}
// The fur as WebP: `-exact` keeps the colour under the transparent texels (the bleed against filtering seams), the
// alpha stays lossless.
const work = mkdtempSync(join(tmpdir(), 'ouaf-fur-'))
try {
  for (const [path, make] of [['dog/assets/fur.webp', dogFur], ['dog/assets/fur-head.webp', dogFurHead]] as const) {
    const png = join(work, 'fur.png')
    writeFileSync(png, make())
    execFileSync('cwebp', ['-quiet', '-q', String(FUR_QUALITY), '-m', '6', '-exact', png, '-o', resolve(here, path)])
    console.log(`${path}: ${statSync(resolve(here, path)).size} bytes`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
writeFileSync(resolve(here, 'dog/assets/bubble.svg'), dogBubble())
console.log('dog/assets/bubble.svg')
// The stress demo carries its own copies: a package is self-contained (spec §3).
mkdirSync(resolve(here, 'stress/assets'), { recursive: true })
for (const name of ['crown', 'glasses']) {
  const from = `${name === 'crown' ? 'wink-crown' : 'glasses'}/assets/${name}.glb`
  copyFileSync(resolve(here, from), resolve(here, `stress/assets/${name}.glb`))
  console.log(`stress/assets/${name}.glb: copy of ${from}`)
}
