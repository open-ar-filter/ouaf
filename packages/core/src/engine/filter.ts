/**
 * Loading a filter (validation, compatibility, plugins, assets, layer instances) and the public `FilterHandle`.
 */
import { formatIssues, validateManifest, type SpecRegistry, type Stage, type TManifest } from '@ouaf/spec'
import { satisfies } from './semver.ts'
import { Emitter } from './emitter.ts'
import { hostMorph, type HostedMorph } from './morph-host.ts'
import { IncompatibleEngineError, InvalidManifestError, InvalidParamError, MissingPluginError, OuafError, withParamErrors, type OuafWarningCode } from './errors.ts'
import { boundAssetParams, contentRefs } from './content.ts'
import { HostAssets } from './host-assets.ts'
import { preloadAssets, resolveAssetRef, type AssetLoader, type FilterSource, type LoaderKind, type PreloadedAssets } from './assets.ts'
import type { LayerContext, LayerDecl, LayerInstance, LayerTypeImpl, ObjectsView } from './layer-type.ts'
import type { BindingDataSource, ParamsReader } from '../bindings/index.ts'
import { ExpressionEventDetector, PairContacts, type EventSide, type ExpressionEventName } from '../expressions/index.ts'
import { ParamStore, type ParamChange, type ParamValue, type SelectOptions, type SetParamOptions } from '../params/index.ts'
import { parsePluginRequirement } from './plugin.ts'
import type { WebGLRenderer } from 'three'
import { deriveSeed, SeededRandom } from '../random.ts'
import { ScriptOverrides } from '../script/overrides.ts'
import type { ScriptHost } from '../script/host.ts'
import { scriptFontRefs } from '../layers/canvas/script-fonts.ts'
import { scriptImageRefs } from '../layers/canvas/script-images.ts'

/** Events of a filter handle. */
export interface FilterEvents extends Record<string, unknown> {
  /** A parameter changed (applied at the start of a frame, spec §9). */
  paramChange: ParamChange
  /**
   * A derived face event delivered to the filter (spec §13: `blink`, `wink`, `smile`, `mouthOpen`, `nod`,
   * `faceEnter`…), with the filter's own `events` tuning. Scripts receive the same events (#26); hosts may observe
   * them, e.g. to react in their own UI.
   */
  expression: ExpressionEventPayload
  /** `f.emit(name, data)` from the filter's script (spec §12.4): `on('filter:<name>', (data) => …)`. */
  [event: `filter:${string}`]: unknown
}

/** `filter.on('expression')`: a derived face event (spec §13) delivered to the filter, as its script receives it. */
export interface ExpressionEventPayload {
  name: ExpressionEventName
  /** Stable id of the face (spec §5.4). */
  faceId: number
  /** `wink` only: the person's side of the closed eye. */
  side: EventSide | null
}

