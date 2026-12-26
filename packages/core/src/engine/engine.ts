/**
 * The public engine API (#11): `createEngine`, sources, the filter stack, events, plugins.
 *
 * ```ts
 * const engine = createEngine({ canvas, assetsBaseUrl: '/ouaf/' })
 * await engine.setSource(await CameraSource.start({ facingMode: 'user' }))
 * const crown = await engine.addFilter('/filters/crown/', { size: 1.2 })
 * crown.setParam('style', 'flowers')
 * engine.on('stats', (s) => console.log(s.fps, s.trackingHz))
 * ```
 *
 * One frame (spec §7, §9): new camera frame → submit it to tracking (eager, shared by the stack) → apply the queued
 * param changes of every filter → update every layer with the latest tracking result → render the stages.
 *
 * Sources (#32) come in two regimes (spec §12.1, §12.5):
 * - **live**: a camera, a playing `<video>` (`VideoFileSource`), a canvas the host draws into. Frames are rendered as
 *   they come, with the latest tracking result; random choices are seeded randomly.
 * - **file**: a still image, an `OfflineVideoSource`, frames given with `pushFrame`. Every frame waits for its own
 *   tracking result and for the scripts' answers to the previous one, time is the media time, and the seed is fixed:
 *   every run gives the same images.
 */
import { resolveBuiltin } from '@ouaf/builtins'
import type { Scene } from 'three'
import { createRegistry, extendRegistry, type SpecRegistry, type Stage } from '@ouaf/spec'
import { createFaceFrame, type FaceFrame } from '../face.ts'
import { copyFaceFrame } from '../face-frame-buffer.ts'
import { FrameScheduler, type VideoFrameInfo } from '../scheduler.ts'
import type { VideoSource } from '../video-source.ts'
import { OfflineVideoSource } from '../offline-video.ts'
import { assertReadable, describeImage, isCanvas, isFrameImage, isSecurityError, taintedError, type FrameImage } from '../frame-image.ts'
import { checkSeed, deriveSeed, FILE_SOURCE_SEED, randomSeed, SeededRandom } from '../random.ts'
import type { FitMode } from '../viewport.ts'
import type { Capability, GovernorTuning, PerformanceState } from './governor.ts'
import { BACKEND_STORE_PREFIX, localBackendStore } from './backend-choice.ts'
import type { ResolutionTuning } from './resolution-governor.ts'
import { DrawnAnchors, FaceAnchors } from './anchor-provider.ts'
import { CORE_LOADERS, memorySource, urlSource, type AssetLoader, type FilterSource, type LoaderKind, type PreloadedAssets } from './assets.ts'
import { fetchPackage, isPackageUrl, packageSource } from './package.ts'
import { builtinPlugins } from './builtin.ts'
import { Compositor, type CompositorOptions, type EngineView, type StagePasses } from './compositor.ts'
import { Emitter } from './emitter.ts'
import { messagePayload } from './messages.ts'
import { Outputs, type OutputStreamOptions, type RecordOptions, type Recording, type SnapshotOptions } from './outputs.ts'
import { checkEncodingOptions, type VideoEncodingOptions } from './frame-encoder.ts'
import { IncompatibleSourceError, OuafError, disposedError, type OuafWarningCode } from './errors.ts'
import type { GpuFences } from './gpu-watchdog.ts'
import { FilterInstance, bindingParams, createHandle, loadFilter, type FilterHandle, type FilterLoadEnv } from './filter.ts'
import type { FrameContext, LayerContext, LayerInstance, LayerTypeImpl, MorphFace, ObjectLayer, PassLayer } from './layer-type.ts'
import type { HostedMorph } from './morph-host.ts'
import { FaceShape, SHAPE_STRIDE } from '../anchoring/face-shape.ts'
import { MorphPass } from '../layers/morph/pass.ts'
import { FaceBindingData } from '../bindings/index.ts'
import { ParamStore } from '../params/index.ts'
import { Adaptation } from './adaptation.ts'
import { FaceEvents } from './face-events.ts'
import { runCanvas, runExport, runOffline, runStill, scriptsSettled, type Feed, type FeedHost } from './feeds.ts'
import { GpuGuard } from './gpu-guard.ts'
import { GpuPreparer, type Preparable } from './prepare.ts'
import { startScript, type ScriptEnv } from './script-wiring.ts'
import { FrameStats, HeavyStackCheck, heavyStackMessage } from './stats.ts'
import type {
  EventSourceImpl,
  FaceTrackerImpl,
  TrackingObserver,
  OuafPlugin,
  PluginApi,
  RenderPassImpl,
  SourceImpl,
} from './plugin.ts'
import { TrackingHub } from './tracking.ts'
import type { FrameDataSource } from '../script/frame-data.ts'
import { openSandbox } from '../script/sandbox.ts'

export { CONTEXT_LOSS_WINDOW_MS } from './gpu-guard.ts'
export { REDUCED_ANALYSIS_SCALE } from './adaptation.ts'

/**
 * Version used for compatibility checks (spec §17): the format level this engine implements. Filters declare a
 * range on it (`"engine": "^1"`, the default). Distinct from the package version.
 */
export const ENGINE_VERSION = '1.0.0'

/** Options of `createEngine`. */
export interface EngineOptions {
  /** Canvas the engine renders into (it creates a WebGL2 context on it). Size it with CSS. */
  canvas: HTMLCanvasElement | OffscreenCanvas
  /**
   * Base URL of the engine's self-hosted files: tracking models and wasm, built-in fonts and LUTs. Nothing is fetched
   * from anywhere else (docs/privacy.md). Relative URLs resolve against the page. Built-in resources (`builtin:…`) are
   * the `assets/` folder of `@ouaf/builtins`, served under `<assetsBaseUrl>builtins/` (`builtins/fonts/sans.woff2`).
   * The Draco decoder of the model layer is `<assetsBaseUrl>draco/draco_wasm_wrapper.js` and `draco_decoder.wasm`
   * (from `three/examples/jsm/libs/draco/gltf/`), fetched only when a filter has a Draco-compressed model. The Basis
   * Universal transcoder of KTX2 images is `<assetsBaseUrl>basis/basis_transcoder.js` and `basis_transcoder.wasm`
   * (from `three/examples/jsm/libs/basis/`), fetched only when a filter has a Basis-encoded KTX2 image.
   */
  assetsBaseUrl: string
  /** Maximum number of tracked faces (spec §5.4). Default: 1. */
  maxFaces?: number
  /** Extra plugins, installed after the built-in ones. */
  plugins?: readonly OuafPlugin[]
  /** Install the built-in plugins (face tracker, v1 layer types). Default: true. */
  builtins?: boolean
  /** How the source is fitted into the canvas. Default: `cover`. */
  fit?: FitMode
  /** Internal resolution relative to the source frame size. Default: 1. */
  scale?: number
  /** Fixed internal resolution (set both or neither). */
  width?: number
  height?: number
  /** `fetch` used for filters and assets (tests, custom caching). Default: the global `fetch`. */
  fetch?: typeof fetch
  /**
   * Seed of every random choice (spec §12.5: `f.random()`, `{ pick, by: "random" }`), an integer from 0 to 2³² − 1,
   * e.g. to reproduce a bug seen on a live source. Default: a fixed seed for file sources (image, offline video,
   * `pushFrame`), a random one at each activation for live sources.
   */
  seed?: number
  /** Opens the sandbox of a filter's script (tests). Default: a sandboxed iframe running a Worker (spec §15.1). */
  openSandbox?: (label: string) => ReturnType<typeof openSandbox>
  /**
   * URL of the script sandbox's document, served by the host (`sandboxDocument()` with `SANDBOX_HEADERS`), on another
   * site than its pages. A page with a strict CSP then needs `frame-src` for it instead of `script-src 'unsafe-inline'`;
   * where the browser isolates that site, the sandbox runs in a process of its own, and a script that exhausts its
   * memory crashes that process, not the page (#181; Chrome Android does not isolate it, `SECURITY.md`). Default: a
   * `srcdoc` iframe.
   */
  sandboxUrl?: string
  /**
   * Device adaptation (spec §16): with live sources, drop optional capabilities when face tracking is too slow, and
   * hide the face filters below the 12 Hz floor (`on('performance')`). Default: true. `false` keeps everything on
   * whatever the rate (tests, benchmarks); an object tunes the governor (`DEFAULT_GOVERNOR_TUNING`).
   */
  adaptation?: boolean | Partial<GovernorTuning>
  /**
   * Adaptive rendering resolution (spec §16.5, #34): with a live video source, lower the internal resolution (down to
   * half of the host's `scale` or fixed size) while the engine cannot render every frame, and raise it again once it
   * can (`EngineStats.renderScale`). Default: true, unless `adaptation` is `false`; an object tunes it
   * (`DEFAULT_RESOLUTION_TUNING`). Recordings and output streams keep the resolution they started with.
   */
  adaptiveResolution?: boolean | Partial<ResolutionTuning>
  /**
   * Inference backend of the face tracker (built-in tracker, case-insensitive: `litert` for our LiteRT.js pipeline in
   * a worker, `litert-threads` for the same with wasm threads, only on a cross-origin isolated page, `GPU` or `CPU`
   * for MediaPipe's delegates on the main thread). Default: chosen by measuring them on the
   * first frames of a live source, then cached on the device per engine version (`localStorage`, never transmitted;
   * spec §16.4). Until then LiteRT.js is tried first (MediaPipe GPU with `maxFaces` > 1).
   */
  trackerBackend?: string
}

