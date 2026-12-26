/**
 * The head part of a `faceTexture` layer (`head`, spec §6.3, #264): a second image painted on the head beyond the face
 * mesh, on the skirt of the head occluder (`anchoring/head-skirt.ts`, `head-uv.ts`), so the face and the head are one
 * painted surface, joined on the contour of the face.
 *
 * It is a pass of its own, drawn at the start of the `warp` stage right after the morph pass (`PassLayer.afterMorphs`),
 * on the faces **as drawn** (spec §5.5): the face part, painted on the tracked face in the `face` stage, has been
 * carried by the morphs to the drawn contour, where the head part starts. Painted in the `face` stage instead, the
 * head would be stretched by the skirt of the morph pass and would no longer be the head `occlusion: "head"` hides
 * models behind.
 *
 * The pass copies the image so far, then draws for each face shown:
 * 1. depth only, slightly pushed back: the face mesh as drawn (eyes and mouth closed) and the head mesh;
 * 2. the head mesh with its image and a depth test, without the triangles turned away from the camera.
 * So the head is painted around the face, never over it, and its far side never shows through.
 *
 * `place` allocates nothing in the steady state.
 */
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  FrontSide,
  GLSL3,
  LessEqualDepth,
  Matrix4,
  Mesh,
  RawShaderMaterial,
  Scene,
  Sphere,
  Vector3,
  type Camera,
  type Side,
  type Texture,
} from 'three'
import { FACE_MESH_TRIANGLES, FACE_MESH_VERTICES, writeFaceMesh } from '../../anchoring/face-mesh.ts'
import { HEAD_UVS, HEAD_VERTICES, headTriangles, writeHeadMesh } from '../../anchoring/head-uv.ts'
import { FULLSCREEN_VERTEX } from '../../engine/compositor.ts'
import type { FrameContext, ObjectsView, PassContext, PassLayer, PrepareContext } from '../../engine/layer-type.ts'
import { StickerMaterial, type BlendMode } from '../sticker/material.ts'
import { COPY_FRAGMENT, DEPTH_FRAGMENT, DEPTH_PUSH, DEPTH_VERTEX } from './shaders.ts'

/** Vertices of one instance: the face mesh as drawn, then the head mesh. */
const VERTICES = FACE_MESH_VERTICES + HEAD_VERTICES

/** Texture coordinates as `StickerMaterial` reads them (v up); the face vertices are only drawn in depth. */
const UVS: Float32Array = (() => {
  const out = new Float32Array(VERTICES * 2)
  for (let i = 0; i < HEAD_VERTICES; i++) {
    out[(FACE_MESH_VERTICES + i) * 2] = HEAD_UVS[i * 2]!
    out[(FACE_MESH_VERTICES + i) * 2 + 1] = 1 - HEAD_UVS[i * 2 + 1]!
  }
  return out
})()

/** The face mesh (closed) and the head mesh: what hides the painted head. */
const DEPTH_INDEX: Uint16Array = (() => {
  const head = headTriangles(FACE_MESH_VERTICES)
  const out = new Uint16Array(FACE_MESH_TRIANGLES.length + head.length)
  out.set(FACE_MESH_TRIANGLES)
  out.set(head, FACE_MESH_TRIANGLES.length)
  return out
})()

interface Instance {
  readonly positions: BufferAttribute
  readonly geometry: BufferGeometry
  readonly depthGeometry: BufferGeometry
  readonly mesh: Mesh<BufferGeometry, StickerMaterial>
  readonly depth: Mesh<BufferGeometry, RawShaderMaterial>
}

export class HeadPaint {
  /** The meshes: a textured head and a depth-only face and head per instance. */
  readonly scene = new Scene()
  /** The pass the engine draws after the morphs. */
  readonly pass: PassLayer
  readonly #instances: Instance[] = []
  readonly #depthMaterial: RawShaderMaterial
  readonly #copy: RawShaderMaterial
  readonly #matrix = new Matrix4()
  #side: Side = FrontSide
  #active = false