/** A filter added to the stack (`engine.addFilter`): its manifest, params, messages, events, position and state. */
export interface FilterHandle {
  /** Unique per instance (the same filter can be added twice). */
  readonly key: number
  /** The manifest's `id`. */
  readonly id: string
  readonly manifest: Readonly<TManifest>
  /** Validation warnings (reserved features, unused assets…). */
  readonly warnings: readonly string[]
  /** Disabled filters stay loaded but are neither drawn nor tracked for. */
  enabled: boolean
  /**
   * Hidden by the engine because face tracking is too slow on this device (spec §16.3; `engine.on('performance')`):
   * not drawn, no events, no script calls, until the tracking rate recovers. Only filters that use the face.
   */
  readonly suspended: boolean
  /** Position in the stack (0 = drawn first within each stage). */
  readonly index: number
  /** Committed parameter values (the targets of running transitions), as a fresh object. */
  readonly params: Readonly<Record<string, ParamValue>>
  /** Names of the manifest's presets. */
  readonly presets: readonly string[]
  /**
   * Validates and queues a change, applied at the start of the next frame (spec §9). Numbers, colors and vectors
   * animate over the parameter's `transition` (ms), or `options.transition`; `apply: "reload"` parameters are applied
   * at the next frame like the others for now (the engine does not preload and swap the filter yet), without
   * transition. Throws `InvalidParamError`; nothing is applied then. The file
   * of an `asset` parameter a layer shows is then loaded and checked on its content (spec §15) and swapped in at a
   * frame start once ready; a file refused then is reported as an `InvalidParamError` (reason `content`) on
   * `engine.on('error')`, and the parameter keeps its previous file.
   */
  setParam(name: string, value: unknown, options?: SetParamOptions): void
  /** Like `setParam` for several values, all or nothing. */
  setParams(values: Readonly<Record<string, unknown>>, options?: SetParamOptions): void
  /** Applies a named preset (only the parameters it lists). Throws `InvalidParamError` for an unknown preset. */
  applyPreset(name: string, options?: SetParamOptions): void
  /** Supplies the options of a `select` parameter declared with `options: { from: "host" }`. */
  setOptions(name: string, options: Readonly<Record<string, string | Readonly<Record<string, string>>>> | readonly string[]): void
  /** Current options of a `select` parameter. */
  optionsOf(name: string): SelectOptions | undefined
  /**
   * Sends a message to this filter's script, received as the `message:<name>` event (spec §13). `data` must be
   * structured-cloneable; it is copied now. Ignored when the filter has no script, its script does not handle the
   * event or was stopped, or the filter was removed. While the filter is disabled, its queue is bounded (see
   * `Engine.send`). Throws `OuafError('invalid-message')` (see `Engine.send`).
   */
  send(name: string, data?: unknown): void
  /** Moves the filter to `index` in the stack (clamped). */
  moveTo(index: number): void
  /** Removes the filter from the stack and frees it. */
  remove(): void
  readonly removed: boolean
  on<K extends keyof FilterEvents & string>(event: K, listener: (payload: FilterEvents[K]) => void): () => void
}

export interface FilterLoadEnv {
  engineVersion: string
  registry: SpecRegistry
  layerTypes: ReadonlyMap<string, LayerTypeImpl>
  loaders: ReadonlyMap<LoaderKind, AssetLoader>
  builtinUrl(name: string): string
  /** The engine's `assetsBaseUrl`, given to asset loaders (decoders). */
  assetsBaseUrl?: string
  fetchImpl: typeof fetch
  renderer: WebGLRenderer
  view: ObjectsView
  maxFaces: number
  /** Tracking data for bindings, updated by the engine every frame. */
  bindingData: BindingDataSource
  /** Seed of a filter activation (spec §12.5); `FilterInstance.reseed` derives the layer sequences from it. */
  seed(filterId: string): number
  /** Reports a warning (`engine.on('warning')`), about `filter` when there is one. */
  warn(code: OuafWarningCode, message: string, filter?: string): void
  /** Asynchronous failures (a host file refused, spec §15); default: `warn`. */
  error?(error: Error): void
}

export interface LoadedLayer {
  readonly decl: LayerDecl
  readonly instance: LayerInstance
  /** A face morph, with the common properties the engine applies to it (`morph-host.ts`). */
  readonly morph?: HostedMorph
}

/**
 * A filter's script (spec §12): its source, the values it gives the layers, the image assets of `f.asset()` and the
 * fonts of its canvases.
 */
export interface FilterScript {
  readonly code: string
  readonly overrides: ScriptOverrides
  /** Names of the preloaded image assets given to the script (canvas layers, spec §12.6). */
  readonly images: readonly string[]
  /** Names of the preloaded font assets registered in the script's Worker (canvas layers, spec §12.6). */
  readonly fonts: readonly string[]
}

