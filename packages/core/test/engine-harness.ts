/**
 * Engines in Node (#233): a fake compositor without WebGL (`EngineInternals.compositor`), a fake canvas, fake GPU
 * fences, a fake face tracker, layer types that draw nothing, and frames as fake `OffscreenCanvas`es. The engine's
 * orchestration runs as in a browser; only the pixels are missing.
 */
import { PerspectiveCamera, Scene, type Object3D, type Texture } from 'three'
import { Type } from 'typebox'
import { vi } from 'vitest'
import { createVideoToClip } from '../src/viewport.ts'
import { DrawOrder } from '../src/engine/draw-order.ts'
import type { CaptureSink, CompositorOptions, EngineView, StagePasses } from '../src/engine/compositor.ts'
import { Engine, type EngineInternals, type EngineOptions } from '../src/engine/engine.ts'
import type { GpuFences } from '../src/engine/gpu-watchdog.ts'
import type { LayerDecl, LayerInstance, PrepareContext } from '../src/engine/layer-type.ts'
import type { FaceTrackerImpl, FrameTracker, OuafPlugin, TrackerConfig } from '../src/engine/plugin.ts'
import { BLENDSHAPE_NAMES, BLENDSHAPES_STRIDE, type FaceFrame } from '../src/face.ts'
import { estimateFacePoses } from '../src/anchoring/face-pose.ts'
import { writeSyntheticFace } from './synthetic-face.ts'

/** A canvas: an event target with a size (`webglcontextlost` is dispatched on it). */
export class FakeCanvas extends EventTarget {
  width: number
  height: number
  /** Throws `SecurityError` on read (`getImageData`) once set: a tainted canvas. */
  tainted = false

  constructor(width = 64, height = 48) {
    super()
    this.width = width
    this.height = height
  }

  getContext(type: string): unknown {
    if (type !== '2d') return null
    const canvas = this
    return {
      drawImage(image: unknown) {
        if ((image as FakeCanvas).tainted) canvas.tainted = true
      },
      getImageData() {
        if (canvas.tainted) throw Object.assign(new Error('tainted'), { name: 'SecurityError' })
        return { data: new Uint8ClampedArray(4) }
      },
    }
  }
}

