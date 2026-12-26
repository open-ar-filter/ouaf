/**
 * Preparing layers on the GPU before their first frame (#271): the preparer's steps on a fake renderer, and the
 * engine preparing a filter before it joins the stack (`engine-harness.ts`). `e2e/prepare.spec.ts` checks the result
 * on a real GPU context: no program linked, no image uploaded at the first face.
 */
import {
  BufferGeometry,
  Camera,
  DataTexture,
  Group,
  Line,
  Mesh,
  MeshBasicMaterial,
  PointLight,
  RawShaderMaterial,
  Scene,
  Texture,
  VideoTexture,
  WebGLRenderTarget,
  type Material,
  type Object3D,
} from 'three'
import { Type } from 'typebox'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memorySource } from '../src/engine/assets.ts'
import type { LayerInstance, PrepareContext } from '../src/engine/layer-type.ts'
import type { OuafPlugin } from '../src/engine/plugin.ts'
import { GpuPreparer, materialTextures, nextTask, type PrepareRenderer } from '../src/engine/prepare.ts'
import { frameImage, installBrowserGlobals, manifest, nodeEngine } from './engine-harness.ts'

/** A renderer that records what it is asked to compile and upload, and in which task. */
function fakeRenderer() {
  const log: string[] = []
  const state = { task: 0, target: null as WebGLRenderTarget | null, compileError: undefined as Error | undefined }
  const programs: Array<{ id: number; uniforms: number; attributes: number; getUniforms(): unknown; getAttributes(): unknown }> = []
  const compiled: Array<{ object: Object3D; scene: Scene; camera: Camera; target: WebGLRenderTarget | null; lights: number; task: number }> = []
  const uploaded: Array<{ texture: Texture; task: number }> = []
  const renderer = {
    compile(stand: Object3D, camera: Camera, scene: Scene) {
      if (state.compileError) throw state.compileError
      let lights = 0
      stand.traverseVisible((o) => {
        if ((o as { isLight?: boolean }).isLight) lights++
      })
      stand.traverse((object) => {
        compiled.push({ object, scene, camera, target: state.target, lights, task: state.task })
        log.push(`compile ${object.name}`)
        // One new program per object compiled.
        const program = { id: programs.length, uniforms: 0, attributes: 0, getUniforms: () => void program.uniforms++, getAttributes: () => void program.attributes++ }
        programs.push(program)
      })
      return new Set<Material>()
    },
    initTexture(texture: Texture) {
      uploaded.push({ texture, task: state.task })
      log.push(`upload ${texture.name}`)
    },
    getRenderTarget: () => state.target,
    setRenderTarget(target: WebGLRenderTarget | null) {
      state.target = target
    },
    info: { programs },
  } as unknown as PrepareRenderer
  /** Each task the preparer takes is counted. */
  const tasks = () => {
    state.task++
    return Promise.resolve()
  }
  return { renderer, log, state, programs, compiled, uploaded, tasks }
}

/** A texture with an image to upload. */
function image(name: string): Texture {
  const texture = new Texture({ width: 2, height: 2 } as unknown as HTMLImageElement)
  texture.name = name
  texture.needsUpdate = true
  return texture
}

function mesh(name: string, material: Material = new MeshBasicMaterial()): Mesh {
  const m = new Mesh(new BufferGeometry(), material)
  m.name = name
  return m
}

const view = { camera: new Camera() }
const never = (error: unknown) => {
  throw error
}