/** How the engine runs a source (spec §12.1): see `Engine.regime`. */
export type SourceRegime = 'live' | 'file'

/** Options of `engine.setSource`. */
export interface SourceOptions {
  /** Mirror the image (canvas, still image). Default: false. `VideoSource` and `OfflineVideoSource` carry their own. */
  mirror?: boolean
}

/** `engine.on('sourceEnd')`: an `OfflineVideoSource` without `loop` rendered its last frame. */
export interface SourceEndEvent {
  /** Frames rendered in this run. */
  frames: number
  /** Media time of the last frame (s). */
  time: number
}

/** `engine.export()`: the encoding options, and a progress callback. */
export interface ExportOptions extends VideoEncodingOptions {
  /**
   * Copy the clip's audio track (AAC, Opus or FLAC) into the MP4, without decoding or re-encoding it, cut at the end of
   * the video. Default: true. A track that cannot be copied (`clip.audioError`) is left out with a `warning`.
   */
  audio?: boolean
  /** Called after each frame encoded. */
  onProgress?: (progress: ExportProgress) => void
}

/** `ExportOptions.onProgress`: how far an `engine.export` has got. */
export interface ExportProgress {
  /** Frames encoded so far. */
  readonly frame: number
  /** Frames of the clip (`OfflineVideoSource.frameCount`). */
  readonly frames: number
  /** Media time of the last frame encoded (s). */
  readonly time: number
}

/** An export in progress (`engine.export()`). */
export interface VideoExport {
  /**
   * The MP4 (`video/mp4`) once the last frame is encoded. Rejects with `OuafError`: `aborted` (`cancel()`, or another
   * source was set), `disposed`, `unsupported` (no encoder for the codec or the size, the encoder failed); or with the
   * clip's `VideoFileError` when it cannot be decoded.
   */
  readonly done: Promise<Blob>
  /**
   * Stops the export: `done` rejects with `OuafError('aborted')`, and the clip stops being the source. Does nothing
   * once `done` has settled.
   */
  cancel(): void
}

/** `engine.on('stats')`: emitted about once per second while frames are rendered (none while no source plays). */
export interface EngineStats {
  /** Rendered frames per second over the last second. */
  fps: number
  /** Completed tracking results per second (spec §16.1), 0 without face tracking. */
  trackingHz: number
  /** Faces in the latest tracking result. */
  faces: number
  /**
   * Mean time spent in the engine per frame on the main thread (ms): params, layer updates and render submission
   * (GPU time not included). Compare with the frame interval, `1000 / fps`: the frame budget (#34).
   */
  frameMs: number
  /** Longest `frameMs` of a frame over the last second. */
  frameMsMax: number
  /** Mean time per frame spent by a tracker that runs on the main thread (ms; 0 for a tracker in a worker). */
  trackMs: number
  /**
   * Mean time from a frame's submission to its tracking result (ms, `NaN` before the first): what one result costs.
   * The tracking rate is at most `1000 / pipelineMs`; below it, the gap is time spent waiting for frames.
   */
  pipelineMs: number
  /** The tracker's own steps, mean ms per result (`FrameTracker.timings`), when it reports them. */
  trackerTimings: Readonly<Record<string, number>> | undefined
  /** Tracker backend in use, when tracking runs. */
  tracker: string | undefined
  /** Internal resolution (px) the engine renders at. */
  width: number
  height: number
  /**
   * Scale the engine applies to the host's resolution while it cannot render every frame (spec §16.5): 1 at full
   * resolution, down to 0.5. `width` and `height` include it.
   */
  renderScale: number
  /**
   * Share of the live video source's frames that were not rendered over the last measure (0 to 1). `NaN` when the
   * browser does not report presented frames, for other sources, and with `adaptiveResolution` off.
   */
  missedFrames: number
}

/**
 * `engine.on('performance')` (spec §16.3), emitted by the device governor at each change of `state` or `dropped`;
 * `engine.performance` gives the current one.
 */
export interface PerformanceEvent {
  /** `ok`; `degraded`: optional capabilities dropped; `unsupported`: the face filters are hidden (raw camera). */
  state: PerformanceState
  /** Optional capabilities dropped (spec §16.2), in drop order: `blendshapes`, `extraFaces`, `resolution`. */
  dropped: readonly Capability[]
  /** Tracking rate measured (Hz) when the state changed. */
  trackingHz: number
}

/** `engine.on('warning')`: a problem the engine went on after (a throwing listener, a layer or tracker warning…). */
export interface EngineWarning {
  /** What happened: a stable code (#229), to react to a warning without reading its message. */
  code: OuafWarningCode
  /** For people: what happened and what the engine did instead. It may change between versions; the code does not. */
  message: string
  /** Filter concerned, when there is one. */
  filter?: string
}

/** `engine.on('filter:<name>')`: an event emitted by a filter's script (`f.emit`, #26). */
export interface FilterEvent {
  filter: FilterHandle
  data: unknown
}

/**
 * Events of `engine.on(name, listener)`. Listeners are called synchronously, in subscription order; a throwing listener
 * does not stop the others (its error is reported as a `warning`, or with `console.error` for a `warning` listener).
 * `dispose()` removes every listener.
 */
export type EngineEvents = {
  /** Rendering and tracking rates, about once per second while frames are rendered. */
  stats: EngineStats
  /** Something the engine worked around (a filter's script was slow, a resource fell back…). */
  warning: EngineWarning
  /** Asynchronous failures (tracking, a frame that threw). Synchronous API errors are thrown instead. */
  error: Error
  performance: PerformanceEvent
  sourceEnd: SourceEndEvent
} & {
  /**
   * `f.emit(name, data)` from the script of any filter of the stack (spec §12.4), with the filter's handle. The same
   * message reaches `handle.on('filter:<name>', (data) => …)` of that filter.
   */
  [K in `filter:${string}`]: FilterEvent
}

/**
 * A filter to load:
 * - a URL (`string` or `URL`, relative to the page): of a `.ouaf` package when its path ends with `.ouaf`
 *   (`/filters/crown.ouaf`), else of a filter folder or of its `manifest.json` (development, spec §3);
 * - a `.ouaf` package in memory: a `Blob` or `File` (file picker, drop), an `ArrayBuffer` or a `Uint8Array`;
 * - a `FilterSource` (`memorySource`, `urlSource`, `packageSource`, or the host's own).
 *
 * A package served from a URL without the `.ouaf` extension is loaded by fetching it as a `Blob` first, or with
 * `fetchPackage(url)`.
 */
export type FilterInput = string | URL | Blob | ArrayBuffer | Uint8Array | FilterSource

/** A filter of `engine.setFilters`, with the initial values of its params. */
export interface FilterSpec {
  src: FilterInput
  params?: Readonly<Record<string, unknown>>
}

/**
 * What `setSource` accepts: a `VideoSource` (`CameraSource`, `VideoFileSource`) or a playing `<video>` (live), a
 * canvas (`HTMLCanvasElement`, `OffscreenCanvas`, read on every animation frame: live), a still image
 * (`HTMLImageElement`, `ImageBitmap`, `VideoFrame`: file), an `OfflineVideoSource` (file), or the object a source
 * plugin accepts (`SourceImpl.accepts`, e.g. `{ kind: 'rtsp', url }`). Not a string or a number: TypeScript refuses
 * them, and the engine throws `IncompatibleSourceError`.
 */
export type SourceInput = VideoSource | HTMLVideoElement | FrameImage | OfflineVideoSource | object

/**
 * Construction hooks of the engine (#233), for tests: not part of the public API (`@ouaf/core/internal`). Hosts call
 * `createEngine(options)`.
 */
export interface EngineInternals {
  /** Creates the compositor. Default: a `Compositor`, which needs WebGL2; Node tests pass a fake without WebGL. */
  compositor?: (options: CompositorOptions) => EngineView
  /** The GPU context's fences, for the GPU watchdog. Default: the context of the compositor's renderer. */
  gpu?: GpuFences
  /** True while the page is hidden (a GPU context loss is then not blamed on a filter). Default: `document`. */
  hidden?: () => boolean
}

/**
 * The engine: renders a source with a stack of filters on a canvas (`createEngine`; the public API is described in
 * `docs/decisions/engine-architecture.md`).
 */
