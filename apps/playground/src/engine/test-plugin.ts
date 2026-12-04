/**
 * A third-party plugin for the engine page and the browser tests: it exercises both kinds of layer instances
 * (spec §6, §7) before the real v1 layer types land, and shows how a non-official plugin prefixes its vocabulary.
 *
 * - `playground:tint` (pass, `color` stage): multiplies the image by a color, mixed by `amount` (a param or a number).
 * - `playground:dot` (object): a flat colored disc at a face anchor (or the screen centre), `size` in anchor units.
 * - `playground:probe` (object, draws nothing): records each frame it sees into `window.ouafProbe` (time, faces, the
 *   first landmark, one draw of the layer's seeded generator), for the source tests (#32).
 * - `playground:busy` (object, draws nothing): blocks the main thread `ms` per drawn frame, like a heavy filter, for
 *   the device adaptation tests (#90): drawing it slows a main-thread tracker down, hiding it frees it. Plus
 *   `msPerMegapixel` (bindable) per million pixels of the internal resolution: a cost that follows the resolution, as
 *   a fill-bound GPU's does, to test the adaptive rendering resolution (#34) on any machine.
 * - `playground:morph` (morph): moves the face mesh around anchors (`offset`, `scale` in a region of `radius` around
 *   `center`), the vocabulary proposed for the `morph` layer (#50), before the format has it. `scaleOn` chooses what
 *   the scale reads: the neutral face (`canonical`) or the tracked one (`live`), to compare them.
 * - `playground:caricature` (morph): exaggerates how the tracked face differs from the neutral one, by `amount`, on
 *   the whole face or around `anchor`. A throwaway version of the caricature plugin (#50), to look at it early.
 */
import type { FrameContext, LayerContext, LayerDecl, MorphLayer, ObjectLayer, OuafPlugin, PassLayer } from '@ouaf/core'
import { FULLSCREEN_VERTEX } from '@ouaf/core'
import {
  CANONICAL_MESH,
  FACE_MESH_VERTICES,
  MORPH_CENTER,
  MORPH_OFFSET,
  MORPH_RADIUS,
  MORPH_SCALE,
  MORPH_VALUES,
  addRegionMorph,
  compileNumberBinding,
  morphAnchor,
  parseFacesSelector,
  selectFaces,
  type MorphAnchor,
} from '@ouaf/core/internal'
import { Bindable } from '@ouaf/spec'
import { Type } from 'typebox'
import { CircleGeometry, Color, GLSL3, Group, Matrix4, Mesh, MeshBasicMaterial, RawShaderMaterial, Vector4 } from 'three'

const TintSchema = Type.Object(
  {
    type: Type.Literal('playground:tint'),
    id: Type.Optional(Type.String()),
    color: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
    amount: Type.Optional(Bindable(Type.Number({ minimum: 0, maximum: 1 }))),
  },
  { additionalProperties: false },
)

const DotSchema = Type.Object(
  {
    type: Type.Literal('playground:dot'),
    id: Type.Optional(Type.String()),
    anchor: Type.Optional(Type.String()),
    color: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
    size: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  },
  { additionalProperties: false },
)

