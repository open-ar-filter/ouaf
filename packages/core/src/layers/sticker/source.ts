/**
 * What the instances of a layer showing sticker assets (images, spritesheets, videos) show, and how it plays: shared
 * by `sticker` (one quad per selected face) and `faceTexture` (one face mesh per selected face, #41).
 *
 * - **Choice** of each instance's asset: the layer's asset, or with `{ pick }` the asset chosen for the face it shows,
 *   kept while the face keeps its stable id (`(id − 1) mod n` with `by: "face"`, a random draw when the face appears
 *   with `by: "random"`); a `src` bound to a param or set by the script (`compileContent`) gives the asset instead,
 *   and none hides the instance.
 * - **Playback** (spritesheets, videos) follows the layer's clock (`playback.ts`): it starts from the first frame when
 *   the layer is activated and when the first selected face appears after none was; faces that appear while one is
 *   selected join the running animation. The clock keeps advancing while the layer is hidden by `visible` or `opacity`
 *   0 (as CSS `visibility: hidden`), so it resumes where it is when shown again. It advances with the frame time times
 *   `rate`, stays on the first frame with `autoplay: false` (a script will start it, #26) and holds the last frame at
 *   the end without `loop`. A video plays natively at `rate` and is re-synchronized to the clock when it drifts by more
 *   than `VIDEO_SYNC_TOLERANCE` (so also when shown again after a pause); it is paused while no instance has shown it
 *   for `VIDEO_IDLE_PAUSE_MS` (spec §10.4 recommends at most two videos playing at once on mobile).
 *
 * A frame is `begin`, then `choose` and `shown` per instance, then `end`. Allocates nothing in the steady state.
 */
import type { NumberBinding } from '../../bindings/index.ts'
import type { ContentBinding } from '../../engine/content.ts'
import type { FrameContext, PrepareContext } from '../../engine/layer-type.ts'
import type { StickerAsset } from './assets.ts'
import { clockStep, spriteFrame, videoDrift, videoTarget } from './playback.ts'
import { pickIndex, type PickMode } from './select.ts'

/** Drift (s) between a video and the layer clock beyond which the video is seeked back to the clock. */
export const VIDEO_SYNC_TOLERANCE = 0.2
/** A video no instance has shown for this long is paused (ms). */
export const VIDEO_IDLE_PAUSE_MS = 1000
/** Slowest playback rate browsers play at; below it the video is paused and seeked to the clock. */
const MIN_PLAYBACK_RATE = 0.0625
/** Indices in the playback state array. */
const CLOCK = 0
const LAST_TIME = 1
const RATE = 2

/** Playback of a video asset by the layer that owns it. */
class VideoPlayback {
  readonly asset: StickerAsset
  readonly video: HTMLVideoElement
  readonly #loop: boolean
  readonly #warn: (message: string) => void
  /** Some instance of the layer shows the video this frame. */
  shown = false
  #hiddenSince = -1
  #playFailed = false
  #onPlayError = (error: unknown) => {
    if (this.#playFailed) return
    this.#playFailed = true
    this.#warn(`a video sticker could not start playing: ${error instanceof Error ? error.message : String(error)}`)
  }

  constructor(asset: StickerAsset, video: HTMLVideoElement, loop: boolean, warn: (message: string) => void) {
    this.asset = asset
    this.video = video
    this.#loop = loop
    this.#warn = warn
    video.loop = loop
  }