/** What the engine keeps for each filter of the stack. */
export class FilterInstance {
  readonly key: number
  readonly manifest: TManifest
  readonly source: string
  readonly params: ParamStore
  readonly layers: readonly LoadedLayer[]
  readonly assets: PreloadedAssets
  /** The files of the filter's asset parameters (spec §9). */
  readonly hostAssets: HostAssets | undefined
  readonly warnings: readonly string[]
  /** Needs face tracking / blendshapes (spec §4.1, §16.2). */
  readonly needsFace: boolean
  readonly needsBlendshapes: boolean
  /** `requires.blendshapes`: the device governor must not drop them (spec §4.1, §16.2). */
  readonly requiresBlendshapes: boolean
  readonly events: Emitter<FilterEvents>
  /** Expression detectors with the filter's tuning (spec §13); only for face filters. */
  readonly expressions: ExpressionEventDetector | undefined
  /** Contacts between faces with the filter's tuning (spec §12.4, §13): when its script asks for pair data or events. */
  readonly pairs: PairContacts | undefined
  /** A layer runs GPU code written by the filter's author (`LayerInstance.authorShader`). */
  readonly authorShader: boolean
  /** When that code was last drawn (`performance.now()`), or added to the stack: context loss suspects (spec §11). */
  lastAuthorDraw = -Infinity
  /** Seeded generators (spec §12.5): the filter's own (the script's `f.random()`, #26) and one per layer. */
  readonly random: SeededRandom
  readonly layerRandom: readonly SeededRandom[]
  #seed = 0
  /** The script (spec §12): its source and the values it gives the layers. Its host is started by the engine. */
  readonly script: FilterScript | undefined
  /** Set by the engine while the script runs. */
  host: ScriptHost | undefined
  enabled = true
  /**
   * Hidden by the device governor (spec §16.3): the tracking rate is below the floor. A suspended filter is neither
   * drawn nor given events or script calls, but face tracking keeps running for it.
   */
  suspended = false
  /** Its layers were updated at the last frame drawn: they get `suspend()` at the first frame the filter is not. */
  layersRunning = false
  disposed = false

  constructor(init: {
    key: number
    manifest: TManifest
    source: string
    params: ParamStore
    layers: LoadedLayer[]
    assets: PreloadedAssets
    hostAssets?: HostAssets
    warnings: string[]
    onListenerError: (error: unknown) => void
    maxFaces: number
    seed: number
    random: SeededRandom
    layerRandom: readonly SeededRandom[]
    script?: FilterScript
  }) {
    this.key = init.key
    this.manifest = init.manifest
    this.source = init.source
    this.params = init.params
    this.layers = init.layers
    this.assets = init.assets
    this.hostAssets = init.hostAssets
    this.warnings = init.warnings
    this.needsFace = !!init.manifest.requires.face
    this.requiresBlendshapes = this.needsFace && !!init.manifest.requires.blendshapes
    this.needsBlendshapes = this.requiresBlendshapes || (this.needsFace && usesBlendshapes(init.manifest))
    this.authorShader = init.layers.some((l) => l.instance.authorShader === true)
    this.events = new Emitter(init.onListenerError)
    this.expressions = this.needsFace ? new ExpressionEventDetector({ maxFaces: init.maxFaces, events: init.manifest.events }) : undefined
    const script = init.manifest.script
    const wantsPairs = !!script && (script.uses?.includes('pairs') || script.on?.some((e) => e === 'pairContact' || e === 'pairSeparate'))
    this.pairs = this.needsFace && wantsPairs && init.maxFaces > 1 ? new PairContacts(init.maxFaces, init.manifest.events) : undefined
    this.random = init.random
    this.layerRandom = init.layerRandom
    this.reseed(init.seed)
    this.script = init.script
    // Changes are committed by `params.beginFrame`, at the start of a frame (spec §9).
    this.params.onChange((change) => this.events.emit('paramChange', change))
  }

  /** Drawn and run this frame: enabled and not suspended by the device governor. */
  get active(): boolean {
    return this.enabled && !this.suspended
  }

  /** Seed of the current activation. */
  get seed(): number {
    return this.#seed
  }

  /** Restarts every generator of the filter from `seed` (a new activation, or a new source run). */
  reseed(seed: number): void {
    this.#seed = seed >>> 0
    this.random.reseed(deriveSeed(seed, 'filter'))
    this.layerRandom.forEach((r, i) => r.reseed(deriveSeed(seed, 'layer', i)))
    // The script's `f.random()` runs in its sandbox: it gets the new seed with the next frame it receives.
    this.host?.reseed(scriptSeed(seed))
  }