/** Installs `FakeCanvas` as `OffscreenCanvas` (frames and the engine's scratch canvas) and a manual animation frame. */
export function installBrowserGlobals() {
  const frames: Array<(now: number) => void> = []
  let next = 1
  vi.stubGlobal('OffscreenCanvas', FakeCanvas)
  vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => {
    frames.push(fn)
    return next++
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  return {
    /** Runs the animation frame callbacks queued so far, at clock time `now` (ms). */
    animationFrame(now: number) {
      for (const fn of frames.splice(0)) fn(now)
    },
    get pending() {
      return frames.length
    },
  }
}

/** A frame image (a fake `OffscreenCanvas`, once `installBrowserGlobals` ran). */
export const frameImage = (width = 64, height = 48) => new FakeCanvas(width, height) as unknown as OffscreenCanvas

/** WebGL2 fences that are always signalled, unless `busy` (the GPU does not finish), or the context is `lost`. */
export function fakeFences() {
  const state = { busy: false, lost: false, syncs: 0 }
  const gl: GpuFences = {
    SYNC_GPU_COMMANDS_COMPLETE: 1,
    SYNC_STATUS: 2,
    SIGNALED: 3,
    fenceSync: () => ++state.syncs,
    getSyncParameter: () => (state.busy ? 0 : 3),
    deleteSync: () => {},
    flush: () => {},
    isContextLost: () => state.lost,
  }
  return { gl, state }
}

/** The compositor's part the engine uses, without WebGL: it records what it is asked to draw. */
export class FakeView implements EngineView {
  readonly renderer: EngineView['renderer']
  readonly camera = new PerspectiveCamera()
  readonly objects = new Scene()
  readonly overlay = new Scene()
  readonly excludedOverlay = new Scene()
  capture: CaptureSink | undefined
  readonly drawOrder = new DrawOrder()
  width = 64
  height = 48
  mirrored = false
  readonly videoToClip = createVideoToClip()
  renderScale = 1
  /** The passes of each frame rendered, and the frames begun. */
  readonly rendered: StagePasses[] = []
  begun = 0
  source: unknown
  frame: unknown
  disposed = false
  contextLost = 0
  /** What the engine prepared before a filter joined the stack (#271): the objects compiled, the textures uploaded. */
  readonly compiled: Object3D[] = []
  readonly uploaded: Texture[] = []
  /** `prepare` was called: the engine prepares what the compositor draws itself. */
  prepared = 0

  readonly options: CompositorOptions

  constructor(options: CompositorOptions) {
    this.options = options
    const view = this
    this.renderer = {
      domElement: options.canvas,
      getContext: () => ({}),
      forceContextLoss() {
        view.contextLost++
      },
      // `compile` is given a stand-in that visits the one object to compile.
      compile(object: Object3D) {
        object.traverse((o) => void view.compiled.push(o))
        return new Set()
      },
      initTexture: (texture: Texture) => void view.uploaded.push(texture),
      getRenderTarget: () => null,
      setRenderTarget() {},
      info: { programs: [] },
    } as unknown as EngineView['renderer']
  }

  prepare(_gpu: PrepareContext): void {
    this.prepared++
  }

  setSource(image: unknown, mirrored: boolean): void {
    this.source = image
    this.mirrored = mirrored
  }

  setFrame(image: unknown): void {
    this.frame = image
  }

  beginFrame(): void {
    this.begun++
  }

  render(passes: StagePasses): void {
    this.rendered.push({ background: [...passes.background], face: [...passes.face], warp: [...passes.warp], color: [...passes.color] })
    if (this.capture?.active) this.capture.capture(this.options.canvas, this.width, this.height)
  }

  setRenderScale(scale: number): void {
    this.renderScale = scale
  }

  dispose(): void {
    this.disposed = true
  }
}

/** Layers created by the `test` plugin, by type, with what they saw. */
export interface TestLayers {
  created: Array<{ decl: LayerDecl; instance: LayerInstance & { updates: number; suspended: number; disposed: boolean } }>
}

/**
 * Layer types that draw nothing (`test:pass` in the color stage, `test:object`, `test:shader`, a pass that holds
 * author shader code, `test:background`), and a pass with `excludeFromCapture` overlay objects (`test:overlay`).
 */
export function testLayersPlugin(layers: TestLayers = { created: [] }): OuafPlugin & { layers: TestLayers } {
  const schema = (type: string) => Type.Object({ type: Type.Literal(type), id: Type.Optional(Type.String()), stage: Type.Optional(Type.String()) }, { additionalProperties: false })
  const make = (type: string, kind: 'pass' | 'object', stage: LayerInstance['stage'], authorShader = false) => ({
    type,
    create(decl: LayerDecl) {
      const instance = {
        kind,
        stage,
        active: true,
        authorShader,
        updates: 0,
        suspended: 0,
        disposed: false,
        excludeFromCapture: false,
        ...(kind === 'object' ? { object: new Scene() } : {}),
        update() {
          instance.updates++
        },
        render() {},
        suspend() {
          instance.suspended++
        },
        dispose() {
          instance.disposed = true
        },
      }
      layers.created.push({ decl, instance: instance as unknown as TestLayers['created'][number]['instance'] })
      return instance as unknown as LayerInstance
    },
  })
  const types = [
    make('test:pass', 'pass', 'color'),
    make('test:object', 'object', 'objects'),
    make('test:overlay', 'object', 'overlay'),
    make('test:shader', 'pass', 'color', true),
    make('test:background', 'pass', 'background'),
  ]
  return {
    name: 'test',
    version: '1.0.0',
    layers,
    vocabulary: {
      layers: types.map((t) => ({
        type: t.type,
        schema: schema(t.type),
        stage: (t.type === 'test:background' ? 'background' : t.type === 'test:object' ? 'objects' : t.type === 'test:overlay' ? 'overlay' : 'color') as never,
        since: '1.0',
        anchored: false,
      })),
    },
    setup(api) {
      for (const t of types) api.registerLayerType(t as never)
    },
  }
}

const JAW_OPEN = BLENDSHAPE_NAMES.indexOf('jawOpen')

/** A face tracker that writes `faces` synthetic faces, frontal, at every frame; it records what it was asked. */
export function fakeTrackerPlugin(options: { faces?: number; offMainThread?: boolean; sheds?: FrameTracker['sheds'] } = {}) {
  const state = {
    faces: options.faces ?? 1,
    /** Blendshape values written into every face (0: none, as a tracker that does not compute them). */
    jawOpen: 0,
    tracked: [] as number[],
    configs: [] as TrackerConfig[],
    disposed: 0,
    resets: 0,
    measuring: false,
  }
  const write = (out: FaceFrame, mediaTime: number) => {
    out.count = state.faces
    out.mediaTime = mediaTime
    for (let f = 0; f < state.faces; f++) {
      writeSyntheticFace(out, f, { t: [-12 + 24 * f, 0, -60] })
      out.blendshapes[f * BLENDSHAPES_STRIDE + JAW_OPEN] = state.jawOpen
    }
    estimateFacePoses(out)
  }
  const tracker: FrameTracker = {
    description: 'fake tracker',
    offMainThread: options.offMainThread ?? true,
    ...(options.sheds ? { sheds: options.sheds } : {}),
    get measuring() {
      return state.measuring
    },
    track(_input, _ts, mediaTime, out) {
      state.tracked.push(mediaTime)
      write(out, mediaTime)
    },
    trackImage(_input, mediaTime, out) {
      state.tracked.push(mediaTime)
      write(out, mediaTime)
    },
    reset() {
      state.resets++
    },
    configure: (config) => void state.configs.push({ ...config }),
    dispose: () => void state.disposed++,
  }
  const impl: FaceTrackerImpl = {
    id: 'fake',
    create: async (config) => {
      state.configs.push({ ...config })
      return tracker
    },
  }
  const plugin: OuafPlugin = { name: 'fake-tracker', version: '1.0.0', setup: (api) => api.registerTracker(impl) }
  return { plugin, state, tracker }
}

/** Options and hooks of `nodeEngine`. */
export interface NodeEngineOptions extends Partial<EngineOptions> {
  /** Fences given to the GPU watchdog. Default: `fakeFences()`. */
  fences?: ReturnType<typeof fakeFences>
  hidden?: () => boolean
}

/**
 * An engine on a `FakeCanvas` with a `FakeView` compositor and no built-in plugin (they need WebGL); the `test` layer
 * types are installed. Adaptation is off unless asked.
 */
export function nodeEngine(options: NodeEngineOptions = {}) {
  const { fences = fakeFences(), hidden, ...rest } = options
  let view: FakeView | undefined
  const layers = testLayersPlugin()
  const canvas = new FakeCanvas()
  const internals: EngineInternals = {
    compositor: (o) => (view = new FakeView(o)),
    gpu: fences.gl,
    ...(hidden ? { hidden } : {}),
  }
  const engine = new Engine(
    {
      canvas: canvas as unknown as HTMLCanvasElement,
      assetsBaseUrl: 'https://engine.test/ouaf/',
      builtins: false,
      adaptation: false,
      fetch: () => Promise.reject(new Error('no network in tests')),
      ...rest,
      plugins: [layers, ...(rest.plugins ?? [])],
    },
    internals,
  )
  const warnings: Array<{ code: string; message: string; filter?: string }> = []
  const errors: Error[] = []
  engine.on('warning', (w) => void warnings.push(w))
  engine.on('error', (e) => void errors.push(e))
  return { engine, view: view!, canvas, layers: layers.layers, fences, warnings, errors }
}

/** A minimal valid manifest with `layers` (and anything else). */
export function manifest(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ouaf: '1', id, name: id, version: '1.0.0', license: 'CC0-1.0', requires: { plugins: ['test@^1'] }, layers: [{ type: 'test:pass' }], ...extra }
}
