/**
 * The morph pass (#50): redraws the image on the morphed face meshes, once for the whole stack, at the start of the
 * `warp` stage. The engine owns it: it sums the morph layers of the stack into a `FaceShape`, then hands it over
 * (`setFrame`).
 *
 * The pass copies the image so far, then draws, for every morphed face:
 * 1. its skirt and fill (`geometry.ts`), farthest face first, without depth: a face is never covered by the skirt of
 *    another;
 * 2. its mesh (`FACE_MESH_TRIANGLES`: eyes and mouth closed, so what is inside the openings is carried), both sides,
 *    with a depth test: on a turned head the nearer part hides the farther one, and a nearer face a farther one.
 *
 * Every vertex shows the image at its tracked position (projective texture coordinates), so a face that is not morphed
 * is not drawn at all, and a vertex that does not move changes nothing.
 *
 * `setFrame` allocates nothing in the steady state.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  GLSL3,
  LessEqualDepth,
  Mesh,
  RawShaderMaterial,
  Scene,
  Sphere,
  Vector3,
  type Texture,
} from 'three'
import { FACE_MESH_TRIANGLES } from '../../anchoring/face-mesh.ts'
import type { FaceShape } from '../../anchoring/face-shape.ts'
import { FULLSCREEN_VERTEX } from '../../engine/compositor.ts'
import type { FrameContext, ObjectsView, PassContext, PassLayer, PrepareContext } from '../../engine/layer-type.ts'
import { MorphGeometry } from './geometry.ts'

const COPY_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uInput;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(uInput, vUv);
}
`

const MORPH_VERTEX = /* glsl */ `
precision highp float;
in vec4 position; // where the vertex is drawn (normalized device coordinates, w = 1)
in vec4 source;   // where the image it shows is (x, y homogeneous, w)
out vec4 vSource;
void main() {
  vSource = source;
  gl_Position = position;
}
`

// The division is done per fragment: the interpolated source is then the tracked surface seen through the camera, and
// a triangle that does not move samples exactly the pixels it covers (`geometry.ts`).
const MORPH_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uInput;
in vec4 vSource;
out vec4 fragColor;
void main() {
  fragColor = texture(uInput, vSource.xy / vSource.w * 0.5 + 0.5);
}
`

const WIRE_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec4 uColor;
out vec4 fragColor;
void main() {
  fragColor = uColor;
}
`

/** Debug switches of the morph pass, for the playground (`/engine.html?mesh`). */
export const morphDebug = {
  /** Draws the morphed meshes and their skirts as wireframes over the image. */
  wireframe: false,
}

interface Instance {
  readonly pack: MorphGeometry
  readonly position: BufferAttribute
  readonly source: BufferAttribute
  readonly skirtIndex: BufferAttribute
  readonly skirtGeometry: BufferGeometry
  readonly meshGeometry: BufferGeometry
  readonly skirt: Mesh
  readonly mesh: Mesh
}

export class MorphPass implements PassLayer {
  readonly kind = 'pass'
  readonly stage = 'warp'
  /** The skirts and fills, then the meshes: two scenes, drawn one after the other. */
  readonly skirts = new Scene()
  readonly meshes = new Scene()
  #view: ObjectsView
  #instances: Instance[] = []
  #uInput: { value: Texture | null } = { value: null }
  #copy: RawShaderMaterial
  #skirtMaterial: RawShaderMaterial
  #meshMaterial: RawShaderMaterial
  #wire: RawShaderMaterial
  #active = false

