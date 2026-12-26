/**
 * Preparing layers on the GPU before their first frame (#271).
 *
 * three compiles a program, and uploads a texture, on the first frame that draws it. A layer hidden until a face is
 * tracked, a mouth opens or a parameter changes would therefore stall that frame: 40 to 70 ms per program on a mobile
 * GPU without `KHR_parallel_shader_compile`, and more for a large texture. The engine does this work while the filter
 * is loaded instead, before it joins the stack (`Engine.addFilter`, `setFilters`):
 *
 * - the `object` of an object layer: every mesh under it, hidden ones included;
 * - what the layer's `prepare` hook adds (`PrepareContext`): the scenes and full-screen materials of a pass, objects
 *   made on demand, the textures chosen when drawing.
 *
 * The work is cut into steps: the programs of one object, or one texture. Steps run one per task, in the order they
 * were asked for, whichever filter they belong to: the frames of the stack already drawn come in between, and none
 * waits for more than one step. A step compiles with `WebGLRenderer.compile`, which only starts the programs, then
 * reads each new program's uniforms and attributes, as the first draw would: the driver finishes the link there.
 *
 * Tasks are those of a `MessageChannel`: unlike timers, they are not slowed down in a page in the background.
 *
 * Nothing is prepared while the GPU context is lost: three compiles and uploads again once it is restored.
 */
import { BufferAttribute, BufferGeometry, Camera, Mesh, Object3D, Scene, Sphere, Vector3 } from 'three'
import type { Material, Texture, WebGLRenderTarget, WebGLRenderer } from 'three'
import type { PrepareContext } from './layer-type.ts'

/** What the preparer uses of the renderer. */
export type PrepareRenderer = Pick<WebGLRenderer, 'compile' | 'initTexture' | 'getRenderTarget' | 'setRenderTarget'> & {
  readonly info: { readonly programs: ReadonlyArray<{ getUniforms(): unknown; getAttributes(): unknown }> | null }
}

export interface GpuPreparerOptions {
  renderer: PrepareRenderer
  /** The GPU context is lost: steps are skipped. Default: never. */
  lost?: () => boolean
  /** Resolves in a new task (tests). Default: a `MessageChannel` task. */
  nextTask?: () => Promise<void>
}

/**
 * What can be prepared: a layer instance, or something the engine draws itself (the compositor, the morph pass). The
 * `object` of an object layer is prepared before what `prepare` asks for.
 */
export interface Preparable {
  readonly kind?: string
  readonly object?: Object3D
  prepare?(gpu: PrepareContext): void | Promise<void>
}

/** An object three draws with a material. */
type Drawable = Object3D & { material: Material | Material[] }

interface Step {
  run(): void
  done(): void
}

/** A new task: a message, which browsers do not throttle in a background page (timers are, to one a second). */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

/**
 * Stands in for one object in `WebGLRenderer.compile`, which compiles every drawable object under the one it is given:
 * only `target` is compiled, with the lights of `lights` (the object it belongs to, when it is not in the scene yet).
 */
class Single extends Object3D {
  target: Object3D | undefined
  lights: Object3D | undefined

  override traverse(callback: (object: Object3D) => void): void {
    if (this.target) callback(this.target)
  }

  override traverseVisible(callback: (object: Object3D) => void): void {
    this.lights?.traverseVisible(callback)
  }
}

export class GpuPreparer {
  readonly #renderer: PrepareRenderer
  readonly #lost: () => boolean
  readonly #nextTask: () => Promise<void>
  readonly #queue: Step[] = []
  #running = false
  #disposed = false
  /** Programs whose link is finished. */
  readonly #linked = new WeakSet<object>()
  /** Version of each texture when it was uploaded. */
  readonly #uploaded = new WeakMap<Texture, number>()
  readonly #single = new Single()
  /** Where an object that is not in a scene is compiled: no light, no environment, no fog. */
  readonly #empty = new Scene()
  /** The full-screen triangle of `PassContext.drawFullscreen`, for `fullscreen`. */
  #triangle: { mesh: Mesh<BufferGeometry, Material>; scene: Scene; camera: Camera; material: Material } | undefined

