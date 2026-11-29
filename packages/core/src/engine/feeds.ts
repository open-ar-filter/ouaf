/**
 * The loops that feed frames of a source to the engine (spec §12.1; #233): a canvas the host draws into, a still
 * image, an offline video, an export. A loop runs while its feed is the engine's current one (`FeedHost.feed`), and
 * stops at the first check after another source was set; the video sources run on their `FrameScheduler`.
 */
import type { FrameScheduler } from '../scheduler.ts'
import type { VideoSource } from '../video-source.ts'
import type { OfflineVideoSource } from '../offline-video.ts'
import { assertReadable, type FrameImage } from '../frame-image.ts'
import type { EngineView } from './compositor.ts'
import type { ExportOptions } from './engine.ts'
import { OuafError, disposedError, type OuafWarningCode } from './errors.ts'
import { FrameEncoder } from './frame-encoder.ts'
import type { FilterInstance } from './filter.ts'
import type { Outputs } from './outputs.ts'
import type { TrackingHub } from './tracking.ts'

/** What drives the frames of the current source. Async loops stop when the engine's feed is no longer theirs. */
export type Feed =
  /** `owned`: the engine created the source (a source plugin) and disposes it when it stops. */
  | { readonly kind: 'video'; readonly source: VideoSource; readonly scheduler: FrameScheduler; readonly owned: boolean }
  | { readonly kind: 'canvas'; readonly canvas: HTMLCanvasElement | OffscreenCanvas; raf: number }
  | { readonly kind: 'still'; readonly image: FrameImage; raf: number }
  | { readonly kind: 'offline'; readonly source: OfflineVideoSource }
  | { readonly kind: 'push' }

/** Frames between two checks that a live canvas is still readable (it can become tainted at any time). */
export const CANVAS_CHECK_FRAMES = 60
/** An offline video more than this late (ms) runs slower than real time from there instead of rushing to catch up. */
export const OFFLINE_LATE_MS = 100

/** What the loops use of the engine. */
export interface FeedHost {
  /** The engine's current feed. */
  readonly feed: Feed | undefined
  readonly disposed: boolean
  readonly tracking: Pick<TrackingHub, 'submit' | 'track' | 'starting' | 'active' | 'configVersion'>
  readonly view: Pick<EngineView, 'setFrame' | 'beginFrame'>
  readonly outputs: Pick<Outputs, 'hold'>
  /** Params, tracking data, layer updates and rendering of one frame (`now`: its clock time, `start`: when its work began). */
  draw(time: number, now: number, start: number): void
  /** Main-thread time of the tracker call of the frame about to be drawn (ms), for the stats. */
  trackedIn(ms: number): void
  /** One frame of a file source: tracked, then drawn once the scripts answered the previous one (spec §12.1). */
  fileFrame(feed: Feed, image: FrameImage, time: number): Promise<void>
  /** Resolves once every script has answered (file regime); `undefined` when none is busy. */
  scriptsSettled(): Promise<unknown> | undefined
  /** The source cannot be read any more: reported, and cleared when it cannot recover. */
  failed(feed: Feed, error: unknown): void
  /** An `OfflineVideoSource` rendered its last frame (`engine.on('sourceEnd')`). */
  ended(frames: number, time: number): void
  /** Stops rendering the current source (`engine.clearSource()`). */
  clearSource(): void
  /** A 2D context to check that images can be read (none where `OffscreenCanvas` is missing). */
  scratch(): OffscreenCanvasRenderingContext2D | undefined
  warn(code: OuafWarningCode, message: string): void
}

/** A canvas the host draws into (live regime): read on every animation frame. */
export function runCanvas(host: FeedHost, feed: Extract<Feed, { kind: 'canvas' }>): void {
  let frames = 0
  const tick = (now: number) => {
    if (host.feed !== feed) return
    feed.raf = requestAnimationFrame(tick)
    const start = performance.now()
    try {
      // It may have been tainted since the last check (drawn from another origin): WebGL would refuse it silently.
      if (++frames % CANVAS_CHECK_FRAMES === 0) assertReadable(feed.canvas, () => host.scratch())
      host.view.setFrame(feed.canvas)
      const submitted = performance.now()
      host.tracking.submit(feed.canvas, now, now / 1000)
      const tracked = performance.now()
      host.trackedIn(tracked - submitted)
      host.view.beginFrame()
      host.draw(now / 1000, now, start + (tracked - submitted))
    } catch (error) {
      host.failed(feed, error)
    }
  }
  feed.raf = requestAnimationFrame(tick)
}

/**
 * A still image (file regime): tracked once (IMAGE mode), again when the tracking configuration changes, and
 * rendered on every animation frame so that animations and transitions play, each frame once the scripts have
 * answered the previous one (spec §12.1). Time is the time since the source was set.
 */