describe('GpuPreparer', () => {
  it('compiles the object of an object layer mesh by mesh, hidden ones included, each step in a task of its own', async () => {
    const { renderer, log, compiled, uploaded, tasks, programs } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: tasks })
    const map = image('map')
    const root = new Group()
    const hidden = mesh('hidden', new MeshBasicMaterial({ map }))
    hidden.visible = false
    const holder = new Group()
    holder.visible = false
    holder.add(mesh('child', new MeshBasicMaterial({ map })))
    root.add(hidden, holder, new Line(new BufferGeometry(), new MeshBasicMaterial()), new Group())
    root.children[2]!.name = 'line'
    const home = new Scene()

    await preparer.layer({ kind: 'object', object: root }, view, home, never)
    // The texture two materials read is uploaded once.
    expect(log).toEqual(['compile hidden', 'upload map', 'compile child', 'compile line'])
    expect(compiled.map((c) => c.task)).toEqual([1, 3, 4])
    expect(uploaded.map((u) => u.task)).toEqual([2])
    expect(compiled.every((c) => c.scene === home && c.camera === view.camera && c.target === null)).toBe(true)
    // The link of every new program is finished in its step: uniforms and attributes read once.
    expect(programs.map((p) => [p.uniforms, p.attributes])).toEqual([[1, 1], [1, 1], [1, 1]])
    expect(preparer.pending).toBe(0)
  })

  it('prepares what the hook hands over: scenes into their target, full-screen materials, textures', async () => {
    const { renderer, log, compiled, state } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: () => Promise.resolve() })
    const own = new Scene()
    own.add(mesh('effect', new RawShaderMaterial({ uniforms: { uMap: { value: image('effect-map') }, uList: { value: [image('listed'), 3] }, uNone: undefined as never } })))
    const loose = new Group()
    loose.add(mesh('loose'))
    const camera = new Camera()
    const target = new WebGLRenderTarget(1, 1)
    const outer = new WebGLRenderTarget(1, 1)
    state.target = outer
    const full = new RawShaderMaterial({ uniforms: { uLut: { value: image('lut') } } })
    full.name = 'full'
    const layer = {
      kind: 'pass',
      prepare(gpu: PrepareContext) {
        void gpu.scene(own, camera, target)
        void gpu.scene(loose, camera)
        void gpu.fullscreen(full)
        void gpu.texture(image('picked'))
      },
    }
    await preparer.layer(layer, view, undefined, never)
    expect(log).toEqual(['compile effect', 'compile loose', 'compile ', 'upload picked', 'upload effect-map', 'upload lut', 'upload listed'])
    // A scene is compiled as itself; an object in no scene, in an empty one; the triangle of the full-screen passes too.
    expect(compiled[0]).toMatchObject({ scene: own, camera, target })
    expect(compiled[1]!.scene).not.toBe(own)
    expect(compiled[1]!.scene.children).toEqual([])
    expect(compiled[1]!.target).toBeNull()
    const triangle = compiled[2]!.object as Mesh
    expect(triangle.geometry.getAttribute('position').itemSize).toBe(2)
    expect(compiled[2]!.scene.children).toEqual([triangle])
    // The material is the triangle's only while it is compiled; the render target is the one set before.
    expect(triangle.material).not.toBe(full)
    expect(state.target).toBe(outer)
    preparer.dispose()
    preparer.dispose()
  })

  it('counts the lights of an object that is not in the scene yet', async () => {
    const { renderer, compiled } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: () => Promise.resolve() })
    const root = new Group()
    root.add(mesh('lit'), new PointLight())
    await preparer.layer({ kind: 'object', object: root }, view, new Scene(), never)
    const scene = new Scene()
    scene.add(mesh('in-scene'), new PointLight())
    await preparer.layer({ prepare: (gpu) => void gpu.scene(scene, view.camera) }, view, undefined, never)
    // The scene's own lights are three's to gather: the stand-in adds none.
    expect(compiled.map((c) => [c.object.name, c.lights])).toEqual([['lit', 1], ['in-scene', 0]])
  })

  it('uploads a texture once per version, and leaves videos, render targets and textures without an image', async () => {
    const { renderer, log } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: () => Promise.resolve() })
    const once = image('once')
    const drawn = image('drawn')
    const never0 = new Texture({ width: 1, height: 1 } as unknown as HTMLImageElement) // never flagged for upload
    const empty = new Texture()
    empty.image = null
    empty.needsUpdate = true
    const loading = image('loading')
    ;(loading.image as { complete?: boolean }).complete = false
    const video = new VideoTexture({ videoWidth: 2, videoHeight: 2 } as unknown as HTMLVideoElement)
    video.needsUpdate = true
    const target = new WebGLRenderTarget(1, 1).texture
    target.needsUpdate = true
    const blank = new DataTexture(null, 2, 2)
    blank.needsUpdate = true
    const data = new DataTexture(new Uint8Array(16), 2, 2)
    data.name = 'data'
    data.needsUpdate = true
    const later = image('later')
    const layer = {
      async prepare(gpu: PrepareContext) {
        for (const t of [once, once, never0, empty, loading, video, target, blank, data]) void gpu.texture(t)
        await gpu.texture(drawn)
        await gpu.texture(once)
        // Drawn again since: a new version is uploaded.
        drawn.needsUpdate = true
        await gpu.texture(drawn)
        // Asked for with an image, which is gone when its step runs.
        const step = gpu.texture(later)
        later.image = null
        await step
      },
    }
    await preparer.layer(layer, view, undefined, never)
    expect(log).toEqual(['upload once', 'upload data', 'upload drawn', 'upload drawn'])
  })

  it('reports what a hook or a step throws once per layer, and prepares the rest', async () => {
    const { renderer, log, state } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: () => Promise.resolve() })
    const failures: unknown[] = []
    const root = new Group()
    root.add(mesh('a'), mesh('b'))
    state.compileError = new Error('no GPU')
    await preparer.layer({ kind: 'object', object: root }, view, new Scene(), (e) => failures.push(e))
    expect(failures).toEqual([state.compileError])
    state.compileError = undefined

    const thrown = new Error('hook')
    const sync = {
      prepare(gpu: PrepareContext) {
        void gpu.texture(image('before'))
        throw thrown
      },
    }
    await preparer.layer(sync, view, undefined, (e) => failures.push(e))
    await preparer.layer({ prepare: () => Promise.reject(thrown) }, view, undefined, (e) => failures.push(e))
    expect(failures).toEqual([expect.any(Error), thrown, thrown])
    expect(log).toEqual(['upload before'])
  })

  it('runs the steps of several layers in the order asked, one per task', async () => {
    const { renderer, log, compiled, tasks } = fakeRenderer()
    const preparer = new GpuPreparer({ renderer, nextTask: tasks })
    const object = (...names: string[]) => {
      const root = new Group()
      root.add(...names.map((n) => mesh(n)))
      return { kind: 'object', object: root }
    }
    await Promise.all([preparer.layer(object('a1', 'a2'), view, new Scene(), never), preparer.layer(object('b1', 'b2'), view, new Scene(), never)])
    expect(log).toEqual(['compile a1', 'compile b1', 'compile a2', 'compile b2'])
    expect(compiled.map((c) => c.task)).toEqual([1, 2, 3, 4])
  })

  it('skips the steps while the GPU context is lost, and drops them once disposed', async () => {
    const { renderer, log } = fakeRenderer()
    let lost = true
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const preparer = new GpuPreparer({ renderer, lost: () => lost, nextTask: () => gate })
    const root = new Group()
    root.add(mesh('a'), mesh('b'))
    const work = preparer.layer({ kind: 'object', object: root }, view, new Scene(), never)
    expect(preparer.pending).toBe(1)
    release()
    await work
    expect(log).toEqual([])

    lost = false
    const blocked = new GpuPreparer({ renderer, nextTask: () => new Promise(() => {}) })
    const waiting = blocked.layer({ kind: 'object', object: root }, view, new Scene(), never)
    blocked.dispose()
    await waiting
    await blocked.layer({ kind: 'object', object: root }, view, new Scene(), never)
    expect(log).toEqual([])
    expect(blocked.pending).toBe(0)
  })

  it('takes a new task for each step by default', async () => {
    let microtasks = 0
    const task = nextTask().then(() => microtasks)
    for (let i = 0; i < 20; i++) await Promise.resolve().then(() => microtasks++)
    // The message is delivered after the microtasks queued meanwhile.
    expect(await task).toBe(20)

    const { renderer, log } = fakeRenderer()
    const root = new Group()
    root.add(mesh('a'))
    await new GpuPreparer({ renderer }).layer({ kind: 'object', object: root }, view, new Scene(), never)
    expect(log).toEqual(['compile a'])
  })

  it('finds the textures a material reads: its uniforms and its maps', () => {
    const a = image('a')
    const b = image('b')
    const c = image('c')
    const shader = new RawShaderMaterial({ uniforms: { uA: { value: a }, uList: { value: [b, 1, null] }, uNumber: { value: 3 } } })
    const basic = new MeshBasicMaterial({ map: c, alphaMap: a })
    expect(materialTextures(shader)).toEqual([a, b])
    expect(materialTextures([basic, shader])).toEqual([c, a, b])
    expect(materialTextures(new MeshBasicMaterial())).toEqual([])
  })
})