  /** Layers of a stage, in layer order. */
  *layersOf(stage: Stage): Iterable<LayerInstance> {
    for (const l of this.layers) if (l.instance.stage === stage) yield l.instance
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.host?.dispose()
    this.host = undefined
    for (const l of this.layers) {
      try {
        l.instance.dispose()
      } catch {
        // Keep releasing the others.
      }
    }
    this.assets.dispose()
    this.params.dispose()
    this.hostAssets?.dispose()
    this.events.clear()
  }
}

/**
 * Loads, validates and instantiates a filter. Throws `InvalidManifestError`, `IncompatibleEngineError`,
 * `MissingPluginError`, `AssetError`, `InvalidParamError` (initial params) or `OuafError('unknown-layer-type')`.
 * Nothing is left allocated when it throws.
 */
export async function loadFilter(
  key: number,
  source: FilterSource,
  initialParams: Readonly<Record<string, unknown>> | undefined,
  env: FilterLoadEnv,
): Promise<FilterInstance> {
  const raw = await source.manifest()
  checkPlugins(raw, env.registry)

  const result = validateManifest(raw, env.registry)
  if (!result.ok) {
    throw new InvalidManifestError(source.label, result.errors, `Invalid filter manifest:\n${formatIssues(result, source.label)}`)
  }
  const manifest = raw as TManifest
  const warnings = result.warnings.map((w) => `${source.label}${w.path || '/'}: ${w.message}`)

  const range = manifest.engine ?? '^1'
  if (!satisfies(env.engineVersion, range)) throw new IncompatibleEngineError(manifest.id, range, env.engineVersion)
  let script: FilterScript | undefined
  if (manifest.script) {
    let code: string
    try {
      code = await (await source.file('script.js')).text()
    } catch (cause) {
      throw new OuafError('filter-load', `Filter "${manifest.id}": the manifest declares a script but script.js could not be read.`, { cause })
    }
    // The image assets `f.asset()` gives to the canvas layers' `draw` functions (spec §12.6).
    const canLoad = (kind: string) => env.loaders.has(kind as LoaderKind)
    const images = env.layerTypes.has('canvas') ? scriptImageRefs(manifest, canLoad) : []
    // The font assets its canvases draw text with, by asset name (spec §12.6).
    const fonts = env.layerTypes.has('canvas') ? scriptFontRefs(manifest, canLoad) : []
    script = { code, overrides: new ScriptOverrides(), images, fonts }
  }

  const decls = manifest.layers as unknown as LayerDecl[]
  const impls = decls.map((decl, i) => {
    const impl = env.layerTypes.get(decl.type)
    if (!impl) {
      throw new OuafError(
        'unknown-layer-type',
        `Filter "${manifest.id}", layer ${i}: no implementation of layer type "${decl.type}" is installed on this engine.`,
      )
    }
    return impl
  })
  // The files of the asset parameters layers show (spec §9, §15): loaded and checked, then swapped in at a frame.
  const bound = boundAssetParams(decls, env.registry, manifest.params)
  const hostAssets = new HostAssets({
    filterId: manifest.id, params: manifest.params, bound, loaders: env.loaders, assetsBaseUrl: env.assetsBaseUrl, renderer: env.renderer,
  })
  for (const name of bound.keys()) {
    const def = manifest.params?.[name]
    if (def?.type === 'asset' && !def.optional && !(initialParams && Object.hasOwn(initialParams, name))) {
      env.warn('param-file-missing', `Filter "${manifest.id}": parameter "${name}" needs a file from the host; the layers showing it stay hidden until it is set.`, manifest.id)
    }
  }
  // Failures to load the initial files reject the filter; later ones are reported as errors.
  let initialErrors: unknown[] | undefined = []
  const reportParamError = (e: unknown) => {
    if (initialErrors) initialErrors.push(e)
    else if (e instanceof InvalidParamError && env.error) env.error(e)
    else env.warn('param', `Filter "${manifest.id}": ${String(e)}`, manifest.id)
  }
  // `apply: "reload"` parameters are applied at the next frame like live ones until the engine preloads and swaps
  // whole filters (ReloadHooks).
  const params = new ParamStore(manifest.params, { presets: manifest.presets, assets: hostAssets, onError: reportParamError })
  const failed = (error: unknown): never => {
    params.dispose()
    hostAssets.dispose()
    throw error
  }
  if (initialParams) {
    // Initial values apply at once, without transitions; their files are loaded before the filter is activated.
    try {
      withParamErrors(manifest.id, () => params.setMany(initialParams, { transition: 0 }))
    } catch (error) {
      failed(error)
    }
    params.beginFrame(0)
    await params.assetsSettled()
    if (initialErrors.length > 0) failed(initialErrors[0])
    params.beginFrame(0)
  }
  initialErrors = undefined

  const refs: string[] = [...(script?.images ?? []), ...(script?.fonts ?? [])]
  impls.forEach((impl, i) => {
    for (const ref of impl.assets?.(decls[i]!) ?? []) refs.push(ref)
  })
  // `map` values of content properties and, with a script, the declared assets it may set them to (spec §12.4).
  const loadable = (name: string) => {
    try {
      return env.loaders.has(resolveAssetRef(name, manifest.assets).kind)
    } catch {
      return false
    }
  }
  refs.push(...contentRefs(decls, env.registry, manifest.assets, script !== undefined, loadable))
  let assets: PreloadedAssets
  try {
    assets = await preloadAssets({
      source,
      assets: manifest.assets,
      refs,
      loaders: env.loaders,
      builtinUrl: env.builtinUrl,
      assetsBaseUrl: env.assetsBaseUrl,
      renderer: env.renderer,
      fetchImpl: env.fetchImpl,
    })
  } catch (error) {
    failed(error)
  }

  // Seeded before the layers are created: a layer may draw in `create`.
  const seed = env.seed(manifest.id)
  const random = new SeededRandom(deriveSeed(seed, 'filter'))
  const layerRandom = decls.map((_, i) => new SeededRandom(deriveSeed(seed, 'layer', i)))
  const reader = bindingParams(params)
  // With a script, each layer gets its own registry of the properties the script can set (spec §12.4).
  const ctxOf = (i: number): LayerContext => ({
    random: layerRandom[i]!.next,
    filterId: manifest.id,
    renderer: env.renderer,
    view: env.view,
    assets: assets!,
    hostAssets,
    params,
    bindings: script ?{ data: env.bindingData, params: reader, overrides: script.overrides.forLayer(i) } : { data: env.bindingData, params: reader },
    maxFaces: env.maxFaces,
    requiresFace: !!manifest.requires.face,
    warn: (message) => env.warn('layer', `Filter "${manifest.id}": ${message}`, manifest.id),
    layer: (id) => layers.find((l) => l.decl.id === id)?.instance,
  })
  const layers: LoadedLayer[] = []
  try {
    for (let i = 0; i < decls.length; i++) {
      const ctx = ctxOf(i)
      const instance = await impls[i]!.create(decls[i]!, ctx)
      layers.push({ decl: decls[i]!, instance, ...(instance.kind === 'morph' ? { morph: hostMorph(instance, decls[i]!, ctx) } : {}) })
    }
  } catch (error) {
    for (const l of layers) l.instance.dispose()
    assets!.dispose()
    failed(error)
  }
  return new FilterInstance({
    key,
    manifest,
    source: source.label,
    params,
    layers,
    assets: assets!,
    hostAssets,
    warnings,
    maxFaces: env.maxFaces,
    onListenerError: (e) => env.warn('listener', String(e), manifest.id),
    seed,
    random,
    layerRandom,
    ...(script ? { script } : {}),
  })
}