const TINT_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uInput;
uniform vec4 uTint; // rgb, amount
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 c = texture(uInput, vUv);
  fragColor = vec4(mix(c.rgb, c.rgb * uTint.rgb, uTint.a), 1.0);
}
`

/**
 * `amount` is bindable (spec §8): a number, `{ "param": … }` or `{ "bind": … }`, compiled once and evaluated every
 * frame without allocating. A full-screen pass reads the first face.
 */
function readAmount(decl: LayerDecl, ctx: LayerContext): () => number {
  const binding = compileNumberBinding(decl.amount ?? 1, { fallback: 1, path: 'amount' }, ctx.bindings)
  const out = new Float64Array(1)
  return () => {
    binding.write(0, out, 0)
    return out[0]!
  }
}

function createTint(decl: LayerDecl, ctx: LayerContext): PassLayer {
  const color = new Color(String(decl.color))
  const uTint = { value: new Vector4(color.r, color.g, color.b, 1) }
  const uInput = { value: null as unknown }
  const material = new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: TINT_FRAGMENT,
    uniforms: { uInput, uTint },
    depthTest: false,
    depthWrite: false,
  })
  const amount = readAmount(decl, ctx)
  return {
    kind: 'pass',
    stage: 'color',
    get active() {
      return uTint.value.w > 0
    },
    update() {
      uTint.value.w = amount()
    },
    render(pass) {
      uInput.value = pass.input
      pass.drawFullscreen(material)
    },
    dispose() {
      material.dispose()
    },
  }
}

function createDot(decl: LayerDecl, ctx: LayerContext): ObjectLayer {
  const anchor = typeof decl.anchor === 'string' ? decl.anchor : 'noseTip'
  const size = typeof decl.size === 'number' ? decl.size : 0.3
  const root = new Group()
  const geometry = new CircleGeometry(0.5, 32)
  const material = new MeshBasicMaterial({ color: new Color(String(decl.color)), depthTest: false })
  const dots: Mesh[] = []
  for (let i = 0; i < ctx.maxFaces; i++) {
    const m = new Mesh(geometry, material)
    m.matrixAutoUpdate = false
    m.frustumCulled = false
    root.add(m)
    dots.push(m)
  }
  const local = new Matrix4().makeScale(size, size, size)
  const anchorMatrix = new Matrix4()
  return {
    kind: 'object',
    stage: 'objects',
    object: root,
    update(frame) {
      for (let i = 0; i < dots.length; i++) {
        const dot = dots[i]!
        let ok: boolean
        if (anchor === 'screen') {
          frame.anchors.screen(anchorMatrix)
          ok = i === 0
        } else {
          ok = frame.anchors.face(i, anchor, 'auto', anchorMatrix)
        }
        dot.visible = ok
        if (ok) dot.matrix.multiplyMatrices(anchorMatrix, local)
      }
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}

const ProbeSchema = Type.Object({ type: Type.Literal('playground:probe'), id: Type.Optional(Type.String()) }, { additionalProperties: false })

/** One frame as a probe layer saw it. */
export interface ProbeSample {
  time: number
  dt: number
  faces: number
  /** x, y of landmark 0 of face 0 (NaN without a face). */
  x: number
  y: number
  /** One draw of the layer's seeded generator (`ctx.random`). */
  random: number
}

declare global {
  interface Window {
    /** Frames seen by `playground:probe` layers, oldest first (capped). */
    ouafProbe?: ProbeSample[]
  }
}

const PROBE_CAPACITY = 5000

function createProbe(_decl: LayerDecl, ctx: LayerContext): ObjectLayer {
  return {
    kind: 'object',
    stage: 'objects',
    object: new Group(),
    update(frame) {
      const samples = (window.ouafProbe ??= [])
      if (samples.length >= PROBE_CAPACITY) samples.shift()
      const has = frame.faces.count > 0
      samples.push({
        time: frame.time,
        dt: frame.dt,
        faces: frame.faces.count,
        x: has ? frame.faces.landmarks[0]! : Number.NaN,
        y: has ? frame.faces.landmarks[1]! : Number.NaN,
        random: ctx.random(),
      })
    },
    dispose() {},
  }
}

const BusySchema = Type.Object(
  {
    type: Type.Literal('playground:busy'),
    id: Type.Optional(Type.String()),
    ms: Type.Number({ minimum: 0, maximum: 500 }),
    msPerMegapixel: Type.Optional(Bindable(Type.Number({ minimum: 0, maximum: 500 }))),
  },
  { additionalProperties: false },
)

function createBusy(decl: LayerDecl, ctx: LayerContext): ObjectLayer {
  const ms = Number(decl.ms)
  const perPixel = compileNumberBinding(decl.msPerMegapixel ?? 0, { fallback: 0, path: 'msPerMegapixel' }, ctx.bindings)
  const out = new Float64Array(1)
  return {
    kind: 'object',
    stage: 'objects',
    object: new Group(),
    update(frame) {
      perPixel.write(0, out, 0)
      const end = performance.now() + ms + (out[0]! * frame.width * frame.height) / 1e6
      while (performance.now() < end) {
        // Busy: the main thread's time, as a heavy filter would take it.
      }
    },
    dispose() {},
  }
}

const Vec3 = Type.Tuple([Type.Number(), Type.Number(), Type.Number()])
const MorphAnchors = Type.Union([Type.String(), Type.Array(Type.String(), { minItems: 1, maxItems: 8 })])
const MorphFaces = Type.Union([Type.Literal('all'), Type.Literal('first'), Type.Literal('largest'), Type.Integer({ minimum: 1 })])

const MorphSchema = Type.Object(
  {
    type: Type.Literal('playground:morph'),
    id: Type.Optional(Type.String()),
    anchor: Type.Optional(MorphAnchors),
    center: Type.Optional(Vec3),
    radius: Type.Optional(Type.Union([Type.Number({ exclusiveMinimum: 0, maximum: 3 }), Vec3])),
    offset: Type.Optional(Vec3),
    scale: Type.Optional(Type.Union([Type.Number({ minimum: 0.5, maximum: 2 }), Vec3])),
    scaleOn: Type.Optional(Type.Union([Type.Literal('canonical'), Type.Literal('live')])),
    faces: Type.Optional(MorphFaces),
    opacity: Type.Optional(Bindable(Type.Number({ minimum: 0, maximum: 1 }))),
  },
  { additionalProperties: false },
)

const CaricatureSchema = Type.Object(
  {
    type: Type.Literal('playground:caricature'),
    id: Type.Optional(Type.String()),
    amount: Type.Optional(Bindable(Type.Number({ minimum: -1, maximum: 2 }))),
    anchor: Type.Optional(MorphAnchors),
    radius: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 3 })),
    faces: Type.Optional(MorphFaces),
  },
  { additionalProperties: false },
)

const FACE_ANCHORS = [
  'head', 'forehead', 'eyes', 'leftEye', 'rightEye', 'noseBridge', 'noseTip', 'mouth', 'upperLip', 'lowerLip', 'chin',
  'leftCheek', 'rightCheek', 'leftTemple', 'rightTemple',
] as const

/** The morph anchors of a declaration's `anchor` (a name or a list); unknown names are an error. */
function morphAnchors(value: unknown, fallback: readonly string[]): MorphAnchor[] {
  const names = typeof value === 'string' ? [value] : Array.isArray(value) ? (value as string[]) : fallback
  return names.map((name) => {
    const known = FACE_ANCHORS.find((a) => a === name)
    if (!known) throw new Error(`"${name}" is not a face anchor`)
    return morphAnchor(known)
  })
}

const vec3 = (value: unknown, fallback: number): [number, number, number] =>
  Array.isArray(value) ? [Number(value[0]), Number(value[1]), Number(value[2])] : typeof value === 'number' ? [value, value, value] : [fallback, fallback, fallback]

/** The faces a morph layer applies to this frame (`faces`, spec §5.4), by slot. */
function faceSelection(decl: LayerDecl, ctx: LayerContext): { update(frame: FrameContext): void; has(slot: number): boolean } {
  const selector = parseFacesSelector(decl.faces)
  const ids = new Int32Array(ctx.maxFaces)
  const sizes = new Float64Array(ctx.maxFaces)
  const slots = new Int32Array(ctx.maxFaces)
  const selected = new Uint8Array(ctx.maxFaces)
  const matrix = new Matrix4()
  return {
    update(frame) {
      selected.fill(0)
      const count = Math.min(frame.faces.count, ctx.maxFaces)
      for (let i = 0; i < count; i++) {
        ids[i] = frame.anchors.id(i)
        sizes[i] = 0
        if (selector === 'largest' && frame.anchors.face(i, 'head', 'rigid', matrix)) {
          const e = matrix.elements
          sizes[i] = Math.sqrt(e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!) / -e[14]!
        }
      }
      const n = selectFaces(selector, count, ids, sizes, slots)
      for (let s = 0; s < n; s++) selected[slots[s]!] = 1
    },
    has: (slot) => selected[slot] === 1,
  }
}

function createMorph(decl: LayerDecl, ctx: LayerContext): MorphLayer {
  const anchors = morphAnchors(decl.anchor, ['head'])
  const values = new Float64Array(MORPH_VALUES)
  values.set(vec3(decl.center, 0), MORPH_CENTER)
  values.set(vec3(decl.radius, 1), MORPH_RADIUS)
  values.set(vec3(decl.offset, 0), MORPH_OFFSET)
  values.set(vec3(decl.scale, 1), MORPH_SCALE)
  const live = decl.scaleOn === 'live'
  const opacity = compileNumberBinding(decl.opacity ?? 1, { fallback: 1, path: 'opacity' }, ctx.bindings)
  const faces = faceSelection(decl, ctx)
  return {
    kind: 'morph',
    stage: 'warp',
    update(frame) {
      faces.update(frame)
    },
    displace(face, out, weight) {
      if (!faces.has(face.slot)) return false
      opacity.write(face.slot, weight, 0)
      const local = live ? face.local : undefined
      for (let a = 0; a < anchors.length; a++) addRegionMorph(out, anchors[a]!, face.mirrored, values, local)
      return true
    },
    dispose() {},
  }
}

function createCaricature(decl: LayerDecl, ctx: LayerContext): MorphLayer {
  const amount = compileNumberBinding(decl.amount ?? 1, { fallback: 1, path: 'amount' }, ctx.bindings)
  const faces = faceSelection(decl, ctx)
  const num = new Float64Array(1)
  // Weight of each vertex: 1 on the whole face, or the falloff of a morph region around each anchor.
  const weights = new Float32Array(FACE_MESH_VERTICES).fill(1)
  if (decl.anchor !== undefined) {
    const radius = typeof decl.radius === 'number' ? decl.radius : 1
    weights.fill(0)
    for (const anchor of morphAnchors(decl.anchor, [])) {
      for (let i = 0; i < FACE_MESH_VERTICES; i++) {
        const dx = CANONICAL_MESH[i * 3]! - anchor.origin[0]
        const dy = CANONICAL_MESH[i * 3 + 1]! - anchor.origin[1]
        const dz = CANONICAL_MESH[i * 3 + 2]! - anchor.origin[2]
        const r2 = (dx * dx + dy * dy + dz * dz) / (radius * radius)
        if (r2 < 1) weights[i] = Math.max(weights[i]!, (1 - r2) * (1 - r2))
      }
    }
  }
  return {
    kind: 'morph',
    stage: 'warp',
    update(frame) {
      faces.update(frame)
    },
    displace(face, out) {
      if (!faces.has(face.slot)) return false
      amount.write(face.slot, num, 0)
      const k = num[0]!
      if (k === 0) return false
      const local = face.local
      const flip = face.mirrored ? -1 : 1
      for (let i = 0; i < FACE_MESH_VERTICES; i++) {
        const v = i * 3
        const w = k * weights[i]!
        out[v] = w * (local[v]! - flip * CANONICAL_MESH[v]!)
        out[v + 1] = w * (local[v + 1]! - CANONICAL_MESH[v + 1]!)
        out[v + 2] = w * (local[v + 2]! - CANONICAL_MESH[v + 2]!)
      }
      return true
    },
    dispose() {},
  }
}

export const playgroundPlugin: OuafPlugin = {
  name: 'playground',
  version: '1.0.0',
  vocabulary: {
    layers: [
      { type: 'playground:tint', schema: TintSchema, stage: 'color', since: '1.0', anchored: false },
      { type: 'playground:dot', schema: DotSchema, stage: 'objects', since: '1.0', anchored: true },
      { type: 'playground:probe', schema: ProbeSchema, stage: 'objects', since: '1.0', anchored: false },
      { type: 'playground:busy', schema: BusySchema, stage: 'objects', since: '1.0', anchored: false },
      { type: 'playground:morph', schema: MorphSchema, stage: 'warp', since: '1.0', anchored: false },
      { type: 'playground:caricature', schema: CaricatureSchema, stage: 'warp', since: '1.0', anchored: false },
    ],
  },
  setup(api) {
    api.registerLayerType({ type: 'playground:tint', create: createTint })
    api.registerLayerType({ type: 'playground:dot', create: createDot })
    api.registerLayerType({ type: 'playground:probe', create: createProbe })
    api.registerLayerType({ type: 'playground:busy', create: createBusy })
    api.registerLayerType({ type: 'playground:morph', create: createMorph })
    api.registerLayerType({ type: 'playground:caricature', create: createCaricature })
  },
}