describe('Engine: a filter is prepared before it joins the stack (#271)', () => {
  beforeEach(() => {
    installBrowserGlobals()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** The size of the stack each time a layer was prepared, and what the layers' hook does. */
  interface Seen {
    stack: number[]
    hook?: (gpu: PrepareContext) => void | Promise<void>
  }

  /** Layer types whose instances say when they were prepared: an object layer, a pass with a hook, a morph. */
  function preparedPlugin(seen: Seen) {
    const meshes: Mesh[] = []
    const schema = (type: string) => Type.Object({ type: Type.Literal(type), id: Type.Optional(Type.String()) }, { additionalProperties: false })
    const base = { update() {}, dispose() {} }
    let engine: { filters: readonly unknown[] } | undefined
    const prepare = (gpu: PrepareContext) => {
      seen.stack.push(engine!.filters.length)
      return seen.hook?.(gpu)
    }
    const plugin: OuafPlugin = {
      name: 'prepared',
      version: '1.0.0',
      vocabulary: {
        layers: [
          { type: 'prepared:object', schema: schema('prepared:object'), stage: 'objects' as never, since: '1.0', anchored: false },
          { type: 'prepared:overlay', schema: schema('prepared:overlay'), stage: 'overlay' as never, since: '1.0', anchored: false },
          { type: 'prepared:pass', schema: schema('prepared:pass'), stage: 'color' as never, since: '1.0', anchored: false },
          { type: 'prepared:morph', schema: schema('prepared:morph'), stage: 'warp' as never, since: '1.0', anchored: false },
        ],
      },
      setup(api) {
        const object = (type: string, stage: 'objects' | 'overlay', excludeFromCapture: boolean) =>
          api.registerLayerType({
            type,
            create(decl) {
              const root = new Group()
              const m = mesh(decl.id ?? type)
              m.visible = false
              meshes.push(m)
              root.add(m)
              return { ...base, kind: 'object', stage, object: root, excludeFromCapture, prepare } as LayerInstance
            },
          })
        object('prepared:object', 'objects', false)
        object('prepared:overlay', 'overlay', true)
        api.registerLayerType({ type: 'prepared:pass', create: () => ({ ...base, kind: 'pass', stage: 'color', active: true, render() {}, prepare }) })
        api.registerLayerType({ type: 'prepared:morph', create: () => ({ ...base, kind: 'morph', stage: 'warp', displace: () => false }) })
      },
    }
    return { plugin, meshes, attach: (e: { filters: readonly unknown[] }) => (engine = e) }
  }

  const filter = (id: string, layers: unknown[]) => memorySource({ manifest: manifest(id, { requires: { plugins: ['prepared@^1'] }, layers }) })

  it('compiles the layers of a filter while it is loaded, in the scene they are drawn in', async () => {
    const seen: Seen = { stack: [] }
    const prepared = preparedPlugin(seen)
    const { engine, view, warnings } = nodeEngine({ plugins: [prepared.plugin] })
    prepared.attach(engine)
    const adding = engine.addFilter(filter('a', [{ type: 'prepared:object', id: 'hat' }, { type: 'prepared:overlay', id: 'badge' }, { type: 'prepared:pass' }]))
    expect(engine.filters).toHaveLength(0)
    await adding
    expect(engine.filters).toHaveLength(1)
    // Prepared before the filter joined the stack, hidden meshes included.
    expect(seen.stack).toEqual([0, 0, 0])
    expect(view.compiled.map((o) => o.name)).toEqual(['hat', 'badge'])
    expect(view.prepared).toBe(1)
    // Once in the stack, the objects are where they were compiled for.
    expect(prepared.meshes[0]!.parent!.parent).toBe(view.objects)
    expect(prepared.meshes[1]!.parent!.parent).toBe(view.excludedOverlay)

    // What the engine draws itself is prepared once; the morph pass, with the first filter that morphs.
    await engine.addFilter(filter('b', [{ type: 'prepared:morph' }]))
    expect(view.prepared).toBe(1)
    const morphs = view.compiled.length
    expect(morphs).toBeGreaterThan(2)
    await engine.setFilters([filter('c', [{ type: 'prepared:morph' }, { type: 'prepared:object', id: 'c' }])])
    expect(view.compiled.map((o) => o.name).slice(morphs)).toEqual(['c'])
    await engine.pushFrame(frameImage(), 0)
    expect(warnings).toEqual([])
  })

  it('prepares the new stack of setFilters before it replaces the old one', async () => {
    const seen: Seen = { stack: [] }
    const prepared = preparedPlugin(seen)
    const { engine } = nodeEngine({ plugins: [prepared.plugin] })
    prepared.attach(engine)
    await engine.addFilter(filter('old', [{ type: 'prepared:pass' }]))
    const old = engine.filters[0]!
    seen.stack.length = 0
    seen.hook = () => void expect(engine.filters).toEqual([old])
    await engine.setFilters([filter('new-1', [{ type: 'prepared:pass' }]), filter('new-2', [{ type: 'prepared:object' }])])
    expect(seen.stack).toEqual([1, 1])
    expect(engine.filters.map((f) => f.id)).toEqual(['new-1', 'new-2'])
    expect(old.removed).toBe(true)
  })

  it('adds the filter all the same when a layer cannot be prepared, with a warning', async () => {
    const seen: Seen = {
      stack: [],
      hook: () => {
        throw new Error('no such program')
      },
    }
    const prepared = preparedPlugin(seen)
    const { engine, warnings } = nodeEngine({ plugins: [prepared.plugin] })
    prepared.attach(engine)
    const handle = await engine.addFilter(filter('a', [{ type: 'prepared:pass', id: 'glow' }, { type: 'prepared:pass' }]))
    expect(handle.index).toBe(0)
    expect(warnings).toEqual([
      {
        code: 'layer',
        filter: 'a',
        message: 'Filter "a": layer "glow" (prepared:pass) could not be prepared on the GPU, so the first frame that draws it may be slow: no such program',
      },
      {
        code: 'layer',
        filter: 'a',
        message: 'Filter "a": layer 1 (prepared:pass) could not be prepared on the GPU, so the first frame that draws it may be slow: no such program',
      },
    ])
  })

  it('gives up preparing when the engine is disposed meanwhile, and prepares nothing afterwards', async () => {
    const seen: Seen = { stack: [] }
    const prepared = preparedPlugin(seen)
    const { engine, view } = nodeEngine({ plugins: [prepared.plugin] })
    prepared.attach(engine)
    let disposed = false
    seen.hook = () => {
      // The object's step is queued; the engine goes away before its task.
      if (!disposed) engine.dispose()
      disposed = true
    }
    await expect(engine.addFilter(filter('a', [{ type: 'prepared:object', id: 'hat' }]))).rejects.toMatchObject({ code: 'disposed' })
    expect(view.compiled).toEqual([])
  })

  it('prepares the render passes of plugins', async () => {
    const hooks: number[] = []
    const pass: OuafPlugin = {
      name: 'grade',
      version: '1.0.0',
      setup: (api) =>
        api.registerRenderPass({
          id: 'grade',
          create: () => ({ kind: 'pass', stage: 'color', active: true, update() {}, render() {}, dispose() {}, prepare: () => void hooks.push(1) }),
        }),
    }
    const { engine, view } = nodeEngine({ plugins: [pass] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hooks).toEqual([1])
    await engine.pushFrame(frameImage(), 0)
    expect(view.rendered.at(-1)!.color).toHaveLength(1)
  })
})