  constructor(options: GpuPreparerOptions) {
    this.#renderer = options.renderer
    this.#lost = options.lost ?? (() => false)
    this.#nextTask = options.nextTask ?? nextTask
  }

  /** Steps waiting to run (tests). */
  get pending(): number {
    return this.#queue.length
  }

  /**
   * Prepares a layer: its `object` when it is an object layer, as drawn in `home` (the scene the engine adds it to),
   * then what its `prepare` hook asks for. Resolves once all of it is done. Never rejects: `failed` gets what the hook
   * or a step threw (once per layer), and the rest is still prepared.
   */
  async layer(instance: Preparable, view: { readonly camera: Camera }, home: Scene | undefined, failed: (error: unknown) => void): Promise<void> {
    if (this.#disposed) return
    let reported = false
    const report = (error: unknown) => {
      if (reported) return
      reported = true
      failed(error)
    }
    const asked: Promise<void>[] = []
    const ask = (work: Promise<void>): Promise<void> => {
      asked.push(work)
      return work
    }
    const gpu: PrepareContext = {
      scene: (object, camera, target = null) => ask(this.#scene(object, camera, target, home, report)),
      fullscreen: (material) => ask(this.#fullscreen(material, report)),
      texture: (texture) => ask(this.#texture(texture, report)),
    }
    if (instance.kind === 'object' && instance.object) void gpu.scene(instance.object, view.camera)
    try {
      await instance.prepare?.(gpu)
    } catch (error) {
      report(error)
    }
    // What the hook asked for without waiting.
    await Promise.all(asked)
  }

  /** Drops the steps that have not run: what waits for them goes on. Idempotent. */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    for (const step of this.#queue.splice(0)) step.done()
    this.#triangle?.mesh.geometry.dispose()
    this.#triangle = undefined
  }

  /** Queues `run` as a step of its own; resolves once it ran, or was skipped (context lost, preparer disposed). */
  #step(run: () => void, report: (error: unknown) => void): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    return new Promise((done) => {
      this.#queue.push({
        run: () => {
          try {
            run()
          } catch (error) {
            report(error)
          }
        },
        done,
      })
      if (!this.#running) void this.#run()
    })
  }

  /** Runs the queued steps, each in a task of its own. */
  async #run(): Promise<void> {
    this.#running = true
    try {
      while (this.#queue.length > 0) {
        await this.#nextTask()
        const step = this.#queue.shift()
        if (!step) break
        if (!this.#disposed && !this.#lost()) step.run()
        step.done()
      }
    } finally {
      this.#running = false
    }
  }

  async #scene(root: Object3D, camera: Camera, target: WebGLRenderTarget | null, home: Scene | undefined, report: (error: unknown) => void): Promise<void> {
    // Listed now: the layer may change its objects once the call returns.
    const drawables: Drawable[] = []
    root.traverse((object) => {
      if (isDrawable(object)) drawables.push(object)
    })
    const scene = home ?? (isScene(root) ? root : this.#empty)
    for (const drawable of drawables) {
      await this.#step(() => this.#compile(drawable, root === scene ? undefined : root, camera, scene, target), report)
      await this.#textures(drawable.material, report)
    }
  }