/**
 * Params as bindings read them (`{ "param": "name" }`): numbers from the animated components, so that a binding
 * follows a running `transition`; colors and vectors too while one runs (a new value per read then: a transition is
 * short), everything else as committed.
 */
export function bindingParams(store: ParamStore): ParamsReader {
  return {
    type(name) {
      const i = store.indexOf(name)
      return i < 0 ? undefined : store.defAt(i).type
    },
    get(name) {
      const i = store.indexOf(name)
      if (i < 0) return undefined
      const type = store.defAt(i).type
      if (type === 'number') return store.numberAt(i)
      if ((type === 'color' || type === 'vec2' || type === 'vec3') && store.animatingAt(i)) {
        const n = store.numbers
        const o = store.offsetOf(i)
        if (type === 'color') return `#${hexByte(n[o]!)}${hexByte(n[o + 1]!)}${hexByte(n[o + 2]!)}${hexByte(n[o + 3]!)}`
        return type === 'vec2' ? [n[o]!, n[o + 1]!] : [n[o]!, n[o + 1]!, n[o + 2]!]
      }
      return store.valueAt(i)
    },
    writeNumber(name, out, index) {
      const i = store.indexOf(name)
      if (i < 0 || store.defAt(i).type !== 'number' || store.sizeOf(i) === 0) return false
      out[index] = store.numbers[store.offsetOf(i)]!
      return true
    },
  }
}

