import { BackSide, FrontSide, LessEqualDepth, Matrix4, Texture, type BufferGeometry, type Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import type { TParams } from '@ouaf/spec'
import { FACE_MESH_TRIANGLES, FACE_MESH_VERTICES, FACE_OVAL, writeFaceMesh } from '../src/anchoring/face-mesh.ts'
import { estimateFacePoses } from '../src/anchoring/face-pose.ts'
import { FACE_MESH_UVS, FACE_TEXTURE_TRIANGLES } from '../src/anchoring/face-uv.ts'
import { HEAD_UVS, HEAD_VERTICES, headTriangles, writeHeadMesh } from '../src/anchoring/head-uv.ts'
import type { BindingDataSource } from '../src/bindings/index.ts'
import type { AnchorProvider } from '../src/engine/anchor-provider.ts'
import { bindingParams } from '../src/engine/filter.ts'
import type { FrameContext, LayerContext, LayerDecl } from '../src/engine/layer-type.ts'
import { createFaceFrame, type FaceFrame } from '../src/face.ts'
import { faceTexturePlugin } from '../src/layers/face-texture/index.ts'
import { createCanvasLayer } from '../src/layers/canvas/layer.ts'
import { createFaceTexture, FACE_TEXTURE_MARGIN, faceTextureLayerType, type FaceTextureLayer } from '../src/layers/face-texture/layer.ts'
import { createStickerAsset, type StickerAsset } from '../src/layers/sticker/assets.ts'
import type { StickerMaterial } from '../src/layers/sticker/material.ts'
import { ParamStore } from '../src/params/index.ts'
import { bytesPerCall } from './allocation.ts'
import { recordingGpu } from './prepare-helpers.ts'
import { writeSyntheticFace, type SyntheticPose } from './synthetic-face.ts'

function asset(kind: StickerAsset['kind'], width: number, height: number, extra: Partial<StickerAsset> = {}): StickerAsset {
  return createStickerAsset({
    kind,
    texture: new Texture(),
    textureWidth: width,
    textureHeight: height,
    width,
    height,
    frames: undefined,
    packed: false,
    video: undefined,
    owner: undefined,
    ...extra,
  })
}

const POSES: SyntheticPose[] = [{ t: [-8, 0, -60] }, { yaw: 30, t: [10, 2, -45] }, { pitch: 10, t: [0, -6, -80] }]

/** `count` synthetic faces (at most 3), with their poses fitted. */
function facesOf(count: number): FaceFrame {
  const faces = createFaceFrame(3)
  faces.count = count
  for (let i = 0; i < count; i++) writeSyntheticFace(faces, i, POSES[i]!)
  estimateFacePoses(faces)
  return faces
}

/** Anchors of `ids.length` faces; face slot i has the stable id `ids[i]` and gets smaller with i. */
function fakeAnchors(ids: number[]): AnchorProvider {
  return {
    face(face, _anchor, _follow, out) {
      if (face < 0 || face >= ids.length) return false
      out.makeScale(6 - face, 6 - face, 6 - face).setPosition(10 * face, 0, -50)
      return true
    },
    screen(out) {
      out.identity()
    },
    id: (face) => ids[face] ?? 0,
  }
}

/** `face.index` data: the slot index (NaN without a face). */
const data: BindingDataSource = {
  resolve: (path) =>
    path === 'face.index'
      ? { type: 'number', perFace: true, read: (face: number, out: Float64Array, i: number) => void (out[i] = face < 0 ? Number.NaN : face) }
      : undefined,
}

function context(assets: Record<string, unknown>, maxFaces = 3): LayerContext {
  return {
    filterId: 'test',
    renderer: {} as LayerContext['renderer'],
    view: {} as LayerContext['view'],
    assets: { get: <T>(ref: string) => assets[ref] as T, has: (ref) => ref in assets },
    params: {} as LayerContext['params'],
    bindings: { data, params: { type: () => undefined, get: () => undefined } },
    maxFaces,
    random: () => 0.7,
    warn: () => {},
  }
}

type Frame = { -readonly [K in keyof FrameContext]: FrameContext[K] }

function frameOf(faces: FaceFrame, ids: number[], time = 0, mirrored = false): Frame {
  const anchors = fakeAnchors(ids)
  return { time, now: time * 1000, dt: 33, faces, anchors, trackedAnchors: anchors, drawnFaces: faces, drawnMesh: () => undefined, width: 720, height: 1280, mirrored }
}

type FaceMesh = Mesh<BufferGeometry, StickerMaterial>
/** The textured meshes of the layer (one per instance), and the depth-only meshes. */
const textured = (layer: FaceTextureLayer) => layer.scene.children.filter((_, i) => i % 2 === 0) as FaceMesh[]
const depthOnly = (layer: FaceTextureLayer) => layer.scene.children.filter((_, i) => i % 2 === 1) as Mesh[]
const shown = (layer: FaceTextureLayer) => textured(layer).filter((m) => m.visible).map((m) => m.material.asset)

describe('faceTexture layer', () => {
  it('is a pass of the face stage, provided by its own plugin, with the asset references of a sticker', () => {
    expect(faceTextureLayerType.assets!({ type: 'faceTexture', src: 'makeup' })).toEqual(['makeup'])
    expect([...faceTextureLayerType.assets!({ type: 'faceTexture', src: { pick: ['a', 'b'] } })]).toEqual(['a', 'b'])
    const registered: string[] = []
    faceTexturePlugin.setup!({ registerLayerType: (t: { type: string }) => registered.push(t.type) } as never)
    expect(registered).toEqual(['faceTexture'])
    const layer = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint: asset('image', 512, 512) }))
    expect([layer.kind, layer.stage]).toEqual(['pass', 'face'])
    layer.dispose()
  })

  it('draws the template on the face mesh: open eyes and mouth, texture coordinates as the material reads them', () => {
    const layer = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint: asset('image', 512, 512) }))
    const geometry = textured(layer)[0]!.geometry
    expect(geometry.index!.array).toBe(FACE_TEXTURE_TRIANGLES)
    const uv = geometry.getAttribute('uv').array
    // StickerMaterial flips v (sticker quads have v up): the attribute holds 1 − v, so the template's v is sampled.
    for (const i of [10, 33, 152, 263]) expect([uv[2 * i], 1 - uv[2 * i + 1]!]).toEqual([FACE_MESH_UVS[2 * i], expect.closeTo(FACE_MESH_UVS[2 * i + 1]!, 6)])
    // The depth-only copy shares the geometry, and the textured mesh draws where it is (LessEqual, behind it).
    expect(depthOnly(layer)[0]!.geometry).toBe(geometry)
    expect(textured(layer)[0]!.material.depthFunc).toBe(LessEqualDepth)
    layer.dispose()
  })

  it('places one mesh per selected face on its landmarks, mirrored like the anchors, culling what turns away', () => {
    const paint = asset('image', 512, 512)
    const layer = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint }))
    const faces = facesOf(2)
    layer.update(frameOf(faces, [1, 2]))
    expect(layer.active).toBe(true)
    expect(shown(layer)).toEqual([paint, paint])
    expect(depthOnly(layer).map((m) => m.visible)).toEqual([true, true, false])
    const expected = new Float32Array(FACE_MESH_VERTICES * 3)
    writeFaceMesh(faces, 1, expected)
    const positions = () => textured(layer)[1]!.geometry.getAttribute('position').array as Float32Array
    expect(positions()).toEqual(expected)
    expect(textured(layer)[1]!.material.side).toBe(FrontSide)

    layer.update(frameOf(faces, [1, 2], 0.033, true))
    expect(positions().filter((_, i) => i % 3 === 0)).toEqual(expected.filter((_, i) => i % 3 === 0).map((x) => -x))
    expect(positions().filter((_, i) => i % 3 !== 0)).toEqual(expected.filter((_, i) => i % 3 !== 0))
    // Mirroring flips the winding: the back side faces the camera.
    expect(textured(layer).map((m) => m.material.side)).toEqual([BackSide, BackSide, FrontSide])
    expect(depthOnly(layer)[0]!.material).toMatchObject({ side: BackSide, colorWrite: false, depthWrite: true })

    layer.update(frameOf(facesOf(0), []))
    expect(layer.active).toBe(false)
    expect(shown(layer)).toEqual([])
    layer.dispose()
  })

  it('leaves out a face without usable landmarks', () => {
    const layer = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint: asset('image', 64, 64) }))
    const faces = facesOf(2)
    faces.matrices.fill(Number.NaN, 0, 16) // no pose for face 0
    layer.update(frameOf(faces, [1, 2]))
    expect(textured(layer).map((m) => m.visible)).toEqual([false, true, false])
    expect(layer.active).toBe(true)
    layer.dispose()
  })

  it('selects faces with `faces`, and evaluates visible and opacity per face', () => {
    const paint = asset('image', 64, 64)
    const first = createFaceTexture({ type: 'faceTexture', src: 'paint', faces: 'first' } as LayerDecl, context({ paint }))
    expect(textured(first)).toHaveLength(1)
    first.update(frameOf(facesOf(3), [5, 3, 4]))
    // The face visible the longest (smallest id): slot 1.
    const expected = new Float32Array(FACE_MESH_VERTICES * 3)
    writeFaceMesh(facesOf(3), 1, expected)
    expect(textured(first)[0]!.geometry.getAttribute('position').array).toEqual(expected)
    first.dispose()

    const decl = { type: 'faceTexture', src: 'paint', opacity: { bind: 'face.index', range: [0, 2], to: [1, 0] } } as LayerDecl
    const fading = createFaceTexture(decl, context({ paint }))
    fading.update(frameOf(facesOf(3), [1, 2, 3]))
    expect(textured(fading).map((m) => m.visible)).toEqual([true, true, false]) // opacity 0 on slot 2
    expect(textured(fading).map((m) => m.material.params.x)).toEqual([1, 0.5, 1])
    fading.dispose()

    const hidden = createFaceTexture({ type: 'faceTexture', src: 'paint', visible: false } as LayerDecl, context({ paint }))
    hidden.update(frameOf(facesOf(1), [1]))
    expect(hidden.active).toBe(false)
    hidden.dispose()
  })

  it('{ pick } gives each face its asset; a spritesheet plays with the frame time', () => {
    const sheet = asset('spritesheet', 400, 200, { width: 100, height: 100, frames: { cols: 4, rows: 2, count: 8, fps: 10 } })
    const still = asset('image', 64, 64)
    const layer = createFaceTexture({ type: 'faceTexture', src: { pick: ['sheet', 'still'] } } as LayerDecl, context({ sheet, still }))
    const faces = facesOf(2)
    layer.update(frameOf(faces, [1, 2], 0))
    expect(shown(layer)).toEqual([sheet, still])
    const rect = () => textured(layer)[0]!.material.uniforms.uRect!.value.toArray()
    expect(rect()).toEqual([0, 0, 0.25, 0.5])
    layer.update(frameOf(faces, [1, 2], 0.25)) // 2.5 frames at 10 fps
    expect(rect()).toEqual([0.5, 0, 0.25, 0.5])
    layer.dispose()
  })

  it('shows the asset a parameter maps its value to, and nothing for an unmapped value', () => {
    const params: TParams = { look: { type: 'select', default: 'a', options: { a: 'A', b: 'B' } } }
    const store = new ParamStore(params)
    const paint = asset('image', 64, 64)
    const ctx: LayerContext = { ...context({ paint }), params: store, bindings: { data, params: bindingParams(store) } }
    const layer = createFaceTexture({ type: 'faceTexture', src: { param: 'look', map: { a: 'paint' } } } as LayerDecl, ctx)
    layer.update(frameOf(facesOf(1), [1]))
    expect(shown(layer)).toEqual([paint])
    store.set('look', 'b')
    store.beginFrame(33)
    layer.update(frameOf(facesOf(1), [1], 0.033))
    expect(shown(layer)).toEqual([])
    expect(layer.active).toBe(false)
    layer.dispose()
  })

  it('refuses an asset that is not an image, spritesheet or video', () => {
    expect(() => createFaceTexture({ type: 'faceTexture', src: 'fx' } as LayerDecl, context({ fx: 'shader' }))).toThrow(
      'Filter "test": asset "fx" is not an image, spritesheet or video, so a face texture cannot show it.',
    )
  })

  it('allocates nothing per frame', () => {
    const sheet = asset('spritesheet', 400, 200, { width: 100, height: 100, frames: { cols: 4, rows: 2, count: 8, fps: 12 } })
    const ctx = context({ sheet, a: asset('image', 64, 64) })
    const layers = [
      createFaceTexture({ type: 'faceTexture', src: 'sheet', opacity: { bind: 'face.index', range: [0, 3], to: [1, 0.5] } } as LayerDecl, ctx),
      createFaceTexture({ type: 'faceTexture', src: { pick: ['a', 'sheet'] }, faces: 'largest' } as LayerDecl, ctx),
    ]
    const all = facesOf(3)
    const frame = frameOf(all, [1, 2, 3])
    const state = new Float64Array(2) // time, frame
    const render = () => {
      state[0]! += 0.033
      frame.time = state[0]!
      frame.now = state[0]! * 1000
      all.count = 1 + (state[1]!++ % 3)
      frame.mirrored = all.count === 2
      for (let l = 0; l < layers.length; l++) layers[l]!.update(frame)
    }
    expect(bytesPerCall(render, { warmup: 5_000 })).toBeLessThan(1)
    for (const l of layers) l.dispose()
  })

  it('src { canvas } paints the image the script draws in that canvas layer, from its first draw', () => {
    const warnings: string[] = []
    const ctx = context({ paint: asset('image', 64, 64) })
    const canvas = createCanvasLayer({ type: 'canvas', id: 'face-paint', width: 64, height: 64, display: false } as LayerDecl, ctx)
    const lookups: string[] = []
    const layerCtx: LayerContext = {
      ...ctx,
      warn: (m) => void warnings.push(m),
      layer: (id) => (lookups.push(id), id === 'face-paint' ? canvas : undefined),
    }
    const layer = createFaceTexture({ type: 'faceTexture', src: { canvas: 'face-paint' } } as unknown as LayerDecl, layerCtx)
    expect(faceTextureLayerType.assets!({ type: 'faceTexture', src: { canvas: 'face-paint' } })).toEqual([])
    const faces = facesOf(1)
    layer.update(frameOf(faces, [7]))
    expect(shown(layer)).toEqual([]) // not drawn yet
    expect(layer.active).toBe(false)
    canvas.setImage(new Uint8ClampedArray(64 * 64 * 4))
    layer.update(frameOf(faces, [7]))
    expect(shown(layer)).toEqual([canvas.image])
    layer.update(frameOf(faces, [7]))
    expect(lookups).toEqual(['face-paint']) // found once
    expect(warnings).toEqual([])
    layer.dispose()
    canvas.dispose()

    // A missing canvas (or one that is not a canvas) paints nothing, with one warning.
    const missing = createFaceTexture({ id: 'p', type: 'faceTexture', src: { canvas: 'nope' } } as unknown as LayerDecl, layerCtx)
    missing.update(frameOf(faces, [7]))
    missing.update(frameOf(faces, [7]))
    expect(shown(missing)).toEqual([])
    expect(warnings).toEqual(['layer "p".src: no canvas layer "nope", nothing is painted.'])
    // Outside a filter there is no layer to find.
    const alone = createFaceTexture({ type: 'faceTexture', src: { canvas: 'face-paint' } } as unknown as LayerDecl, ctx)
    alone.update(frameOf(faces, [7]))
    expect(shown(alone)).toEqual([])
  })

  it('hands its copy and its meshes over to be compiled, and uploads every image it can show (#271)', () => {
    const [a, b, fur] = [asset('image', 512, 512), asset('image', 512, 512), asset('image', 256, 256)]
    const layer = createFaceTexture({ type: 'faceTexture', src: { pick: ['a', 'b'] } } as LayerDecl, context({ a, b }))
    const { gpu, asked } = recordingGpu()
    layer.prepare!(gpu)
    expect(asked.fullscreen).toHaveLength(1)
    expect(asked.scenes.map((s) => s.object === layer.scene)).toEqual([true])
    expect(asked.textures.map((t) => [a.texture, b.texture].indexOf(t))).toEqual([0, 1])
    layer.dispose()

    // The head: a second pass with its own copy, meshes and images, which no mesh shows before a face is placed.
    const headed = createFaceTexture({ type: 'faceTexture', src: 'a', head: 'fur' } as LayerDecl, context({ a, fur }))
    const both = recordingGpu()
    headed.prepare!(both.gpu)
    expect(both.asked.fullscreen).toHaveLength(2)
    expect(both.asked.fullscreen[1]).not.toBe(both.asked.fullscreen[0])
    expect(both.asked.scenes.map((s) => [headed.scene, headed.headScene].indexOf(s.object as never))).toEqual([0, 1])
    expect(both.asked.textures.map((t) => [a.texture, fur.texture].indexOf(t))).toEqual([0, 1])
    headed.dispose()
  })

  describe('head', () => {
    /** The head part's meshes: a textured head then a depth-only face and head per instance. */
    const heads = (layer: FaceTextureLayer) => layer.headScene!.children.filter((_, i) => i % 2 === 0) as FaceMesh[]
    const headDepths = (layer: FaceTextureLayer) => layer.headScene!.children.filter((_, i) => i % 2 === 1) as Mesh[]
    const headsShown = (layer: FaceTextureLayer) => heads(layer).filter((m) => m.visible).map((m) => m.material.asset)

    it('is a second pass, after the morphs, with its own assets; a layer without `head` has none', () => {
      const [paint, fur] = [asset('image', 512, 512), asset('image', 256, 256)]
      expect(faceTextureLayerType.assets!({ type: 'faceTexture', src: 'paint', head: 'fur' })).toEqual(['paint', 'fur'])
      expect(faceTextureLayerType.assets!({ type: 'faceTexture', src: { pick: ['a', 'b'] }, head: { pick: ['c', 'd'] } })).toEqual(['a', 'b', 'c', 'd'])
      expect(faceTextureLayerType.assets!({ type: 'faceTexture', src: 'paint', head: { canvas: 'c' } })).toEqual(['paint'])
      const plain = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint }))
      expect([plain.afterMorphs, plain.headScene]).toEqual([undefined, undefined])
      plain.dispose()

      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fur', blend: 'multiply' } as LayerDecl, context({ paint, fur }))
      const pass = layer.afterMorphs!
      expect([pass.kind, pass.stage, pass.active]).toEqual(['pass', 'warp', false])
      // The head mesh after the face mesh in one buffer: the textured mesh draws the head, the depth-only one both.
      const geometry = heads(layer)[0]!.geometry
      expect([...geometry.index!.array]).toEqual([...headTriangles(FACE_MESH_VERTICES)])
      const depth = headDepths(layer)[0]!.geometry
      expect(depth.getAttribute('position')).toBe(geometry.getAttribute('position'))
      expect(depth.index!.array.length).toBe(FACE_MESH_TRIANGLES.length + headTriangles().length)
      expect([...depth.index!.array.subarray(0, FACE_MESH_TRIANGLES.length)]).toEqual([...FACE_MESH_TRIANGLES]) // closed: no eyes, no mouth
      const uv = geometry.getAttribute('uv').array
      expect(uv.length).toBe((FACE_MESH_VERTICES + HEAD_VERTICES) * 2)
      for (const i of [0, 40, HEAD_VERTICES - 1]) {
        expect([uv[(FACE_MESH_VERTICES + i) * 2], 1 - uv[(FACE_MESH_VERTICES + i) * 2 + 1]!]).toEqual([HEAD_UVS[2 * i], expect.closeTo(HEAD_UVS[2 * i + 1]!, 6)])
      }
      expect(heads(layer)[0]!.material.depthFunc).toBe(LessEqualDepth)
      expect(heads(layer)[0]!.material.blendDst).toBe(textured(layer)[0]!.material.blendDst) // the layer's `blend`
      pass.update({} as FrameContext)
      pass.dispose()
      layer.dispose()
    })

    it('draws the face part a little beyond its contour, under the head, wound like the face', () => {
      const [paint, fur] = [asset('image', 512, 512), asset('image', 256, 256)]
      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fur' } as LayerDecl, context({ paint, fur }))
      const faces = facesOf(1)
      layer.update(frameOf(faces, [5]))
      const geometry = textured(layer)[0]!.geometry
      const positions = geometry.getAttribute('position').array as Float32Array
      const uvs = geometry.getAttribute('uv').array as Float32Array
      const index = [...geometry.index!.array]
      const N = FACE_OVAL.length
      expect(positions.length).toBe((FACE_MESH_VERTICES + N) * 3)
      expect(index.slice(0, FACE_TEXTURE_TRIANGLES.length)).toEqual([...FACE_TEXTURE_TRIANGLES])
      expect(index.length).toBe(FACE_TEXTURE_TRIANGLES.length + N * 6)
      // Each margin vertex: its contour vertex pushed away from the middle of the contour, with its texture coordinates.
      const centre = [0, 1, 2].map((d) => FACE_OVAL.reduce((sum, v) => sum + positions[v * 3 + d]!, 0) / N)
      for (let i = 0; i < N; i++) {
        const v = FACE_OVAL[i]!
        const m = FACE_MESH_VERTICES + i
        for (let d = 0; d < 3; d++) {
          expect(positions[m * 3 + d]).toBeCloseTo(positions[v * 3 + d]! + (positions[v * 3 + d]! - centre[d]!) * FACE_TEXTURE_MARGIN, 4)
        }
        expect([uvs[m * 2], uvs[m * 2 + 1]]).toEqual([uvs[v * 2], uvs[v * 2 + 1]])
      }
      // Every edge of the mesh with the margin is run once each way (inside) or once (its outer border): one
      // orientation, so the band is not culled where the face is drawn.
      const runs = new Map<string, number>()
      for (let k = 0; k < index.length; k += 3) {
        for (let e = 0; e < 3; e++) {
          const key = `${index[k + e]},${index[k + ((e + 1) % 3)]}`
          runs.set(key, (runs.get(key) ?? 0) + 1)
        }
      }
      expect([...runs.values()].every((n) => n === 1)).toBe(true)
      for (let i = 0; i < N; i++) {
        const [a, b] = [FACE_OVAL[i]!, FACE_OVAL[(i + 1) % N]!]
        expect(runs.has(`${a},${b}`) && runs.has(`${b},${a}`)).toBe(true)
      }
      // Without a head, the face part stops on its contour.
      const plain = createFaceTexture({ type: 'faceTexture', src: 'paint' } as LayerDecl, context({ paint }))
      plain.update(frameOf(faces, [5]))
      expect(textured(plain)[0]!.geometry.getAttribute('position').array.length).toBe(FACE_MESH_VERTICES * 3)
      expect([...textured(plain)[0]!.geometry.index!.array]).toEqual([...FACE_TEXTURE_TRIANGLES])
      layer.dispose()
      plain.dispose()
    })

    it('paints each selected face, from its contour to the back of the head, mirrored like it', () => {
      const [paint, fur] = [asset('image', 512, 512), asset('image', 256, 256)]
      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fur' } as LayerDecl, context({ paint, fur }))
      const faces = facesOf(2)
      const frame = frameOf(faces, [5, 9])
      layer.update(frame)
      expect(headsShown(layer)).toEqual([fur, fur])
      expect(heads(layer)[2]!.visible).toBe(false)
      expect(headDepths(layer).map((m) => m.visible)).toEqual([true, true, false])
      expect(layer.afterMorphs!.active).toBe(true)
      const face = new Float32Array(FACE_MESH_VERTICES * 3)
      const expected = new Float32Array(HEAD_VERTICES * 3)
      for (const slot of [0, 1]) {
        const positions = heads(layer)[slot]!.geometry.getAttribute('position').array as Float32Array
        expect(writeFaceMesh(faces, slot, face)).toBe(true)
        expect([...positions.subarray(0, face.length)]).toEqual([...face])
        const head = new Matrix4()
        frame.anchors.face(slot, 'head', 'rigid', head)
        writeHeadMesh(face, head.elements, expected)
        expect([...positions.subarray(face.length)]).toEqual([...expected])
        // Ring 0 is the contour of the face: the two parts share it.
        expect([...positions.subarray(face.length, face.length + 3)]).toEqual([...face.subarray(FACE_OVAL[0]! * 3, FACE_OVAL[0]! * 3 + 3)])
        expect(heads(layer)[slot]!.material.side).toBe(FrontSide)
      }
      expect((headDepths(layer)[0]!.material as { side: number }).side).toBe(FrontSide)

      // Mirrored: the face is flipped like the anchors, and the winding with it.
      layer.update(frameOf(faces, [5, 9], 0, true))
      const mirrored = heads(layer)[0]!.geometry.getAttribute('position').array as Float32Array
      writeFaceMesh(faces, 0, face)
      expect(mirrored[0]).toBe(-face[0]!)
      expect(heads(layer)[0]!.material.side).toBe(BackSide)
      expect((headDepths(layer)[0]!.material as { side: number }).side).toBe(BackSide)

      // No face: nothing to draw, the pass is skipped.
      faces.count = 0
      layer.update(frameOf(faces, []))
      expect(headsShown(layer)).toEqual([])
      expect([layer.active, layer.afterMorphs!.active]).toEqual([false, false])
      layer.dispose()
    })

    it('starts on the face as drawn when a morph moves it', () => {
      const [paint, fur] = [asset('image', 512, 512), asset('image', 256, 256)]
      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fur' } as LayerDecl, context({ paint, fur }))
      const faces = facesOf(1)
      const tracked = new Float32Array(FACE_MESH_VERTICES * 3)
      writeFaceMesh(faces, 0, tracked)
      // The drawn mesh is given as displayed: it is not mirrored again.
      const drawn = tracked.map((v, i) => (i % 3 === 0 ? v * 1.1 : v))
      const frame = { ...frameOf(faces, [5], 0, true), drawnMesh: (face: number) => (face === 0 ? drawn : undefined) }
      layer.update(frame)
      const positions = heads(layer)[0]!.geometry.getAttribute('position').array as Float32Array
      expect([...positions.subarray(0, drawn.length)]).toEqual([...drawn])
      expect([...positions.subarray(drawn.length, drawn.length + 3)]).toEqual([...drawn.subarray(FACE_OVAL[0]! * 3, FACE_OVAL[0]! * 3 + 3)])
      // The face part stays on the tracked face (the morphs carry it).
      const facePositions = textured(layer)[0]!.geometry.getAttribute('position').array as Float32Array
      expect(facePositions[0]).toBe(-tracked[0]!)
      layer.dispose()
    })

    it('shares `visible`, `opacity`, `faces` and the playback with the face part; its image is chosen like `src`', () => {
      const sheet = asset('spritesheet', 400, 200, { width: 100, height: 100, frames: { cols: 4, rows: 2, count: 8, fps: 10 } })
      const [paint, a, b] = [asset('image', 512, 512), asset('image', 64, 64), asset('image', 64, 64)]
      const ctx = context({ paint, sheet, a, b })
      const faces = facesOf(3)
      const layer = createFaceTexture(
        { type: 'faceTexture', src: 'paint', head: 'sheet', faces: 2, opacity: { bind: 'face.index', range: [0, 1], to: [0.5, 0] } } as LayerDecl,
        ctx,
      )
      layer.update(frameOf(faces, [1, 2, 3], 0))
      // Two faces selected; the second has opacity 0: neither of its parts is shown.
      expect(shown(layer)).toEqual([paint])
      expect(headsShown(layer)).toEqual([sheet])
      expect(heads(layer)[0]!.material.params.x).toBe(0.5)
      layer.update(frameOf(faces, [1, 2, 3], 0.25))
      expect(heads(layer)[0]!.material.uniforms.uRect!.value.toArray()).toEqual([0.5, 0, 0.25, 0.5]) // frame 2 of the sheet
      layer.dispose()

      const picked = createFaceTexture({ type: 'faceTexture', src: 'paint', head: { pick: ['a', 'b'] }, visible: false } as LayerDecl, ctx)
      picked.update(frameOf(faces, [1, 2, 3]))
      expect(headsShown(picked)).toEqual([])
      picked.dispose()
      const byFace = createFaceTexture({ type: 'faceTexture', src: 'paint', head: { pick: ['a', 'b'] } } as LayerDecl, ctx)
      byFace.update(frameOf(faces, [1, 2, 3]))
      expect(headsShown(byFace)).toEqual([a, b, a])
      byFace.suspend!()
      byFace.dispose()
    })

    it('leaves out a face without usable landmarks or without a head anchor', () => {
      const [paint, fur] = [asset('image', 512, 512), asset('image', 256, 256)]
      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fur' } as LayerDecl, context({ paint, fur }))
      const faces = facesOf(2)
      faces.matrices.fill(0, 0, 16) // no pose for face 0
      layer.update(frameOf(faces, [5, 9]))
      expect(heads(layer).map((m) => m.visible)).toEqual([false, true, false])
      const good = facesOf(1)
      const frame = frameOf(good, [5])
      frame.anchors = { ...frame.anchors, face: () => false }
      layer.update(frame)
      expect(headsShown(layer)).toEqual([])
      expect(shown(layer)).toEqual([paint]) // the face part does not need the anchor
      layer.dispose()
    })

    it('head { canvas } paints the image the script draws; the face part may be another canvas', () => {
      const warnings: string[] = []
      const ctx = context({ paint: asset('image', 64, 64) })
      const canvas = createCanvasLayer({ type: 'canvas', id: 'fur', width: 64, height: 64, display: false } as LayerDecl, ctx)
      const layerCtx: LayerContext = { ...ctx, warn: (m) => void warnings.push(m), layer: (id) => (id === 'fur' ? canvas : undefined) }
      const layer = createFaceTexture({ type: 'faceTexture', src: 'paint', head: { canvas: 'fur' } } as unknown as LayerDecl, layerCtx)
      const faces = facesOf(1)
      layer.update(frameOf(faces, [7]))
      expect(headsShown(layer)).toEqual([]) // not drawn yet
      canvas.setImage(new Uint8ClampedArray(64 * 64 * 4))
      layer.update(frameOf(faces, [7]))
      expect(headsShown(layer)).toEqual([canvas.image])
      expect(warnings).toEqual([])
      layer.dispose()
      const missing = createFaceTexture({ id: 'p', type: 'faceTexture', src: 'paint', head: { canvas: 'nope' } } as unknown as LayerDecl, layerCtx)
      missing.update(frameOf(faces, [7]))
      missing.update(frameOf(faces, [7]))
      expect(warnings).toEqual(['layer "p".head: no canvas layer "nope", nothing is painted.'])
      missing.dispose()
      canvas.dispose()
      expect(() => createFaceTexture({ type: 'faceTexture', src: 'paint', head: 'fx' } as LayerDecl, context({ paint: asset('image', 8, 8), fx: 'shader' }))).toThrow(
        'asset "fx" is not an image, spritesheet or video',
      )
    })

    it('allocates nothing per frame', () => {
      const sheet = asset('spritesheet', 400, 200, { width: 100, height: 100, frames: { cols: 4, rows: 2, count: 8, fps: 12 } })
      const ctx = context({ sheet, a: asset('image', 64, 64) })
      const layer = createFaceTexture({ type: 'faceTexture', src: 'a', head: { pick: ['a', 'sheet'] }, opacity: { bind: 'face.index', range: [0, 3], to: [1, 0.5] } } as LayerDecl, ctx)
      const all = facesOf(3)
      const frame = frameOf(all, [1, 2, 3])
      const drawn = new Float32Array(FACE_MESH_VERTICES * 3)
      writeFaceMesh(all, 0, drawn)
      frame.drawnMesh = (face) => (face === 0 ? drawn : undefined)
      const state = new Float64Array(2) // time, frame
      const render = () => {
        state[0]! += 0.033
        frame.time = state[0]!
        frame.now = state[0]! * 1000
        all.count = 1 + (state[1]!++ % 3)
        frame.mirrored = all.count === 2
        layer.update(frame)
      }
      // Fewer calls than the default: a frame writes the head meshes of up to three faces.
      expect(bytesPerCall(render, { warmup: 5_000, calls: 1_000 })).toBeLessThan(1)
      expect(layer.afterMorphs!.active).toBe(true)
      layer.dispose()
    }, 60_000)
  })
})