  async #fullscreen(material: Material, report: (error: unknown) => void): Promise<void> {
    await this.#step(() => {
      const triangle = (this.#triangle ??= fullscreenTriangle())
      triangle.mesh.material = material
      try {
        this.#compile(triangle.mesh, undefined, triangle.camera, triangle.scene, null)
      } finally {
        triangle.mesh.material = triangle.material
      }
    }, report)
    await this.#textures(material, report)
  }

  /** Uploads `texture`, unless it already was at its current version or has nothing to upload. */
  #texture(texture: Texture, report: (error: unknown) => void): Promise<void> {
    if (!uploadable(texture) || this.#uploaded.get(texture) === texture.version) return Promise.resolve()
    return this.#step(() => {
      // Checked again: it may have been uploaded, or lost its image, since it was asked for.
      if (!uploadable(texture) || this.#uploaded.get(texture) === texture.version) return
      this.#uploaded.set(texture, texture.version)
      this.#renderer.initTexture(texture)
    }, report)
  }

  async #textures(material: Material | Material[], report: (error: unknown) => void): Promise<void> {
    for (const texture of materialTextures(material)) await this.#texture(texture, report)
  }

  /** Compiles the programs of `drawable` as drawn in `scene` into `target`, and finishes their link. */
  #compile(drawable: Object3D, lights: Object3D | undefined, camera: Camera, scene: Scene, target: WebGLRenderTarget | null): void {
    const renderer = this.#renderer
    const single = this.#single
    const previous = renderer.getRenderTarget()
    single.target = drawable
    single.lights = lights
    // The program of a built-in material depends on where it is drawn (the output color space).
    renderer.setRenderTarget(target)
    try {
      renderer.compile(single, camera, scene)
    } finally {
      single.target = undefined
      single.lights = undefined
      renderer.setRenderTarget(previous)
    }
    // `compile` starts the programs; three reads their uniforms and attributes at their first draw, and the driver
    // finishes the link then. Done here instead, for the programs started since the last step.
    for (const program of renderer.info.programs ?? []) {
      if (this.#linked.has(program)) continue
      this.#linked.add(program)
      program.getUniforms()
      program.getAttributes()
    }
  }
}

function isDrawable(object: Object3D): object is Drawable {
  const o = object as Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean; material?: unknown }
  return (o.isMesh === true || o.isPoints === true || o.isLine === true || o.isSprite === true) && !!o.material
}

function isScene(object: Object3D): object is Scene {
  return (object as { isScene?: boolean }).isScene === true
}

function isTexture(value: unknown): value is Texture {
  return typeof value === 'object' && value !== null && (value as { isTexture?: boolean }).isTexture === true
}

/** A texture with an image to upload: not a video (uploaded at every frame), not what the GPU draws into. */
function uploadable(texture: Texture): boolean {
  const t = texture as Texture & { isVideoTexture?: boolean; isRenderTargetTexture?: boolean }
  if (t.isVideoTexture === true || t.isRenderTargetTexture === true || texture.version === 0) return false
  const image = texture.image as { complete?: boolean; data?: unknown } | null | undefined
  if (image === null || image === undefined || image.complete === false) return false
  // A data texture without its data yet (a canvas layer before its first draw).
  return !('data' in image) || image.data !== null
}

/** The textures a material reads: the values of its uniforms (a shader material) and its own maps. */
export function materialTextures(material: Material | Material[]): Texture[] {
  const out = new Set<Texture>()
  const add = (value: unknown) => {
    if (isTexture(value)) out.add(value)
    else if (Array.isArray(value)) for (const v of value) if (isTexture(v)) out.add(v)
  }
  for (const m of Array.isArray(material) ? material : [material]) {
    const uniforms = (m as { uniforms?: Record<string, { value?: unknown } | undefined> }).uniforms
    if (uniforms) for (const name in uniforms) add(uniforms[name]?.value)
    for (const key in m) add((m as unknown as Record<string, unknown>)[key])
  }
  return [...out]
}

/** One triangle covering the screen, as the compositor draws full-screen passes (`position` in clip space). */
function fullscreenTriangle(): { mesh: Mesh<BufferGeometry, Material>; scene: Scene; camera: Camera; material: Material } {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2))
  geometry.boundingSphere = new Sphere(new Vector3(), Infinity)
  const mesh = new Mesh<BufferGeometry, Material>(geometry)
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  const scene = new Scene()
  scene.add(mesh)
  return { mesh, scene, camera: new Camera(), material: mesh.material }
}