/** A color component in 0–1 as two hex digits. */
function hexByte(v: number): string {
  return Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')
}

/** `requires.plugins` against the installed plugins, before validation, for a precise error (spec §4.1). */
function checkPlugins(raw: unknown, registry: SpecRegistry): void {
  const m = raw as { id?: unknown; requires?: { plugins?: unknown } } | null
  const list = m?.requires?.plugins
  if (!Array.isArray(list)) return
  const id = typeof m?.id === 'string' ? m.id : 'unknown'
  for (const item of list) {
    if (typeof item !== 'string') continue
    const { name, range } = parsePluginRequirement(item)
    const installed = registry.plugins.get(name)
    if (installed === undefined || (range !== undefined && !satisfies(installed, range))) {
      throw new MissingPluginError(id, name, range, installed)
    }
  }
}

/** Seed of the script's `f.random()` for a filter activation seeded with `seed` (spec §12.5). */
export function scriptSeed(seed: number): number {
  return deriveSeed(seed, 'script')
}

/** A `face.blendshapes.*` binding anywhere in the layers, or a script reading them (spec §16.2). */
function usesBlendshapes(manifest: TManifest): boolean {
  const script = manifest.script
  if (script && (script.uses === undefined || script.uses.includes('face.blendshapes'))) return true
  return JSON.stringify(manifest.layers).includes('"face.blendshapes.')
}

/** Implements the public handle over a `FilterInstance`; stack operations go through the engine. */
export function createHandle(
  filter: FilterInstance,
  stack: {
    indexOf(f: FilterInstance): number
    move(f: FilterInstance, index: number): void
    remove(f: FilterInstance): void
    changed(): void
    send(f: FilterInstance, name: string, data: unknown): void
  },
): FilterHandle {
  return {
    key: filter.key,
    id: filter.manifest.id,
    manifest: filter.manifest,
    warnings: filter.warnings,
    get enabled() {
      return filter.enabled
    },
    set enabled(value: boolean) {
      if (filter.enabled === value) return
      filter.enabled = value
      stack.changed()
    },
    get suspended() {
      return filter.suspended
    },
    get index() {
      return stack.indexOf(filter)
    },
    get params() {
      return filter.params.values()
    },
    get presets() {
      return filter.params.presetNames
    },
    setParam(name, value, options) {
      withParamErrors(filter.manifest.id, () => filter.params.set(name, value, options))
    },
    setParams(values, options) {
      withParamErrors(filter.manifest.id, () => filter.params.setMany(values, options))
    },
    applyPreset(name, options) {
      withParamErrors(filter.manifest.id, () => filter.params.applyPreset(name, options))
    },
    setOptions(name, options) {
      withParamErrors(filter.manifest.id, () => filter.params.setOptions(name, options))
    },
    optionsOf(name) {
      return filter.params.optionsOf(name)
    },
    send(name, data) {
      stack.send(filter, name, data)
    },
    moveTo(index) {
      stack.move(filter, index)
    },
    remove() {
      stack.remove(filter)
    },
    get removed() {
      return filter.disposed
    },
    on(event, listener) {
      return filter.events.on(event, listener)
    },
  }
}