export async function runStill(host: FeedHost, feed: Extract<Feed, { kind: 'still' }>): Promise<void> {
  let tracked = -1
  let t0 = -1
  while (host.feed === feed) {
    const now = await new Promise<number>((resolve) => (feed.raf = requestAnimationFrame(resolve)))
    if (host.feed !== feed) return
    const tracking = host.tracking
    const starting = tracking.starting
    if (starting) await starting.catch(() => {})
    if (tracking.active && tracking.configVersion !== tracked) {
      tracked = tracking.configVersion
      await tracking.track(feed.image, now, t0 < 0 ? 0 : (now - t0) / 1000, true)
      if (host.feed !== feed) return
    }
    const scripts = host.scriptsSettled()
    if (scripts) {
      await scripts
      if (host.feed !== feed) return
    }
    // The clock starts with the first frame shown (switching the tracker to IMAGE mode can take a while).
    if (t0 < 0) t0 = Math.max(now, performance.now())
    const time = Math.max(0, now - t0) / 1000
    const start = performance.now()
    try {
      host.view.beginFrame()
      host.draw(time, now, start)
    } catch (error) {
      host.failed(feed, error)
    }
  }
}

/** Renders every frame of an offline video, paced at `source.rate` (file regime). */
export async function runOffline(host: FeedHost, feed: Feed, source: OfflineVideoSource): Promise<void> {
  let frames = 0
  let last = 0
  // Pacing reference: media time `t0` is due at wall-clock `wall0`.
  let t0 = Number.NaN
  let wall0 = 0
  let rate = source.rate
  try {
    for (;;) {
      const frame = await source.read()
      if (host.feed !== feed) return frame?.close()
      if (!frame) {
        if (source.loop && frames > 0 && !source.disposed) {
          source.restart()
          t0 = Number.NaN
          continue
        }
        host.ended(frames, last)
        return
      }
      try {
        const now = performance.now()
        if (Number.isNaN(t0) || frame.time < last || source.rate !== rate) {
          t0 = frame.time
          wall0 = now
          rate = source.rate
        } else if (Number.isFinite(rate)) {
          const due = wall0 + ((frame.time - t0) * 1000) / rate
          // Late (a slow device): run slower than real time from here instead of rushing to catch up.
          if (now - due > OFFLINE_LATE_MS) {
            t0 = frame.time
            wall0 = now
          } else if (due - now > 1) await sleep(due - now)
        } else await yieldToBrowser()
        if (host.feed !== feed) return
        await host.fileFrame(feed, frame.image, frame.time)
      } finally {
        frame.close()
      }
      frames++
      last = frame.time
    }
  } catch (error) {
    if (host.feed === feed) host.failed(feed, error)
  }
}

/** Renders and encodes every frame of `clip` (`engine.export`), as fast as the device can. */
export async function runExport(
  host: FeedHost,
  feed: Feed,
  clip: OfflineVideoSource,
  options: ExportOptions,
  cancelled: () => boolean,
): Promise<Blob> {
  const surface = host.outputs.hold()
  let encoder: FrameEncoder | undefined
  const stopped = () => {
    if (host.disposed) return disposedError('The engine')
    return new OuafError('aborted', cancelled() ? 'The export was cancelled.' : 'The export stopped: another source was set.')
  }
  const frameRate = clip.duration > 0 ? clip.frameCount / clip.duration : 30
  const audio = options.audio === false ? undefined : clip.audioSamples()
  if (options.audio !== false && clip.audioError) host.warn('export-no-audio', `${clip.label}: the audio track cannot be copied (${clip.audioError}); the export has no sound.`)
  let frames = 0
  let last = 0
  try {
    for (;;) {
      const frame = await clip.read()
      if (host.feed !== feed) {
        frame?.close()
        throw stopped()
      }
      if (!frame) break
      try {
        await host.fileFrame(feed, frame.image, frame.time)
        if (host.feed !== feed) throw stopped()
        // Sized from the first frame rendered: the render size of the clip.
        encoder ??= await FrameEncoder.create(surface.canvas.width, surface.canvas.height, frameRate, options)
        if (host.feed !== feed) throw stopped()
        await encoder.encode(surface.canvas, frame.time)
      } finally {
        frame.close()
      }
      frames++
      last = frame.time
      if (options.onProgress) {
        try {
          options.onProgress({ frame: frames, frames: clip.frameCount, time: frame.time })
        } catch (error) {
          host.warn('listener', `An export progress callback threw: ${String(error)}`)
        }
      }
      if (host.feed !== feed) throw stopped()
    }
    if (!encoder) throw new OuafError('unsupported', `${clip.label} gave no frame to export.`)
    const blob = await encoder.finish(clip.duration, audio)
    if (host.feed !== feed) throw stopped()
    host.ended(frames, last)
    return blob
  } catch (error) {
    // A decoding or encoding failure ends the export and the source with it.
    if (host.feed === feed) host.clearSource()
    throw error
  } finally {
    surface.release()
    encoder?.close()
  }
}

/**
 * File regime (spec §12.1): resolves once every script of `stack` has answered `setup` and the last frame it was
 * sent, so that the answer to frame N is applied at frame N + 1 on every run; `undefined` when none is busy. The
 * watchdog (spec §12.7) bounds the wait: a script that does not answer is stopped, and the frame is rendered without it.
 */
export function scriptsSettled(stack: readonly Pick<FilterInstance, 'host'>[]): Promise<unknown> | undefined {
  let waits: Array<Promise<void>> | undefined
  for (let i = 0; i < stack.length; i++) {
    const settled = stack[i]!.host?.settled()
    if (settled) (waits ??= []).push(settled)
  }
  return waits && Promise.all(waits)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Lets the page handle input and paint between frames rendered as fast as possible. */
function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
