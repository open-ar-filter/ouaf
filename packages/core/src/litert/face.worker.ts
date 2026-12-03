/**
 * The LiteRT.js face tracker's worker (docs/decisions/tracking-worker.md): detection, landmarks and blendshapes run
 * here, crops on WebGL2 on an `OffscreenCanvas` (2D canvas fallback), so that the page only captures frames.
 *
 * Loading LiteRT.js 2.6.0 in a module worker: its loader runs the Emscripten script with `importScripts`, which
 * throws in module workers. The script is fetched first (asynchronously, the build chosen as LiteRT.js would) and
 * `importScripts` is replaced, for the duration of the load, by an indirect `eval` of that text in the global scope,
 * which is what `importScripts` does. `Module.locateFile` (Emscripten's own hook) points it at the `.wasm` next to
 * the script, since in a worker it would resolve it against this worker's URL.
 *
 * Threaded build (`InitMessage.threads` > 1, #169), only where this worker is cross-origin isolated: its pthreads are
 * nested workers that the Emscripten script starts on its own URL, which it takes from `self.location` (this worker's
 * script). `Worker` is wrapped so that workers named `em-pthread` load the Emscripten script instead (the spike's
 * third shim); they are classic workers, where it runs as is.
 */
import { supportsFeature } from '@litertjs/core'
import { createPipeline, createPipelineResult, type Pipeline } from './pipeline.ts'
import { BLENDSHAPES_STRIDE, LANDMARKS_STRIDE } from '../face.ts'
import { RESULT_FLOATS, type FrameMessage, type FromWorker, type InitMessage, type StreamMessage, type ToWorker } from './protocol.ts'

/** The dedicated worker global scope, typed loosely (the project compiles against the DOM lib only). */
interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void
  addEventListener(type: 'message', listener: (e: MessageEvent<ToWorker>) => void): void
  importScripts?: (...urls: string[]) => void
  Module?: { locateFile(path: string): string }
  Worker?: typeof Worker
  crossOriginIsolated?: boolean
}
const scope = self as unknown as WorkerScope
const post = (message: FromWorker, transfer: Transferable[] = []) => scope.postMessage(message, transfer)
const errorText = (err: unknown): string => (err instanceof Error ? (err.cause ? `${err.message} ${errorText(err.cause)}` : err.message) : String(err))

let pipeline: Pipeline | undefined
/** Warnings not reported yet: sent with `ready`, then with the next result (WebGL context lost). */
const pending: string[] = []
const result = createPipelineResult()

scope.addEventListener('message', (e) => {
  const msg = e.data
  if (msg.type === 'init') void init(msg)
  else if (msg.type === 'frame') onFrame(msg)
  else if (msg.type === 'stream') openStream(msg)
})

/**
 * Camera frames read here straight from the track (`StreamMessage`): the newest one is kept (older ones are closed at
 * once, so that the camera never waits for us), and a frame message without a frame runs on it.
 */
interface CameraStream {
  readonly reader: ReadableStreamDefaultReader<VideoFrame>
  latest: VideoFrame | undefined
  waiting: ((frame: VideoFrame | undefined) => void) | undefined
  done: boolean
}
let stream: CameraStream | undefined

function openStream(msg: StreamMessage): void {
  closeStream()
  const s: CameraStream = { reader: msg.readable.getReader(), latest: undefined, waiting: undefined, done: false }
  stream = s
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await s.reader.read()
        if (done || stream !== s) {
          value?.close()
          break
        }
        const waiting = s.waiting
        s.waiting = undefined
        if (waiting) waiting(value)
        else {
          s.latest?.close()
          s.latest = value
        }
      }
    } catch {
      // The track ended or the stream was cancelled.
    }
    s.done = true
    s.waiting?.(undefined)
    s.waiting = undefined
  })()
}

function closeStream(): void {
  const s = stream
  stream = undefined
  if (!s) return
  s.latest?.close()
  s.latest = undefined
  s.waiting?.(undefined)
  s.waiting = undefined
  s.reader.cancel().catch(() => {})
}

/** The newest camera frame, or the next one; undefined once the stream has ended. */
function nextStreamFrame(): Promise<VideoFrame | undefined> {
  const s = stream
  if (!s || s.done) return Promise.resolve(undefined)
  const latest = s.latest
  s.latest = undefined
  if (latest) return Promise.resolve(latest)
  return new Promise((resolve) => (s.waiting = resolve))
}