  constructor(count: number, blend: BlendMode, view: ObjectsView) {
    this.#depthMaterial = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: DEPTH_VERTEX,
      fragmentShader: DEPTH_FRAGMENT,
      colorWrite: false,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: DEPTH_PUSH,
      polygonOffsetUnits: DEPTH_PUSH,
      side: FrontSide,
    })
    const uv = new BufferAttribute(UVS, 2)
    const index = new BufferAttribute(headTriangles(FACE_MESH_VERTICES), 1)
    const depthIndex = new BufferAttribute(DEPTH_INDEX, 1)
    for (let i = 0; i < count; i++) {
      const positions = new BufferAttribute(new Float32Array(VERTICES * 3), 3).setUsage(DynamicDrawUsage)
      const make = (indices: BufferAttribute) => {
        const g = new BufferGeometry()
        g.setAttribute('position', positions)
        g.setAttribute('uv', uv)
        g.setIndex(indices)
        g.boundingSphere = new Sphere(new Vector3(), Infinity) // rewritten every frame: never culled
        return g
      }
      const geometry = make(index)
      const depthGeometry = make(depthIndex)
      const material = new StickerMaterial(blend)
      material.depthTest = true
      material.depthFunc = LessEqualDepth
      material.side = FrontSide
      const mesh = new Mesh(geometry, material)
      const depth = new Mesh(depthGeometry, this.#depthMaterial)
      for (const m of [mesh, depth]) {
        m.matrixAutoUpdate = false
        m.frustumCulled = false
        m.visible = false
        this.scene.add(m)
      }
      this.#instances.push({ positions, geometry, depthGeometry, mesh, depth })
    }

    const uInput: { value: Texture | null } = { value: null }
    this.#copy = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: COPY_FRAGMENT,
      uniforms: { uInput },
      depthTest: false,
      depthWrite: false,
    })
    const copy = this.#copy
    const scene = this.scene
    const isActive = () => this.#active
    this.pass = {
      kind: 'pass',
      stage: 'warp',
      get active() {
        return isActive()
      },
      // Updated and disposed by the layer it belongs to.
      update() {},
      render(pass: PassContext) {
        uInput.value = pass.input
        pass.drawFullscreen(copy) // the image unchanged, into the output
        const renderer = pass.renderer
        renderer.clearDepth()
        renderer.render(scene, view.camera)
        uInput.value = null
      },
      dispose() {},
    }
  }

  /** The copy and the meshes of the pass (#271); the layer uploads the images they show. */
  prepare(gpu: PrepareContext, camera: Camera): void {
    void gpu.fullscreen(this.#copy)
    void gpu.scene(this.scene, camera)
  }

  /** Starts a frame: no head is shown until `place` says so. */
  begin(frame: FrameContext): void {
    // Mirroring flips the winding of the meshes.
    this.#side = frame.mirrored ? BackSide : FrontSide
    if (this.#depthMaterial.side !== this.#side) this.#depthMaterial.side = this.#side
    this.#active = false
  }

  /**
   * Shows instance `i` on face slot `face` this frame, and returns its material, for the layer to set what it shows
   * (numbers are not passed here: a fractional argument may be boxed); `undefined`, and the instance hidden, when the
   * face has no usable mesh or head anchor.
   */
  place(i: number, face: number, frame: FrameContext): StickerMaterial | undefined {
    const inst = this.#instances[i]!
    const out = inst.positions.array as Float32Array
    const drawn = frame.drawnMesh(face)
    let ok = true
    if (drawn) {
      for (let v = 0; v < FACE_MESH_VERTICES * 3; v++) out[v] = drawn[v]!
    } else {
      ok = writeFaceMesh(frame.faces, face, out)
      if (ok && frame.mirrored) for (let v = 0; v < FACE_MESH_VERTICES; v++) out[v * 3] = -out[v * 3]!
    }
    ok = ok && frame.anchors.face(face, 'head', 'rigid', this.#matrix) && writeHeadMesh(out, this.#matrix.elements, out, FACE_MESH_VERTICES)
    inst.mesh.visible = ok
    inst.depth.visible = ok
    if (!ok) return undefined
    inst.positions.needsUpdate = true
    const material = inst.mesh.material
    if (material.side !== this.#side) material.side = this.#side
    this.#active = true
    return material
  }

  hide(i: number): void {
    const inst = this.#instances[i]!
    inst.mesh.visible = false
    inst.depth.visible = false
  }

  dispose(): void {
    for (const inst of this.#instances) {
      inst.mesh.material.dispose()
      inst.geometry.dispose()
      inst.depthGeometry.dispose()
    }
    this.#depthMaterial.dispose()
    this.#copy.dispose()
  }
}
