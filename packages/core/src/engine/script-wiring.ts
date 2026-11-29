/**
 * A filter's script, wired to the engine (spec §12; #233): the options of its `ScriptHost` (what it may read, the
 * layers it draws and plays, the events it emits), and its start when the filter joins the stack.
 */
import { DEFAULT_SCRIPT_USES, type ScriptUse } from '@ouaf/spec'
import { scriptFonts } from '../layers/canvas/script-fonts.ts'
import { scriptImages } from '../layers/canvas/script-images.ts'
import { FrameDataBuilder } from '../script/frame-data.ts'
import { ScriptHost, type ScriptConnection, type ScriptHostOptions } from '../script/host.ts'
import type { OuafWarningCode } from './errors.ts'
import type { PairData } from './face-events.ts'
import { scriptSeed, type FilterInstance } from './filter.ts'
import type { LayerInstance } from './layer-type.ts'

/** What the engine gives a filter's script. */
export interface ScriptEnv {
  /** Names of the face anchors of the registry (built-in and plugins'), for `frame.faces[].anchors`. */
  faceAnchors: () => readonly string[]
  /** Opens the script's sandbox (`EngineOptions.openSandbox`). */
  openSandbox: (label: string) => Promise<ScriptConnection>
  /** `frame.pairs` of this filter (`FaceEvents.pairData`). */
  pairs: (filter: FilterInstance) => PairData[]
  /** `f.emit(name, data)`: delivered to the filter's handle and to the engine's listeners. */
  emit: (filter: FilterInstance, name: string, data: unknown) => void
  warn: (code: OuafWarningCode, message: string, filter: string) => void
  error: (error: Error) => void
}

/** The `ScriptHost` options of `filter`'s script (`filter.script` and `filter.manifest.script` are set). */
export function scriptHostOptions(filter: FilterInstance, env: ScriptEnv): ScriptHostOptions {
  const script = filter.script!
  const decl = filter.manifest.script!
  const id = filter.manifest.id
  const uses = (decl.uses ?? DEFAULT_SCRIPT_USES) as readonly ScriptUse[]
  return {
    filterId: id,
    code: script.code,
    layers: filter.manifest.layers.map((l) => l.id ?? ''),
    on: decl.on ?? [],
    uses,
    overrides: script.overrides,
    frameData: new FrameDataBuilder(uses, env.faceAnchors()),
    // The filter's seed (spec §12.5): fixed for file sources, random per activation when live, or the host's.
    seed: scriptSeed(filter.seed),
    connect: () => env.openSandbox(`Filter "${id}"`),
    pairs: () => env.pairs(filter),
    warn: (code, message) => env.warn(code, message, id),
    error: (error) => env.error(error),
    // Canvas layers drawn by the script (spec §12.6), and the image assets it draws them with.
    canvases: (decl.draw ?? []).flatMap((drawId) => {
      const layer = filter.manifest.layers.findIndex((l) => l.id === drawId && l.type === 'canvas')
      const l = filter.manifest.layers[layer] as { width?: number; height?: number; fps?: number } | undefined
      return l && typeof l.width === 'number' && typeof l.height === 'number' ? [{ layer, width: l.width, height: l.height, fps: l.fps ?? 30 }] : []
    }),
    images: () => scriptImages(filter.assets, script.images),
    fonts: () => scriptFonts(filter.assets, script.fonts),
    drawn: (layer, pixels) => {
      const instance = filter.layers[layer]?.instance as (LayerInstance & { setImage?: (pixels: Uint8ClampedArray) => void }) | undefined
      if (typeof instance?.setImage === 'function') instance.setImage(pixels)
    },
    play: (layer, face, animation) => {
      const instance = filter.layers[layer]?.instance as (LayerInstance & { play?: (name: string, faceId?: number) => boolean }) | undefined
      if (typeof instance?.play !== 'function') return 'unsupported'
      return instance.play(animation, face) ? 'played' : 'unknown'
    },
    emit: (name, data) => env.emit(filter, name, data),
  }
}

/**
 * Starts the script of a filter just added to the stack (spec §12): a new sandbox and a new seed, from media time
 * `time` (s). Param changes reach it (`paramChange`, and the values its frames read). Does nothing for a filter
 * without a script, one already started, or a disposed one.
 */
export function startScript(filter: FilterInstance, env: ScriptEnv, time: number): void {
  if (!filter.script || !filter.manifest.script || filter.host || filter.disposed) return
  const host = new ScriptHost(scriptHostOptions(filter, env))
  filter.host = host
  filter.params.onChange((change) => {
    host.paramsChanged(filter.params.values())
    host.queue({ name: 'paramChange', payload: change })
  })
  void host.start(filter.params.values(), time)
}