/** Why a camera frame cannot stand for the element's (another size, or rotated / flipped by metadata), if so. */
function streamMismatch(frame: VideoFrame, width: number, height: number): string | undefined {
  const meta = frame as VideoFrame & { rotation?: number; flip?: boolean }
  if (meta.rotation || meta.flip) return `the camera's frames are ${meta.rotation ? `rotated by ${meta.rotation}°` : 'flipped'}`
  if (frame.displayWidth !== width || frame.displayHeight !== height) return `the camera's frames are ${frame.displayWidth}×${frame.displayHeight}, the video ${width}×${height}`
  return undefined
}

/**
 * Why LiteRT.js's threaded build cannot run here, if so. WebKit reports `crossOriginIsolated` from the worker script's
 * own headers, true in a worker of a page that is not isolated, which has no `SharedArrayBuffer` (webkit-compat.md).
 */
async function threadsUnavailable(): Promise<string | undefined> {
  if (scope.crossOriginIsolated !== true || typeof SharedArrayBuffer !== 'function') return 'the worker is not cross-origin isolated (COOP and COEP headers)'
  if (typeof scope.Worker !== 'function') return 'workers cannot start workers in this browser'
  if (!(await supportsFeature('relaxedSimd'))) return 'the threaded build needs relaxed SIMD'
  return undefined
}

/** Makes `loadLiteRt` work in a module worker (see above); returns the URL to give it. */
async function prepareLoader(assetsBaseUrl: string, threaded: boolean): Promise<{ url: string; restore(): void }> {
  const base = new URL('litert/wasm/', assetsBaseUrl).href
  const name = threaded ? 'litert_wasm_threaded_internal.js' : (await supportsFeature('relaxedSimd')) ? 'litert_wasm_internal.js' : 'litert_wasm_compat_internal.js'
  const url = new URL(name, base).href
  const res = await fetch(url)
  if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error(`Could not download ${url}: HTTP ${res.status}.`)
  const text = `${await res.text()}\n//# sourceURL=${url}`
  const original = scope.importScripts
  scope.importScripts = (...urls: string[]) => {
    for (const u of urls) {
      if (u !== url) throw new Error(`Unexpected script ${u} (expected ${url}).`)
      // Indirect eval: global scope, sloppy mode, like a classic script (its top-level `var`s become globals).
      ;(0, eval)(text)
    }
  }
  scope.Module = { locateFile: (path: string) => new URL(path, base).href }
  // Kept for the worker's life: pthreads may start after the load. No other worker is started here.
  if (threaded && scope.Worker) {
    const NativeWorker = scope.Worker
    scope.Worker = class extends NativeWorker {
      constructor(script: string | URL, options?: WorkerOptions) {
        super(options?.name === 'em-pthread' ? url : script, options)
      }
    }
  }
  return {
    url,
    restore() {
      if (original) scope.importScripts = original
      else delete scope.importScripts
      delete scope.Module
    },
  }
}

function hasWebGl2(): boolean {
  try {
    return new OffscreenCanvas(1, 1).getContext('webgl2') !== null
  } catch {
    return false
  }
}

async function init(msg: InitMessage): Promise<void> {
  try {
    if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas is not available in workers in this browser.')
    let crop = msg.crop
    if (crop === 'gpu' && !hasWebGl2()) {
      pending.push('No WebGL2 on OffscreenCanvas in workers here: face crops on a 2D canvas (slower).')
      crop = 'canvas'
    }
    const threads = Math.max(1, Math.trunc(msg.threads) || 1)
    const unavailable = threads > 1 ? await threadsUnavailable() : undefined
    if (unavailable) throw new Error(`No wasm threads here: ${unavailable}.`)
    const loader = await prepareLoader(msg.assetsBaseUrl, threads > 1)
    try {
      pipeline = await createPipeline({ assetsBaseUrl: msg.assetsBaseUrl, crop, readback: msg.readback, liteRtUrl: loader.url, threads }, (w) => pending.push(w))
    } finally {
      loader.restore()
    }
    post({ type: 'ready', crop: pipeline.crop, readback: pipeline.readback, threads, warnings: pending.splice(0) })
  } catch (err) {
    post({ type: 'error', message: errorText(err) })
  }
}