export class Engine {
  readonly maxFaces: number
  readonly assetsBaseUrl: string
  /** Validation registry, including the vocabulary of installed plugins (for editors and the CLI). */
  readonly registry: SpecRegistry

  // A throwing listener becomes a `warning`, except a throwing `warning` listener: reporting it as a warning would
  // call it again, without end.
  #events = new Emitter<EngineEvents>((error, event) => {
    if (event === 'warning') console.error('[ouaf] A warning listener threw:', error)
    else this.#warn('listener', `An event listener threw: ${String(error)}`)
  })
  #compositor: EngineView
  #outputs = new Outputs()
  /** Anchors of the tracked faces, and of the faces as drawn (spec §5.5). */
  #anchors: FaceAnchors
  #drawnAnchors: DrawnAnchors
  /** Face ids, smoothing, expression and pair events of the tracking results (spec §5.4, §13). */
  #faceEvents: FaceEvents
  #bindingData = new FaceBindingData(createFaceFrame(1))
  #tracking: TrackingHub
  #fetch: typeof fetch
  #plugins = new Map<string, OuafPlugin>()
  #layerTypes = new Map<string, LayerTypeImpl>()
  #loaders = new Map<LoaderKind, AssetLoader>()
  #trackers: FaceTrackerImpl[] = []
  #sources: SourceImpl[] = []
  #observers: TrackingObserver[] = []
  #eventSources: EventSourceImpl[] = []
  #renderPasses: LayerInstance[] = []
  #stack: FilterInstance[] = []
  #handles = new Map<FilterInstance, FilterHandle>()
  #nextKey = 1
  #feed: Feed | undefined
  /** Regime of the current (or last) source; seeds follow it. */
  #regime: SourceRegime = 'live'
  #seedOption: number | undefined
  /** A video source is a camera: frames are timed with the clock, not the media time. */
  #live = false
  /** `pushFrame` calls run one after the other. */
  #pushChain: Promise<void> = Promise.resolve()
  /** Media time of the last frame of a file source (NaN: none yet), to detect a new run (loop, seek back). */
  #lastTime = Number.NaN
  #scratch: OffscreenCanvasRenderingContext2D | null | undefined
  /** What the source loops use of the engine (`feeds.ts`). */
  #feedHost: FeedHost
  #passes: { [S in 'background' | 'face' | 'warp' | 'color']: PassLayer[] } = { background: [], face: [], warp: [], color: [] }
  /** The morph layers of the enabled filters (#50), the shape they sum into, and the pass that draws it. */
  #morphs: HostedMorph[] = []
  #shape: FaceShape
  #morphPass: MorphPass | undefined
  #morphScratch = new Float32Array(SHAPE_STRIDE)
  #morphOpacity = new Float64Array(1)
  #morphFace: MorphFaceState
  /** The faces as drawn when a face is morphed (`FrameContext.drawnFaces`). */
  #drawnFrame: FaceFrame
  #objects: ObjectLayer[] = []
  #frame: { -readonly [K in keyof FrameContext]: FrameContext[K] }
  /** What scripts read their `frame.faces` from (spec §12.4). */
  #scriptData: FrameDataSource
  /** Overrides how a script's sandbox is opened (tests). */
  #openSandbox: typeof openSandbox
  #lastNow = -1
  /** Main-thread time per frame, over windows of a second (`stats`), and the heavy-stack warning (#34). */
  #stats = new FrameStats()
  #heavy = new HeavyStackCheck()
  /** Main-thread time of the tracker call of the frame being drawn (ms). */
  #frameTrackMs = 0
  /** Device adaptation (spec §16): the tracking needs, the governor, the adaptive resolution. */
  #adaptation: Adaptation
  #disposed = false
  /** Author shaders and the GPU: the watchdog, context losses (spec §11, §15.5). */
  #gpu: GpuGuard<FilterInstance>
  /** Compiles and uploads what the layers draw before their filter joins the stack (#271). */
  #preparer: GpuPreparer
  /** What the engine draws itself and has prepared: the compositor's copy, the morph pass. */
  #prepared = new WeakSet<object>()
  /** Counts the changes of source: a `setSource` that awaits gives up when another change came meanwhile. */
  #sourceRequest = 0
  #onContextLost = (event: Event) => this.#contextLostHandler(event)
  #onContextRestored = () => this.#contextRestoredHandler()

  /** `internals`: test hooks (`EngineInternals`); hosts use `createEngine(options)`. */
  constructor(options: EngineOptions, internals: EngineInternals = {}) {
    const maxFaces = options.maxFaces ?? 1
    if (!Number.isInteger(maxFaces) || maxFaces < 1 || maxFaces > 16) throw new RangeError(`maxFaces must be an integer from 1 to 16, got ${maxFaces}`)
    this.maxFaces = maxFaces
    this.assetsBaseUrl = new URL(options.assetsBaseUrl.endsWith('/') ? options.assetsBaseUrl : `${options.assetsBaseUrl}/`, globalThis.location?.href).href
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init))
    this.#seedOption = options.seed === undefined ? undefined : checkSeed(options.seed)
    this.registry = createRegistry()
    const compositorOptions: CompositorOptions = { canvas: options.canvas, fit: options.fit, scale: options.scale, width: options.width, height: options.height }
    this.#compositor = internals.compositor ? internals.compositor(compositorOptions) : new Compositor(compositorOptions)
    this.#compositor.capture = this.#outputs
    this.#gpu = new GpuGuard<FilterInstance>({
      gl: internals.gpu ?? (this.#compositor.renderer.getContext() as unknown as GpuFences),
      stack: () => this.#stack,
      disable: () => {
        this.#stackChanged()
        void this.#updateTracking()
      },
      warn: (code, message) => this.#warn(code, message),
      error: (error) => this.#error(error),
      ...(internals.hidden ? { hidden: internals.hidden } : {}),
    })
    this.#preparer = new GpuPreparer({ renderer: this.#compositor.renderer, lost: () => this.#gpu.lost })
    this.#anchors = new FaceAnchors(createFaceFrame(1), this.#compositor.camera)
    this.#faceEvents = new FaceEvents(maxFaces, this.#bindingData)
    this.#shape = new FaceShape(maxFaces)
    this.#drawnAnchors = new DrawnAnchors(this.#anchors, this.#shape)
    this.#drawnFrame = createFaceFrame(maxFaces)
    this.#morphFace = new MorphFaceState(this.#shape, this.#drawnFaces)
    for (const loader of CORE_LOADERS) for (const kind of loader.kinds) this.#loaders.set(kind, loader)

    for (const plugin of options.builtins === false ? [] : builtinPlugins()) this.use(plugin)
    for (const plugin of options.plugins ?? []) this.use(plugin)

    const impl = this.#trackers.at(-1)
    this.#tracking = new TrackingHub({
      impl,
      env: {
        assetsBaseUrl: this.assetsBaseUrl,
        warn: (message, _cause, code) => this.#warn(code ?? 'tracker', message),
        ...(options.trackerBackend ? { backend: options.trackerBackend } : {}),
        // The measured backend choice stays on the device (spec §16.4, §15).
        store: localBackendStore(`${BACKEND_STORE_PREFIX}${ENGINE_VERSION}:${impl?.id ?? 'none'}`),
      },
      maxFaces,
      observers: this.#observers,
      onError: (error) => this.#error(error),
    })
    // GPU context loss (spec §11, §15.5). three.js listens too: it stops drawing while lost and rebuilds its GPU
    // resources on restore.
    options.canvas.addEventListener('webglcontextlost', this.#onContextLost as EventListener)
    options.canvas.addEventListener('webglcontextrestored', this.#onContextRestored)
    this.#frame = {
      time: 0,
      now: 0,
      dt: 0,
      faces: this.#tracking.faces,
      anchors: this.#drawnAnchors,
      trackedAnchors: this.#anchors,
      drawnFaces: this.#tracking.faces,
      drawnMesh: (face) => (this.#shape.morphed(face) ? this.#shape.drawn(face) : undefined),
      width: this.#compositor.width,
      height: this.#compositor.height,
      mirrored: false,
    }
    const engine = this
    this.#scriptData = {
      get faces() {
        return engine.#drawnFaces
      },
      get trackedFaces() {
        return engine.#frame.faces
      },
      anchors: this.#drawnAnchors,
      bindingData: this.#bindingData,
      camera: this.#compositor.camera,
      get videoToClip() {
        return engine.#compositor.videoToClip
      },
      // The rendered image is what is displayed (the host keeps its aspect ratio), cover crop included.
      get aspect() {
        const c = engine.#compositor
        return c.width > 0 && c.height > 0 ? c.width / c.height : 1
      },
    }
    const sandboxUrl = options.sandboxUrl
    this.#openSandbox = options.openSandbox ?? ((label) => openSandbox(label, sandboxUrl === undefined ? {} : { url: sandboxUrl }))
    this.#adaptation = new Adaptation({
      adaptation: options.adaptation,
      adaptiveResolution: options.adaptiveResolution,
      maxFaces,
      tracking: this.#tracking,
      stack: () => this.#stack,
      stackChanged: () => this.#stackChanged(),
      performance: (event) => {
        if (this.#events.has('performance')) this.#events.emit('performance', event)
      },
      setRenderScale: (scale) => this.#compositor.setRenderScale(scale),
      error: (error) => this.#error(error),
    })
    this.#feedHost = {
      get feed() {
        return engine.#feed
      },
      get disposed() {
        return engine.#disposed
      },
      tracking: this.#tracking,
      view: this.#compositor,
      outputs: this.#outputs,
      draw: (time, now, start) => this.#draw(time, now, start),
      trackedIn: (ms) => void (this.#frameTrackMs = ms),
      fileFrame: (feed, image, time) => this.#fileFrame(feed, image, time),
      scriptsSettled: () => scriptsSettled(this.#stack),
      failed: (feed, error) => this.#sourceFailed(feed, error),
      ended: (frames, time) => {
        if (this.#events.has('sourceEnd')) this.#events.emit('sourceEnd', { frames, time })
      },
      clearSource: () => this.clearSource(),
      scratch: () => this.#scratchContext(),
      warn: (code, message) => this.#warn(code, message),
    }
  }

  /**
   * Device adaptation now (spec §16): `ok`, `degraded` (optional capabilities dropped) or `unsupported` (face
   * filters hidden), as last reported by `on('performance')`, with the current tracking rate.
   */
  get performance(): PerformanceEvent {
    return this.#adaptation.performance
  }

  get disposed(): boolean {
    return this.#disposed
  }

  /** The GPU context is lost: nothing is drawn until the browser restores it. */
  get contextLost(): boolean {
    return this.#gpu.lost
  }

  /** The canvas rendered into. */
  get canvas(): HTMLCanvasElement | OffscreenCanvas {
    return this.#compositor.renderer.domElement
  }

  /** The filter stack, in order. */
  get filters(): readonly FilterHandle[] {
    return this.#stack.map((f) => this.#handles.get(f)!)
  }

  /** Installed plugins (name → version), built-ins included. */
  get plugins(): ReadonlyMap<string, string> {
    return new Map([...this.#plugins].map(([name, p]) => [name, p.version]))
  }

  /**
   * Subscribes to an engine event (see `EngineEvents`): `stats`, `warning`, `error`, `performance`, `sourceEnd`,
   * `filter:<name>`. Returns a function that unsubscribes. After `dispose()` it does nothing (no event fires any more).
   */
  on<K extends keyof EngineEvents & string>(event: K, listener: (payload: EngineEvents[K]) => void): () => void {
    if (this.#disposed) return () => {}
    return this.#events.on(event, listener)
  }

  /** Unsubscribes a listener given to `on`. */
  off<K extends keyof EngineEvents & string>(event: K, listener: (payload: EngineEvents[K]) => void): void {
    this.#events.off(event, listener)
  }

  /**
   * Installs a plugin (spec §14): merges its vocabulary into validation and registers its implementations. Throws
   * `OuafError('plugin-conflict')` when the plugin is already installed or redefines existing vocabulary. Install
   * plugins before adding the filters that need them; trackers must be installed at creation (`options.plugins`).
   */
  use(plugin: OuafPlugin): this {
    this.#assertAlive()
    if (!/^[a-z0-9][a-z0-9-]*$/.test(plugin.name)) throw new OuafError('plugin-conflict', `Invalid plugin name "${plugin.name}".`)
    if (this.#plugins.has(plugin.name)) throw new OuafError('plugin-conflict', `Plugin "${plugin.name}" is already installed.`)
    try {
      extendRegistry(this.registry, { plugin: plugin.name, version: plugin.version, ...plugin.vocabulary }, { official: plugin.official ?? false })
    } catch (cause) {
      throw new OuafError('plugin-conflict', cause instanceof Error ? cause.message : String(cause), { cause })
    }
    const conflict = (what: string, name: string) => new OuafError('plugin-conflict', `Plugin "${plugin.name}" registers ${what} "${name}", which is already registered.`)
    const pendingPasses: RenderPassImpl[] = []
    const api: PluginApi = {
      engineVersion: ENGINE_VERSION,
      registerLayerType: (impl) => {
        if (this.#layerTypes.has(impl.type)) throw conflict('layer type', impl.type)
        if (!this.registry.layers.has(impl.type)) {
          throw new OuafError('plugin-conflict', `Plugin "${plugin.name}" implements layer type "${impl.type}" without declaring it in its vocabulary.`)
        }
        this.#layerTypes.set(impl.type, impl)
      },
      registerTracker: (impl) => {
        if (this.#tracking) throw new OuafError('plugin-conflict', `Plugin "${plugin.name}": trackers must be installed when the engine is created (options.plugins).`)
        this.#trackers.push(impl) // the last one installed wins: a host plugin replaces the built-in tracker
      },
      registerAssetLoader: (loader) => {
        for (const kind of loader.kinds) this.#loaders.set(kind, loader) // later plugins override (e.g. KTX2-aware images)
      },
      registerSource: (impl) => void this.#sources.unshift(impl), // newest first
      registerTrackingObserver: (observer) => void this.#observers.push(observer),
      registerRenderPass: (impl) => void pendingPasses.push(impl),
      registerEventSource: (impl) => void this.#eventSources.push(impl),
    }
    plugin.setup?.(api)
    this.#plugins.set(plugin.name, plugin)
    for (const impl of pendingPasses) void this.#createRenderPass(impl)
    return this
  }

  /**
   * Regime of the current source (spec §12.1): `live` (camera, playing video, canvas: frames are rendered as they
   * come) or `file` (still image, offline video, `pushFrame`: each frame waits for its tracking and for the scripts'
   * answers, seeds are fixed).
   */
  get regime(): SourceRegime {
    return this.#regime
  }

  /**
   * Faces of the last frame drawn: those its face layers were drawn for. A face the tracker just lost is not counted,
   * even while its id survives the grace delay of `faceLeave` (spec §5.4). 0 before the first frame.
   */
  get faceCount(): number {
    return this.#drawnFaces.count
  }

  /**
   * Sets the image source (see `SourceInput`). The engine renders and tracks every new frame of it. A source passed
   * by the host stays the host's: the engine does not dispose it (not even in `dispose()`: stop a `CameraSource`
   * yourself), and a still image or canvas must stay readable while it is the source. A source that a source plugin
   * creates is the engine's: it is disposed when it stops being the source. Throws `IncompatibleSourceError`:
   * unsupported input, disposed source, the engine's own canvas, an image without pixels, a tainted (cross-origin)
   * image or canvas. The last call wins: a call still loading its source when `setSource`, `clearSource` or a
   * `pushFrame` comes resolves without becoming the source.
   */
  async setSource(input: SourceInput, options: SourceOptions = {}): Promise<void> {
    this.#assertAlive()
    const request = ++this.#sourceRequest
    if (input instanceof OfflineVideoSource) {
      if (input.disposed) throw new IncompatibleSourceError('The offline video source has been disposed.')
      this.#begin({ kind: 'offline', source: input }, 'file', undefined, input.mirrored)
      input.restart()
      void runOffline(this.#feedHost, this.#feed!, input)
      return
    }
    if (isFrameImage(input)) {
      const image = await this.#checkImage(input, true)
      this.#assertAlive()
      if (request !== this.#sourceRequest) return
      if (isCanvas(image)) {
        const feed = { kind: 'canvas' as const, canvas: image, raf: 0 }
        this.#begin(feed, 'live', image, options.mirror ?? false)
        runCanvas(this.#feedHost, feed)
      } else {
        const feed = { kind: 'still' as const, image, raf: 0 }
        this.#begin(feed, 'file', image, options.mirror ?? false)
        void runStill(this.#feedHost, feed)
      }
      return
    }
    let source: VideoSource | undefined
    let owned = false
    if (isVideoSource(input)) source = input
    else if (typeof HTMLVideoElement !== 'undefined' && input instanceof HTMLVideoElement) source = videoElementSource(input)
    else {
      const impl = this.#sources.find((s) => s.accepts(input))
      if (!impl) {
        throw new IncompatibleSourceError(
          `Unsupported source: ${describeSource(input)}. Pass a VideoSource (CameraSource, VideoFileSource), a <video>, a canvas, an image (HTMLImageElement, ImageBitmap, VideoFrame) or an OfflineVideoSource.`,
        )
      }
      source = await impl.create(input)
      owned = true
      if (this.#disposed) {
        source.dispose()
        throw disposedError('The engine')
      }
      if (request !== this.#sourceRequest) {
        source.dispose()
        return
      }
    }
    if (source.disposed) throw new IncompatibleSourceError('The source has been disposed.')
    const scheduler = new FrameScheduler(source.video, (frame) => this.#onVideoFrame(frame), { onError: (e) => this.#error(e) })
    this.#begin({ kind: 'video', source, scheduler, owned }, 'live', source.video, source.mirrored)
    this.#live = typeof MediaStream !== 'undefined' && source.video.srcObject instanceof MediaStream
    scheduler.start()
  }

  /** Stops rendering the current source (the canvas keeps its last image). */
  clearSource(): void {
    this.#stopFeed()
    this.#compositor.setSource(undefined, false)
  }

  /**
   * Renders one frame given by the host at media time `time` (s): the file regime (spec §12.1), for frames the host
   * produces itself (its own decoder, a canvas animation rendered offline). The frame is tracked, then rendered; the
   * promise resolves once it is drawn, and the host may then close or reuse it. Calls are processed in order; a time
   * earlier than the previous one starts a new run (faces are tracked afresh). The first call replaces the current
   * source. Rejects with `IncompatibleSourceError` (the engine's own canvas, no pixels, tainted) or `RangeError`.
   */
  pushFrame(frame: FrameImage, time: number): Promise<void> {
    this.#assertAlive()
    if (!isFrameImage(frame)) return Promise.reject(new IncompatibleSourceError(`pushFrame needs a canvas, an image, an ImageBitmap or a VideoFrame, got ${describeSource(frame)}.`))
    if (!Number.isFinite(time)) return Promise.reject(new RangeError(`time must be a finite number of seconds, got ${time}`))
    const run = this.#pushChain.then(async () => {
      this.#assertAlive()
      const image = await this.#checkImage(frame, false)
      if (this.#feed?.kind !== 'push') {
        this.#begin({ kind: 'push' }, 'file', undefined, false)
      }
      await this.#fileFrame(this.#feed!, image, time)
    })
    this.#pushChain = run.catch(() => {})
    return run
  }

  /**
   * A photo of the next rendered frame (#33), as the user sees it (mirroring included) without the overlay layers
   * marked `excludeFromCapture`, at the internal render size. PNG by default. Resolves once a frame is rendered: not
   * while there is no source or a video is paused. Rejects if the engine is disposed first.
   */
  snapshot(options?: SnapshotOptions): Promise<Blob> {
    this.#assertAlive()
    return this.#outputs.snapshot(options)
  }

  /**
   * Records the output in real time (#33, #137), like `snapshot` (excluded overlays left out). Without `audio` or
   * `mimeType`, where the browser has WebCodecs: an MP4 (H.264, else VP9) with its duration and index, so it plays and
   * seeks at once. With `audio` (tracks the host opened), a `mimeType`, or without WebCodecs: `MediaRecorder`, H.264
   * MP4 where it can, else WebM (`RECORDING_TYPES`). Stop it with `recording.stop()`, which resolves with the video.
   * Throws `OuafError` (`unsupported`) when neither can record, or for a type the browser cannot record. For a file
   * source rendered frame by frame, see `export`.
   */
  record(options?: RecordOptions): Recording {
    this.#assertAlive()
    return this.#outputs.record(options)
  }

  /**
   * Exports `clip` with the filters applied, frame by frame (#137): the clip becomes the source and every one of its
   * frames is rendered in the file regime (spec §12.1, §12.5), then encoded at its own media time with WebCodecs
   * (H.264, else VP9) into an MP4 that has the clip's frame count and duration, whatever the device speed. It runs as
   * fast as the device can track, render and encode; the clip's `rate` and `loop` do not apply. The output is what
   * `snapshot` gives (excluded overlays left out), at the render size rounded down to even numbers, with the clip's
   * audio copied as it is (`audio`; filters do not change the sound). Once done, the clip
   * stays the source, on its last frame (`sourceEnd` is emitted). Throws `IncompatibleSourceError` (not an
   * `OfflineVideoSource`, disposed) or `RangeError` (an invalid option); later errors reject `done`.
   */
  export(clip: OfflineVideoSource, options: ExportOptions = {}): VideoExport {
    this.#assertAlive()
    if (!(clip instanceof OfflineVideoSource)) throw new IncompatibleSourceError(`export needs an OfflineVideoSource, got ${describeSource(clip)}.`)
    if (clip.disposed) throw new IncompatibleSourceError('The offline video source has been disposed.')
    checkEncodingOptions(options)
    const feed: Feed = { kind: 'offline', source: clip }
    this.#begin(feed, 'file', undefined, clip.mirrored)
    clip.restart()
    let cancelled = false
    let settled = false
    const done = runExport(this.#feedHost, feed, clip, options, () => cancelled).finally(() => (settled = true))
    return {
      done,
      cancel: () => {
        // After the end, the clip stays the source: nothing to stop.
        if (cancelled || settled || this.#feed !== feed) return
        cancelled = true
        this.clearSource()
      },
    }
  }

  /**
   * A live `MediaStream` of the output (#33), like `snapshot` (excluded overlays left out), e.g. for a video call
   * (WebRTC) or a `<video>`. Each call gives a new stream with one video track; the copy into it stops once every
   * stream's track is stopped (`track.stop()`). The tracks end when the engine is disposed.
   */
  outputStream(options?: OutputStreamOptions): MediaStream {
    this.#assertAlive()
    return this.#outputs.outputStream(options)
  }

  /**
   * Loads a filter and adds it on top of the stack. Rejects with `InvalidManifestError`, `IncompatibleEngineError`,
   * `MissingPluginError`, `AssetError`, `InvalidParamError` (initial params): the stack is then unchanged.
   */
  async addFilter(src: FilterInput, params?: Readonly<Record<string, unknown>>): Promise<FilterHandle> {
    this.#assertAlive()
    const filter = await this.#load(src, params)
    if (this.#disposed) {
      filter.dispose()
      throw disposedError('The engine')
    }
    filter.lastAuthorDraw = filter.authorShader ? performance.now() : -Infinity
    this.#stack.push(filter)
    this.#handles.set(filter, this.#handleFor(filter))
    this.#stackChanged()
    this.#startScript(filter)
    await this.#updateTracking()
    return this.#handles.get(filter)!
  }

  /**
   * Replaces the whole stack. All filters are loaded first, in parallel; the old stack keeps rendering until they all
   * are, then they swap in one frame (no empty frame). On failure the old stack is kept and the error is thrown.
   */
  async setFilters(list: ReadonlyArray<FilterInput | FilterSpec>): Promise<FilterHandle[]> {
    this.#assertAlive()
    const specs = list.map((item) => (isFilterSpec(item) ? item : { src: item }))
    const settled = await Promise.allSettled(specs.map((s) => this.#load(s.src, s.params)))
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    const loaded = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    if (failed || this.#disposed) {
      for (const f of loaded) f.dispose()
      throw failed ? failed.reason : disposedError('The engine')
    }
    const old = this.#stack
    for (const f of loaded) if (f.authorShader) f.lastAuthorDraw = performance.now()
    this.#stack = loaded
    for (const f of loaded) this.#handles.set(f, this.#handleFor(f))
    this.#stackChanged()
    for (const f of old) this.#disposeFilter(f)
    for (const f of loaded) this.#startScript(f)
    await this.#updateTracking()
    return this.filters.slice()
  }

  /**
   * Sends a message to the scripts of every filter of the stack (disabled ones included), received as the
   * `message:<name>` event (spec §13) by the scripts that list it in `script.on`; `handle.send` targets one filter.
   * `name`: a letter, then letters, digits, `_` or `-`. `data` must be structured-cloneable: it is copied now, so
   * changing it afterwards changes nothing. Delivered with the next frame sent to each script, after the events
   * queued before it; a disabled filter keeps a bounded queue (the last message of each name, spec §12.7). Throws
   * `OuafError('invalid-message')` (bad name, data that cannot be cloned) or `OuafError('disposed')`.
   */
  send(name: string, data?: unknown): void {
    this.#assertAlive()
    const payload = messagePayload(name, data)
    for (const filter of this.#stack) filter.host?.queue({ name: `message:${name}`, payload })
  }

  /**
   * Stops everything and frees what the engine holds: the source feed (and a source a plugin created; a source the
   * host passed stays the host's), every filter (layers, assets, GPU resources, script sandbox and Worker), the
   * render passes, the face tracker, the outputs (recordings stop, output streams end, pending snapshots reject), the
   * GPU context of the canvas (lost for good: use a new canvas for a new engine) and every listener. Pending `addFilter`, `setFilters`, `setSource` and `pushFrame` calls reject with
   * `OuafError('disposed')`, as does every later call but `dispose` itself, which is idempotent.
   */
  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#preparer.dispose()
    this.#gpu.dispose()
    this.#stopFeed()
    for (const f of this.#stack) this.#disposeFilter(f)
    this.#stack = []
    this.#handles.clear()
    for (const p of this.#renderPasses) p.dispose()
    this.#renderPasses = []
    this.#morphs.length = 0
    this.#morphPass?.dispose()
    this.#objects.length = 0
    for (const key of ['background', 'face', 'warp', 'color'] as const) this.#passes[key].length = 0
    this.#tracking.dispose()
    this.#outputs.dispose()
    this.#scratch = undefined
    const renderer = this.#compositor.renderer
    const canvas = renderer.domElement as EventTarget
    canvas.removeEventListener('webglcontextlost', this.#onContextLost as EventListener)
    canvas.removeEventListener('webglcontextrestored', this.#onContextRestored)
    this.#compositor.dispose()
    // Browsers keep a canvas's context (and its GPU memory) alive while the canvas lives, and cap live contexts.
    try {
      renderer.forceContextLoss()
    } catch {
      // Already lost, or no WEBGL_lose_context: nothing more to free.
    }
    this.#events.clear()
  }

  // ---------------------------------------------------------------------------------------------

  /** Starts `feed` as the new source: stops the previous one, forgets its faces, reseeds the filters. */
  #begin(feed: Feed, regime: SourceRegime, image: FrameImage | HTMLVideoElement | undefined, mirrored: boolean): void {
    this.#stopFeed()
    this.#feed = feed
    this.#regime = regime
    this.#live = false
    this.#lastNow = -1
    this.#lastTime = Number.NaN
    // A new stats window: the first `stats` of this source does not average in the previous one.
    this.#stats.reset()
    this.#resetFaces()
    // A new source starts with every capability on (spec §16.3: judged again over its first seconds), and at full
    // resolution (§16.5).
    this.#adaptation.reset()
    this.#adaptation.resetResolution()
    for (const f of this.#stack) f.reseed(this.#filterSeed(f.manifest.id))
    this.#compositor.setSource(image, mirrored)
  }

  #stopFeed(): void {
    // A `setSource` still loading its source no longer applies.
    this.#sourceRequest++
    const feed = this.#feed
    this.#feed = undefined
    if (!feed) return
    if (feed.kind === 'video') {
      feed.scheduler.dispose()
      if (feed.owned) feed.source.dispose()
    } else if (feed.kind === 'canvas' || feed.kind === 'still') cancelAnimationFrame(feed.raf)
    else if (feed.kind === 'offline') feed.source.restart() // frees the decoder; the next run starts from frame 0
  }

  /** Faces of the previous source are forgotten: new ids, no smoothing across sources. */
  #resetFaces(): void {
    this.#tracking.clear()
    this.#faceEvents.reset(this.#stack)
    // A new source or a new run (seek back, loop): the layers forget what they kept from earlier frames (spec §12.5).
    for (const filter of this.#stack) for (const layer of filter.layers) layer.instance.reset?.()
  }

  /** Seed of a filter activation (spec §12.5). */
  #filterSeed(filterId: string): number {
    if (this.#seedOption !== undefined) return deriveSeed(this.#seedOption, filterId)
    if (this.#regime === 'file') return deriveSeed(FILE_SOURCE_SEED, filterId)
    return randomSeed()
  }

  /**
   * Checks an image the engine will read (spec: explicit errors): not the engine's own canvas, has pixels, not
   * tainted. An `<img>` still loading is awaited when `decode` is set.
   */
  async #checkImage(image: FrameImage, decode: boolean): Promise<FrameImage> {
    if (image === this.#compositor.renderer.domElement) {
      throw new IncompatibleSourceError('The source is the canvas the engine renders into: it cannot read its own output. Draw into another canvas.')
    }
    if (decode && typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement && !(image.complete && image.naturalWidth > 0)) {
      try {
        await image.decode()
      } catch (cause) {
        throw new IncompatibleSourceError(`The image ${image.currentSrc || image.src || ''} could not be loaded or decoded.`, { cause })
      }
    }
    assertReadable(image, () => this.#scratchContext())
    return image
  }

  #scratchContext(): OffscreenCanvasRenderingContext2D | undefined {
    if (this.#scratch === undefined) {
      this.#scratch = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    }
    return this.#scratch ?? undefined
  }

  /** A new frame of a video source (live regime). */
  #onVideoFrame(info: VideoFrameInfo): void {
    const feed = this.#feed
    if (this.#disposed || feed?.kind !== 'video') return
    // The frame's time (s): the media time for files (deterministic, spec §12.5); for a live source the clock, since
    // browsers do not always advance a camera's media time (Firefox reports 0 for every frame).
    const time = this.#live ? info.now / 1000 : info.mediaTime
    const start = performance.now()
    this.#tracking.submit(feed.source.video, info.now, time)
    const tracked = performance.now()
    this.#frameTrackMs = tracked - start
    this.#compositor.beginFrame()
    this.#draw(time, info.now, tracked)
    if (this.#disposed) return
    // Adaptive rendering resolution (spec §16.5): back to full resolution when nothing but the raw video is drawn,
    // paused while an output records (a recording keeps its size) or the context is lost.
    const drawing = this.#renderPasses.length > 0 || this.#stack.some((f) => f.active)
    this.#adaptation.frame(info, drawing, this.#gpu.lost || this.#outputs.active)
  }

  /**
   * One frame of a file source: waits for the tracker, tracks this very frame, waits for the scripts' answers to the
   * previous frame, then renders it (spec §12.1). A time
   * earlier than the previous frame's starts a new run: faces and the tracker's temporal state are reset, and seeds
   * restart, so that every run gives the same images (spec §12.5).
   */
  async #fileFrame(feed: Feed, image: FrameImage, time: number): Promise<void> {
    const tracking = this.#tracking
    const newRun = !(time >= this.#lastTime)
    this.#lastTime = time
    if (newRun) {
      if (this.#lastNow >= 0) {
        this.#resetFaces()
        for (const f of this.#stack) f.reseed(this.#filterSeed(f.manifest.id))
      }
      this.#lastNow = -1
      await tracking.resetTracker()
    } else {
      const starting = tracking.starting
      if (starting) await starting.catch(() => {})
    }
    if (this.#feed !== feed || this.#disposed) return
    const now = time * 1000
    this.#compositor.setFrame(image)
    this.#compositor.beginFrame()
    // The scripts answer the previous frame while this one is tracked.
    const scripts = scriptsSettled(this.#stack)
    if (tracking.active) {
      await tracking.track(image, now, time)
      if (this.#feed !== feed || this.#disposed) return
    }
    if (scripts) {
      await scripts
      if (this.#feed !== feed || this.#disposed) return
    }
    try {
      this.#draw(time, now, performance.now())
    } catch (error) {
      if (isSecurityError(error)) throw taintedError(describeImage(image), error)
      throw error
    }
  }

  /** The source cannot be read any more (tainted canvas, decoding error): reported, and the source is cleared. */
  #sourceFailed(feed: Feed, error: unknown): void {
    if (this.#feed !== feed) return
    const what = feed.kind === 'canvas' ? describeImage(feed.canvas) : feed.kind === 'still' ? describeImage(feed.image) : 'source'
    this.#error(isSecurityError(error) ? taintedError(what, error) : error)
    if (error instanceof IncompatibleSourceError || isSecurityError(error) || feed.kind === 'offline') this.clearSource()
  }

  /** Params, tracking data, layer updates and rendering of one frame at media time `time`. */
  #draw(time: number, now: number, start: number): void {
    const compositor = this.#compositor
    for (let i = 0; i < this.#stack.length; i++) {
      const filter = this.#stack[i]!
      // Media time drives transitions: deterministic with file sources (spec §12.5); a loop counts as no time.
      filter.params.beginFrame(time * 1000)
    }

    const faces = this.#faceEvents.faces(this.#tracking, time, this.#stack)
    this.#anchors.setFrame(faces, this.#faceEvents.identity.ids, compositor.mirrored)
    const data = this.#bindingData
    data.faces = faces
    data.time = time
    data.mirrored = compositor.mirrored
    data.videoToClip = compositor.videoToClip
    const frame = this.#frame
    frame.dt = this.#lastNow < 0 ? 0 : Math.max(0, now - this.#lastNow)
    frame.now = now
    frame.time = time
    frame.faces = faces
    frame.width = compositor.width
    frame.height = compositor.height
    frame.mirrored = compositor.mirrored
    this.#lastNow = now

    // The drawn faces are the tracked ones until the morphs move them (spec §5.5). Pair contacts read the tracked faces.
    this.#drawnFaces = faces
    frame.drawnFaces = faces
    this.#shape.begin(faces, compositor.mirrored)
    this.#faceEvents.detectPairs(faces, time, this.#stack, this.#anchors, compositor)
    for (let i = 0; i < this.#stack.length; i++) {
      const filter = this.#stack[i]!
      if (!filter.script) continue
      // The script's values and animations follow the media time; its answers apply from this frame (spec §12.1).
      filter.script.overrides.clock.advance(time)
      filter.script.overrides.idOf = this.#idOf
      filter.host?.beginFrame()
    }

    for (let i = 0; i < this.#stack.length; i++) {
      const filter = this.#stack[i]!
      const layers = filter.layers
      if (!filter.active) {
        // Disabled or hidden: its videos stop playing until it is drawn again.
        if (filter.layersRunning) for (let l = 0; l < layers.length; l++) layers[l]!.instance.suspend?.()
        filter.layersRunning = false
        continue
      }
      filter.layersRunning = true
    }
    // The morphs first: the other layers are placed on the faces they draw (spec §5.5).
    if (this.#morphs.length > 0) this.#sumMorphs(frame)
    for (let i = 0; i < this.#stack.length; i++) {
      const filter = this.#stack[i]!
      if (!filter.active) continue
      const layers = filter.layers
      for (let l = 0; l < layers.length; l++) {
        const instance = layers[l]!.instance
        if (instance.kind !== 'morph') instance.update(frame)
      }
    }
    for (let i = 0; i < this.#renderPasses.length; i++) this.#renderPasses[i]!.update(frame)

    if (this.#gpu.lost) return
    this.#gpu.markDraws(start)
    compositor.render(this.#passes as StagePasses)
    this.#gpu.submitted(start)
    // Then the frame goes to the scripts that are not busy with a previous one (spec §12.7).
    for (let i = 0; i < this.#stack.length; i++) {
      const filter = this.#stack[i]!
      if (filter.active) filter.host?.endFrame(time, this.#scriptData)
    }
    const end = performance.now()
    this.#recordStats(end, end - start, faces.count)
    if (this.#regime === 'live') this.#adaptation.govern(now, this.#stats.frameMs)
  }

  /** GPU context lost (spec §11, §15.5): the filters whose shaders were drawing are disabled (`GpuGuard`). */
  #contextLostHandler(event: Event): void {
    event.preventDefault() // allows the browser to restore the context
    this.#gpu.contextLost()
  }

  #contextRestoredHandler(): void {
    this.#gpu.contextRestored()
  }

  #recordStats(now: number, ms: number, faces: number): void {
    const window = this.#stats.record(now, ms, this.#frameTrackMs)
    this.#frameTrackMs = 0
    if (!window) return
    if (this.#events.has('stats')) {
      this.#events.emit('stats', {
        fps: window.fps,
        trackingHz: this.#tracking.rateHz,
        faces,
        frameMs: window.frameMs,
        frameMsMax: window.frameMsMax,
        trackMs: window.trackMs,
        pipelineMs: this.#tracking.pipelineMs,
        trackerTimings: this.#tracking.timings ? { ...this.#tracking.timings } : undefined,
        tracker: this.#tracking.description,
        width: this.#compositor.width,
        height: this.#compositor.height,
        renderScale: this.#compositor.renderScale,
        missedFrames: this.#feed?.kind === 'video' ? this.#adaptation.missedFrames : Number.NaN,
      })
    }
    // Frame budget (#34): once per stack change, when the engine's own work leaves too little of the frame interval.
    if (this.#heavy.check(window.frameMs, window.fps)) {
      const ids = this.#stack.filter((f) => f.active).map((f) => f.manifest.id)
      this.#warn('heavy-stack', heavyStackMessage(ids, window.frameMs, window.fps))
    }
  }

  /** Loads a filter, then prepares its layers on the GPU: it is ready to be drawn when it joins the stack. */
  async #load(src: FilterInput, params: Readonly<Record<string, unknown>> | undefined): Promise<FilterInstance> {
    const filter = await loadFilter(this.#nextKey++, await filterSource(src, this.#fetch), params, this.#loadEnv())
    await this.#prepare(filter)
    return filter
  }

  /**
   * Compiles the programs and uploads the textures of a loaded filter's layers (#271, `prepare.ts`), one step per
   * task, so that neither its first frame nor the first showing of a hidden layer does. What cannot be prepared is
   * reported as a warning and left to the frame that first draws it.
   */
  async #prepare(filter: FilterInstance): Promise<void> {
    if (this.#disposed) return
    const id = filter.manifest.id
    const work: Promise<void>[] = []
    // What the engine draws for the filter: the copy that ends a frame with passes, the morphs of the stack.
    work.push(this.#prepareOnce(this.#compositor, `Filter "${id}": the engine's final copy`))
    if (filter.layers.some((l) => l.morph)) {
      work.push(this.#prepareOnce((this.#morphPass ??= new MorphPass(this.maxFaces, this.#compositor)), `Filter "${id}": the morph pass`))
    }
    filter.layers.forEach((l, i) => {
      work.push(this.#prepareLayer(l.instance, `Filter "${id}": layer ${l.decl.id ? `"${l.decl.id}"` : i} (${l.decl.type})`, id))
    })
    await Promise.all(work)
  }

  #prepareLayer(instance: Preparable, what: string, filter?: string): Promise<void> {
    const home = instance.kind === 'object' ? this.#sceneOf(instance as ObjectLayer) : undefined
    return this.#preparer.layer(instance, this.#compositor, home, (error) => {
      this.#warn('layer', `${what} could not be prepared on the GPU, so the first frame that draws it may be slow: ${error instanceof Error ? error.message : String(error)}`, filter)
    })
  }

  /** Prepares something the engine draws for the whole stack, the first time a filter needs it. */
  #prepareOnce(target: Preparable & object, what: string): Promise<void> {
    if (this.#prepared.has(target)) return Promise.resolve()
    this.#prepared.add(target)
    return this.#prepareLayer(target, what)
  }

  /** The scene an object layer is drawn in (spec §7; `Compositor`). */
  #sceneOf(layer: ObjectLayer): Scene {
    const c = this.#compositor
    return layer.stage === 'overlay' ? (layer.excludeFromCapture ? c.excludedOverlay : c.overlay) : c.objects
  }

  #loadEnv(): FilterLoadEnv {
    return {
      engineVersion: ENGINE_VERSION,
      registry: this.registry,
      layerTypes: this.#layerTypes,
      loaders: this.#loaders,
      builtinUrl: (name) => resolveBuiltin(name, new URL('builtins/', this.assetsBaseUrl)).href,
      assetsBaseUrl: this.assetsBaseUrl,
      fetchImpl: this.#fetch,
      renderer: this.#compositor.renderer,
      view: this.#compositor,
      maxFaces: this.maxFaces,
      bindingData: this.#bindingData,
      seed: (filterId) => this.#filterSeed(filterId),
      warn: (code, message, filter) => this.#warn(code, message, filter),
      error: (error) => this.#error(error),
    }
  }

  #handleFor(filter: FilterInstance): FilterHandle {
    return createHandle(filter, {
      indexOf: (f) => this.#stack.indexOf(f),
      move: (f, index) => {
        const from = this.#stack.indexOf(f)
        if (from < 0) return
        this.#stack.splice(from, 1)
        this.#stack.splice(Math.max(0, Math.min(this.#stack.length, Math.trunc(index))), 0, f)
        this.#stackChanged()
      },
      remove: (f) => {
        const i = this.#stack.indexOf(f)
        if (i < 0) return
        this.#stack.splice(i, 1)
        this.#stackChanged()
        this.#disposeFilter(f)
        void this.#updateTracking()
      },
      changed: () => {
        this.#stackChanged()
        void this.#updateTracking()
      },
      send: (f, name, data) => {
        // A removed filter (the engine disposed included) ignores it, like a filter without a script.
        const payload = messagePayload(name, data)
        f.host?.queue({ name: `message:${name}`, payload })
      },
    })
  }

  /** Face key of a face slot for the scripts' per-face values: its stable id, 0 for no face (screen layers). */
  readonly #idOf = (slot: number): number => (slot < 0 ? 0 : this.#anchors.id(slot))
  #drawnFaces: FaceFrame = createFaceFrame(1)

  /**
   * Updates the stack's morph layers and sums their displacements for each face of the frame (spec §6.3), then makes
   * the faces as drawn (spec §5.5: `FrameContext.anchors`, `drawnFaces`, `drawnMesh`) and hands the shape to the morph
   * pass, which redraws the image on the morphed faces at the start of the `warp` stage.
   */
  #sumMorphs(frame: { -readonly [K in keyof FrameContext]: FrameContext[K] }): void {
    const shape = this.#shape
    const morphs = this.#morphs
    const scratch = this.#morphScratch
    const opacity = this.#morphOpacity
    const face = this.#morphFace
    for (let m = 0; m < morphs.length; m++) morphs[m]!.update(frame)
    face.faces = frame.faces
    face.mirrored = frame.mirrored
    face.time = frame.time
    const count = Math.min(frame.faces.count, this.maxFaces)
    for (let slot = 0; slot < count; slot++) {
      if (!shape.usable(slot)) continue
      face.slot = slot
      face.id = this.#anchors.id(slot)
      for (let m = 0; m < morphs.length; m++) {
        scratch.fill(0)
        opacity[0] = 1
        if (morphs[m]!.displace(face, scratch, opacity)) shape.add(slot, scratch, opacity)
      }
      shape.finish(slot)
    }
    let morphed = false
    for (let slot = 0; slot < count; slot++) if (shape.morphed(slot)) morphed = true
    if (morphed) {
      const drawn = copyFaceFrame(frame.faces, this.#drawnFrame)
      for (let slot = 0; slot < count; slot++) shape.writeLandmarks(slot, drawn.landmarks)
      this.#drawnFaces = drawn
      frame.drawnFaces = drawn
    }
    this.#morphPass?.setFrame(shape, frame)
  }

  /** Starts the script of a filter just added to the stack (spec §12): a new sandbox and a new seed. */
  #startScript(filter: FilterInstance): void {
    startScript(filter, this.#scriptEnv, this.#frame.time)
  }

  /** What the engine gives the filters' scripts (`script-wiring.ts`). */
  readonly #scriptEnv: ScriptEnv = {
    faceAnchors: () => [...this.registry.anchors.values()].filter((a) => a.subject === 'face').map((a) => a.name),
    openSandbox: (label) => this.#openSandbox(label),
    pairs: (filter) => this.#faceEvents.pairData(filter),
    emit: (filter, name, data) => {
      const handle = this.#handles.get(filter)
      filter.events.emit(`filter:${name}`, data)
      if (handle) this.#events.emit(`filter:${name}`, { filter: handle, data })
    },
    warn: (code, message, filter) => this.#warn(code, message, filter),
    error: (error) => this.#error(error),
  }

  #disposeFilter(filter: FilterInstance): void {
    this.#handles.delete(filter)
    filter.dispose()
  }

  /** Rebuilds the per-stage lists and the scenes after any stack change (spec §7). */
  #stackChanged(): void {
    const passes = this.#passes
    for (const key of ['background', 'face', 'warp', 'color'] as const) passes[key].length = 0
    for (const o of this.#objects) o.object.removeFromParent()
    this.#objects.length = 0
    this.#morphs.length = 0
    this.#heavy.reset()
    // Face filters are hidden while the governor says the device tracks too slowly (spec §16.3), new ones included.
    const hidden = this.#adaptation.hidden
    for (const f of this.#stack) f.suspended = hidden && f.needsFace

    // The background is exclusive: the last active filter that has one wins (spec §7).
    const enabled = this.#stack.filter((f) => f.active)
    const withBackground = enabled.filter((f) => [...f.layersOf('background')].length > 0)
    const backgroundOwner = withBackground.at(-1)
    if (withBackground.length > 1) {
      this.#warn(
        'background-conflict',
        `Several filters draw a background (${withBackground.map((f) => f.manifest.id).join(', ')}): only the last one, "${backgroundOwner!.manifest.id}", is shown.`,
      )
    }
    const afterMorphs: PassLayer[] = []
    const add = (instance: LayerInstance, filter: FilterInstance | undefined, morph?: HostedMorph) => {
      if (instance.kind === 'morph') {
        if (morph) this.#morphs.push(morph)
      } else if (instance.kind === 'pass') {
        const stage = passStage(instance.stage)
        if (stage === 'background' && filter && filter !== backgroundOwner) return
        passes[stage].push(instance)
        if (instance.afterMorphs) afterMorphs.push(instance.afterMorphs)
      } else {
        this.#sceneOf(instance).add(instance.object)
        this.#objects.push(instance)
      }
    }
    for (const filter of enabled) for (const l of filter.layers) add(l.instance, filter, l.morph)
    for (const p of this.#renderPasses) add(p, undefined)
    // What earlier stages paint on the drawn faces (a face texture's head) comes right after the morphs.
    passes.warp.unshift(...afterMorphs)
    // The morphs of the whole stack are drawn once, before the deformations of the `warp` stage (#50).
    if (this.#morphs.length > 0) passes.warp.unshift((this.#morphPass ??= new MorphPass(this.maxFaces, this.#compositor)))
    this.#compositor.drawOrder.setLayers(this.#objects)
  }

  /** Starts or reconfigures tracking for the enabled filters (`Adaptation.updateTracking`). */
  #updateTracking(): Promise<void> {
    return this.#adaptation.updateTracking()
  }

  async #createRenderPass(impl: RenderPassImpl): Promise<void> {
    const empty: PreloadedAssets = {
      get: (ref) => {
        throw new OuafError('asset', `Render pass "${impl.id}" has no assets (asked for "${ref}").`)
      },
      has: () => false,
      dispose: () => {},
    }
    const params = new ParamStore(undefined)
    const random = new SeededRandom(this.#seedOption ?? randomSeed())
    const ctx: LayerContext = {
      filterId: `pass:${impl.id}`,
      renderer: this.#compositor.renderer,
      view: this.#compositor,
      assets: empty,
      params,
      bindings: { data: this.#bindingData, params: bindingParams(params) },
      maxFaces: this.maxFaces,
      random: random.next,
      warn: (message) => this.#warn('render-pass', `Render pass "${impl.id}": ${message}`),
    }
    try {
      const instance = await impl.create(ctx)
      await this.#prepareLayer(instance, `Render pass "${impl.id}"`)
      if (this.#disposed) return instance.dispose()
      this.#renderPasses.push(instance)
      this.#stackChanged()
    } catch (error) {
      this.#error(error)
    }
  }

  #warn(code: OuafWarningCode, message: string, filter?: string): void {
    if (this.#events.has('warning')) this.#events.emit('warning', filter ? { code, message, filter } : { code, message })
    else console.warn(`[ouaf] ${message} (${code})`)
  }

  #error(error: unknown): void {
    const e = error instanceof Error ? error : new Error(String(error))
    if (this.#events.has('error')) this.#events.emit('error', e)
    else console.error('[ouaf]', e)
  }

  #assertAlive(): void {
    if (this.#disposed) throw disposedError('The engine')
  }
}

/** Creates an engine on `options.canvas`. Throws when WebGL2 is not available. */
export function createEngine(options: EngineOptions): Engine {
  return new Engine(options)
}

export { memorySource, urlSource }

/** The face handed to morph layers (`MorphFace`): one object, rewritten for each face. */
class MorphFaceState implements MorphFace {
  faces: Readonly<FaceFrame>
  slot = 0
  id = 0
  mirrored = false
  time = 0
  #shape: FaceShape

  constructor(shape: FaceShape, faces: Readonly<FaceFrame>) {
    this.#shape = shape
    this.faces = faces
  }

  get local(): Readonly<Float32Array> {
    return this.#shape.local(this.slot)
  }
}

function passStage(stage: Stage): 'background' | 'face' | 'warp' | 'color' {
  if (stage === 'background' || stage === 'face' || stage === 'warp' || stage === 'color') return stage
  throw new OuafError('unknown-layer-type', `A pass layer cannot be in stage "${stage}".`)
}

function isVideoSource(input: unknown): input is VideoSource {
  if (typeof input !== 'object' || input === null) return false
  const s = input as Partial<VideoSource>
  return typeof s.mirrored === 'boolean' && typeof s.dispose === 'function' && typeof HTMLVideoElement !== 'undefined' && s.video instanceof HTMLVideoElement
}

function videoElementSource(video: HTMLVideoElement): VideoSource {
  return {
    video,
    mirrored: false,
    get width() {
      return video.videoWidth
    },
    get height() {
      return video.videoHeight
    },
    disposed: false,
    dispose() {},
  }
}

function isFilterSpec(item: FilterInput | FilterSpec): item is FilterSpec {
  if (typeof item !== 'object' || item === null) return false
  if (item instanceof URL || item instanceof Blob || item instanceof ArrayBuffer || ArrayBuffer.isView(item)) return false
  return 'src' in item
}

/** The `FilterSource` of a `FilterInput`: a folder, a package (URL, blob, bytes) or the source itself. */
async function filterSource(src: FilterInput, fetchImpl: typeof fetch): Promise<FilterSource> {
  if (typeof src === 'string' || src instanceof URL) {
    return isPackageUrl(src) ? fetchPackage(src, fetchImpl) : urlSource(src, fetchImpl)
  }
  if (src instanceof Blob || src instanceof ArrayBuffer || src instanceof Uint8Array) return packageSource(src)
  if (typeof src === 'object' && src !== null && typeof src.manifest === 'function' && typeof src.file === 'function') {
    return src
  }
  throw new OuafError('filter-load', `Cannot load a filter from ${describeSource(src)}: expected a URL, a .ouaf ` +
    'package (Blob, File, ArrayBuffer, Uint8Array) or a FilterSource.')
}

function describeSource(input: unknown): string {
  if (input === null) return 'null'
  if (typeof input !== 'object') return typeof input
  return (input as object).constructor?.name ?? 'object'
}