  /**
   * Follows the layer clock (`play[CLOCK]`, s) at `play[RATE]`; `shown`: some instance displays the video this frame.
   * Numbers come through a typed array: a fractional number passed to a call V8 does not inline is boxed.
   */
  sync(play: Float64Array, shown: boolean, frame: FrameContext): void {
    const t = play[CLOCK]!
    const rate = play[RATE]!
    const now = frame.now
    const video = this.video
    if (!shown) {
      if (this.#hiddenSince < 0) this.#hiddenSince = now
      else if (now - this.#hiddenSince >= VIDEO_IDLE_PAUSE_MS && !video.paused) video.pause()
      return
    }
    this.#hiddenSince = -1
    const duration = video.duration
    const loop = this.#loop
    const target = videoTarget(t, duration, loop)
    const atEnd = !loop && Number.isFinite(duration) && t >= duration
    const drift = videoDrift(video.currentTime, target, duration, loop)
    if (rate < MIN_PLAYBACK_RATE || atEnd) {
      if (!video.paused) video.pause()
      // Paused: show the clock's frame exactly (a seek is cheap when the position rarely changes).
      if (!atEnd && Math.abs(drift) > 0.5 / 30 && !video.seeking) video.currentTime = target
      return
    }
    if (Math.abs(video.playbackRate - rate) > 0.01 * rate) video.playbackRate = rate
    if (Math.abs(drift) > VIDEO_SYNC_TOLERANCE && !video.seeking && Number.isFinite(duration)) video.currentTime = target
    if (video.paused && !this.#playFailed) video.play().catch(this.#onPlayError)
  }

  /** The filter is not drawn: pause now (the next `sync` of a shown instance plays again, at the clock). */
  suspend(): void {
    if (!this.video.paused) this.video.pause()
    this.#hiddenSince = -1
  }

  release(): void {
    this.video.pause()
    this.asset.owner = undefined
  }
}

export interface StickerSourceOptions {
  /** The declaration's assets (`src`, or the entries of `{ pick }`); empty when `src` is bound to a parameter. */
  readonly assets: readonly StickerAsset[]
  /** `src` bound to a parameter or set by the script: its asset per face, when it gives one. */
  readonly content: ContentBinding<StickerAsset> | undefined
  /** How `{ pick }` chooses. */
  readonly by: PickMode
  /** Random draws in [0, 1) for `by: "random"` (the layer's seeded generator, spec §12.5). */
  readonly random: () => number
  readonly loop: boolean
  readonly autoplay: boolean
  /** `rate`, read for the face `begin` is given. */
  readonly rate: NumberBinding
  /** Number of instances. */
  readonly instances: number
  /** Claims the playback of the videos it shows (`StickerAsset.owner`): the layer's root object. */
  readonly owner: object
  readonly warn: (message: string) => void
}

export class StickerSource {
  readonly #assets: readonly StickerAsset[]
  readonly #content: ContentBinding<StickerAsset> | undefined
  readonly #by: PickMode
  readonly #random: () => number
  readonly #loop: boolean
  readonly #autoplay: boolean
  readonly #rate: NumberBinding
  readonly #owner: object
  readonly #warn: (message: string) => void
  /** Face id each instance picked for (−1: not picked yet), and what it picked. */
  readonly #faceIds: Int32Array
  readonly #picked: Array<StickerAsset | undefined>
  /** Videos this layer drives: the first layer to claim a video asset owns its playback. */
  readonly #players: VideoPlayback[] = []
  readonly #playback = new Map<StickerAsset, VideoPlayback | null>()
  /** Clock, last frame time, rate in a typed array: a double in a field or closure variable is boxed on write. */
  readonly #play = new Float64Array(3)
  readonly #num = new Float64Array(1)

  constructor(options: StickerSourceOptions) {
    this.#assets = options.assets
    this.#content = options.content
    this.#by = options.by
    this.#random = options.random
    this.#loop = options.loop
    this.#autoplay = options.autoplay
    this.#rate = options.rate
    this.#owner = options.owner
    this.#warn = options.warn
    this.#faceIds = new Int32Array(options.instances).fill(-1)
    this.#picked = new Array<StickerAsset | undefined>(options.instances).fill(undefined)
    this.#play[LAST_TIME] = -1
    // The declaration's videos are claimed now; one chosen by a parameter or the script when the layer first shows it.
    for (const asset of options.assets) this.#claim(asset)
  }

  /** The first asset of the declaration, shown until an instance chooses (`undefined` when `src` is bound). */
  get first(): StickerAsset | undefined {
    return this.#assets[0]
  }

  /**
   * Uploads every image the instances can be given before one shows it (#271): the declaration's (the entries of a
   * `{ pick }`) and those a parameter chooses with `map`. A material only reads the one it shows.
   */
  prepare(gpu: PrepareContext): void {
    for (const asset of this.#assets) void gpu.texture(asset.texture)
    for (const asset of this.#content?.choices ?? []) void gpu.texture(asset.texture)
  }

  /**
   * Starts a frame: reads `rate` for face slot `lead` (`NO_FACE` for none) and advances the clock, or restarts it
   * from the first frame at activation and when `faceAppeared` (the first selected face appears after none was).
   */
  begin(frame: FrameContext, lead: number, faceAppeared: boolean): void {
    const play = this.#play
    const num = this.#num
    this.#rate.write(lead, num, 0)
    const r = this.#autoplay ? Math.max(0, num[0]!) : 0
    play[RATE] = r
    if (play[LAST_TIME]! < 0 || faceAppeared) play[CLOCK] = 0
    else play[CLOCK]! += clockStep(play[LAST_TIME]!, frame.time) * r
    play[LAST_TIME] = frame.time
    const players = this.#players
    for (let p = 0; p < players.length; p++) players[p]!.shown = false
  }

  /**
   * What instance `instance` shows for face slot `face` (the face with stable id `faceId`): the script's or the
   * parameter's asset, else its pick for that face. `undefined` when there is none (an asset parameter without a
   * file, a value `map` does not list).
   */
  choose(instance: number, face: number, faceId: number): StickerAsset | undefined {
    if (this.#faceIds[instance] !== faceId) {
      this.#faceIds[instance] = faceId
      const assets = this.#assets
      const n = assets.length
      if (n > 0) this.#picked[instance] = assets[pickIndex(this.#by, faceId, n, this.#by === 'random' && n > 1 ? this.#random() : 0)]!
    }
    const chosen = this.#content?.evaluate(face)
    return chosen === undefined ? this.#picked[instance] : (chosen ?? undefined)
  }

  /** Frame of spritesheet `asset` at the clock (0 for other assets). */
  frameOf(asset: StickerAsset): number {
    const frames = asset.frames
    return frames ? spriteFrame(this.#play[CLOCK]!, frames.fps, frames.count, this.#loop) : 0
  }

  /** Some instance shows `asset` this frame: its video, if it has one, keeps playing. */
  shown(asset: StickerAsset): void {
    if (asset.kind !== 'video') return
    const player = this.#claim(asset)
    if (player) player.shown = true
  }

  /** Ends a frame: the videos follow the clock, or pause when no instance showed them for a while. */
  end(frame: FrameContext): void {
    const players = this.#players
    for (let p = 0; p < players.length; p++) players[p]!.sync(this.#play, players[p]!.shown, frame)
  }

  /** The filter stopped being drawn: pause the videos (the next shown frame plays them again, at the clock). */
  suspend(): void {
    for (let p = 0; p < this.#players.length; p++) this.#players[p]!.suspend()
  }

  dispose(): void {
    for (const p of this.#players) p.release()
  }

  #claim(asset: StickerAsset): VideoPlayback | null {
    if (asset.kind !== 'video' || !asset.video) return null
    let player = this.#playback.get(asset)
    if (player !== undefined) return player
    player = null
    if (asset.owner === undefined) {
      asset.owner = this.#owner
      player = new VideoPlayback(asset, asset.video, this.#loop, this.#warn)
      this.#players.push(player)
    }
    this.#playback.set(asset, player)
    return player
  }
}