const wallNow = (): number => performance.timeOrigin + performance.now()
/** A frame received while a run is in progress: the newest one, run next. */
let next: { msg: FrameMessage; receivedAt: number } | undefined
let running = false
/** When the last result was posted: the worker is idle from then until the next run starts. */
let lastPostedAt = Number.NaN

function onFrame(msg: FrameMessage): void {
  const receivedAt = wallNow()
  if (!running) {
    void run(msg, receivedAt)
    return
  }
  // Busy: keep the newest frame only. A reset asked by the dropped one carries over.
  if (next) {
    msg.reset ||= next.msg.reset
    drop(next.msg)
  }
  next = { msg, receivedAt }
}

/** Returns a frame that will not run, with its buffer. */
function drop(msg: FrameMessage): void {
  msg.frame?.close()
  const now = wallNow()
  post(
    {
      type: 'result',
      id: msg.id,
      buffer: msg.buffer,
      count: 0,
      hasBlendshapes: false,
      frame: msg.id,
      dropped: true,
      timings: { detectMs: NaN, uploadMs: NaN, cropMs: NaN, readMs: NaN, convertMs: NaN, landmarksMs: NaN, blendshapesMs: NaN },
      warnings: [],
      receivedAt: now,
      startedAt: now,
      idleMs: NaN,
      postedAt: now,
    },
    [msg.buffer],
  )
}

async function run(msg: FrameMessage, receivedAt: number): Promise<void> {
  // A frame to read from a camera stream that is closed: the page posted it before it learned that the stream's
  // frames cannot stand for the element's (`streamUnusable`, answered to the frame before). It never runs, as a frame
  // replaced by a newer one; the page sends the next ones with their image. A stream that ended is an error, below.
  if (!msg.frame && !stream) {
    drop(msg)
    return
  }
  running = true
  const startedAt = wallNow()
  const idleMs = startedAt - Math.max(lastPostedAt, receivedAt)
  const out = new Float32Array(msg.buffer)
  // As many faces as the buffer holds.
  const maxFaces = Math.min(msg.maxFaces, Math.floor(out.length / RESULT_FLOATS))
  let error: string | undefined
  let unusable: string | undefined
  const frame = msg.frame ?? (await nextStreamFrame())
  try {
    if (!pipeline) throw new Error('The face tracker is not ready.')
    if (!frame) throw new Error('The camera stream has ended.')
    if (!msg.frame) unusable = streamMismatch(frame as VideoFrame, msg.width, msg.height)
    if (unusable) {
      closeStream()
      result.count = 0
      result.hasBlendshapes = false
    } else {
      if (msg.reset) pipeline.reset()
      await pipeline.run(frame, msg.width, msg.height, { blendshapes: msg.blendshapes, maxFaces, frame: msg.id, exact: msg.exact ?? false }, result)
    }
  } catch (err) {
    result.count = 0
    result.hasBlendshapes = false
    result.frame = msg.id
    error = errorText(err)
  } finally {
    frame?.close()
  }
  if (unusable) result.frame = msg.id
  const count = Math.min(result.count, maxFaces)
  for (let i = 0; i < count; i++) {
    out.set(result.landmarks.subarray(i * LANDMARKS_STRIDE, (i + 1) * LANDMARKS_STRIDE), i * RESULT_FLOATS)
    out.set(result.blendshapes.subarray(i * BLENDSHAPES_STRIDE, (i + 1) * BLENDSHAPES_STRIDE), i * RESULT_FLOATS + LANDMARKS_STRIDE)
  }
  lastPostedAt = wallNow()
  post(
    {
      type: 'result',
      id: msg.id,
      frame: result.frame,
      buffer: msg.buffer,
      count,
      hasBlendshapes: result.hasBlendshapes,
      timings: { ...(pipeline?.timings ?? { detectMs: NaN, uploadMs: NaN, cropMs: NaN, readMs: NaN, convertMs: NaN, landmarksMs: NaN, blendshapesMs: NaN }) },
      warnings: pending.splice(0),
      receivedAt,
      startedAt,
      // Idle before this run: waiting for a frame from the page (not counted for a queued frame).
      idleMs: Number.isNaN(idleMs) ? 0 : Math.max(0, idleMs),
      postedAt: lastPostedAt,
      ...(error ? { error } : {}),
      ...(unusable ? { streamUnusable: unusable } : {}),
    },
    [msg.buffer],
  )
  running = false
  const queued = next
  next = undefined
  if (queued) void run(queued.msg, queued.receivedAt)
}