  constructor(maxFaces: number, view: ObjectsView) {
    this.#view = view
    const uniforms = { uInput: this.#uInput }
    this.#copy = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: COPY_FRAGMENT,
      uniforms,
      depthTest: false,
      depthWrite: false,
    })
    this.#skirtMaterial = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: MORPH_VERTEX,
      fragmentShader: MORPH_FRAGMENT,
      uniforms,
      side: DoubleSide,
      depthTest: false,
      depthWrite: false,
    })
    this.#meshMaterial = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: MORPH_VERTEX,
      fragmentShader: MORPH_FRAGMENT,
      uniforms,
      side: DoubleSide,
      depthTest: true,
      depthWrite: true,
      depthFunc: LessEqualDepth,
    })
    this.#wire = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: MORPH_VERTEX,
      fragmentShader: WIRE_FRAGMENT,
      uniforms: { uColor: { value: [0.2, 1, 0.4, 1] } },
      side: DoubleSide,
      depthTest: false,
      depthWrite: false,
      wireframe: true,
    })
    const meshIndex = new BufferAttribute(FACE_MESH_TRIANGLES, 1)
    for (let i = 0; i < maxFaces; i++) {
      const pack = new MorphGeometry()
      const position = new BufferAttribute(pack.drawn, 4).setUsage(DynamicDrawUsage)
      const source = new BufferAttribute(pack.source, 4).setUsage(DynamicDrawUsage)
      const skirtIndex = new BufferAttribute(pack.index, 1).setUsage(DynamicDrawUsage)
      const geometry = (index: BufferAttribute) => {
        const g = new BufferGeometry()
        g.setAttribute('position', position)
        g.setAttribute('source', source)
        g.setIndex(index)
        g.boundingSphere = new Sphere(new Vector3(), Infinity) // rewritten every frame: never culled
        return g
      }
      const skirtGeometry = geometry(skirtIndex)
      const meshGeometry = geometry(meshIndex)
      const skirt = new Mesh(skirtGeometry, this.#skirtMaterial)
      const mesh = new Mesh(meshGeometry, this.#meshMaterial)
      for (const m of [skirt, mesh]) {
        m.matrixAutoUpdate = false
        m.frustumCulled = false
        m.visible = false
      }
      this.skirts.add(skirt)
      this.meshes.add(mesh)
      this.#instances.push({ pack, position, source, skirtIndex, skirtGeometry, meshGeometry, skirt, mesh })
    }
  }

  /** False when no face is morphed this frame: the engine then skips the pass, and its full-screen copy. */
  get active(): boolean {
    return this.#active
  }

  /** The geometry of face slot `face`, as last packed (tests, debug). */
  geometry(face: number): MorphGeometry | undefined {
    return this.#instances[face]?.pack
  }

  /** Packs the morphed faces of `shape` for this frame. Called by the engine once the fields are summed. */
  setFrame(shape: FaceShape, frame: FrameContext): void {
    const projection = this.#view.camera.projectionMatrix.elements
    let active = false
    for (let i = 0; i < this.#instances.length; i++) {
      const inst = this.#instances[i]!
      let shown = false
      if (shape.morphed(i)) {
        const tracked = shape.tracked(i)
        shown = inst.pack.pack(tracked, shape.drawn(i), shape.head(i), projection, frame.width, frame.height)
        if (shown) {
          inst.position.needsUpdate = true
          inst.source.needsUpdate = true
          inst.skirtIndex.needsUpdate = true
          inst.skirtGeometry.setDrawRange(0, inst.pack.indexCount)
          // Farthest first (three draws opaque objects in `renderOrder`): the nose tip's depth orders the faces.
          inst.skirt.renderOrder = tracked[5]! | 0
        }
      }
      inst.skirt.visible = shown
      inst.mesh.visible = shown
      if (shown) active = true
    }
    this.#active = active
  }

  /** The pass is driven by the engine (`setFrame`), not by a layer declaration. */
  update(): void {}

  /** The copy, the skirts and the meshes: compiled when the first filter with a morph is loaded (#271). */
  prepare(gpu: PrepareContext): void {
    const camera = this.#view.camera
    void gpu.fullscreen(this.#copy)
    void gpu.scene(this.skirts, camera)
    void gpu.scene(this.meshes, camera)
  }

  render(pass: PassContext): void {
    this.#uInput.value = pass.input
    pass.drawFullscreen(this.#copy) // the image unchanged, into the output
    const renderer = pass.renderer
    const camera = this.#view.camera
    renderer.clearDepth()
    renderer.render(this.skirts, camera)
    renderer.render(this.meshes, camera)
    if (morphDebug.wireframe) {
      for (const scene of [this.skirts, this.meshes]) {
        scene.overrideMaterial = this.#wire
        renderer.render(scene, camera)
        scene.overrideMaterial = null
      }
    }
    this.#uInput.value = null
  }

  dispose(): void {
    for (const inst of this.#instances) {
      inst.skirtGeometry.dispose()
      inst.meshGeometry.dispose()
    }
    this.#copy.dispose()
    this.#skirtMaterial.dispose()
    this.#meshMaterial.dispose()
    this.#wire.dispose()
  }
}

