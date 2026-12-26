# Embedding Ouaf in a page

This guide is for **hosts**: sites and apps that put the Ouaf engine (`@ouaf/core`) in a page and run filters on a
camera, a video or images. To write a filter, read [`AUTHORING.md`](../AUTHORING.md) instead; to change the engine,
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

[`examples/minimal/`](../examples/minimal) is the page of the first section, built by CI: its files are quoted here,
and `packages/core/test/embedding-guide.test.ts` checks that the quotes match them and that every TypeScript sample
of this guide type-checks against `@ouaf/core`.

> **Status: no release yet.** The packages are not published on npm ([#57](https://github.com/open-ar-filter/ouaf/issues/57)):
> they export their TypeScript sources, and the way that works today is a workspace of a clone of this repository,
> as `examples/minimal` is. What #57 will change is marked **#57** below: `npm install @ouaf/core`, built JavaScript
> with type declarations, a built worker file, a way to get the face models, the notices inside the packages.
> Web components ([#56](https://github.com/open-ar-filter/ouaf/issues/56)) will be the short path for pages that
> only need a filter and its controls.

## 1. The minimal page

From `npm install` to a filter on the camera: a canvas, the engine's files served under one URL, three calls.

What the browser needs: WebGL2; a secure context (HTTPS, or `localhost`) for the camera; module workers and
`OffscreenCanvas` for the fast face tracker (without them the engine falls back to MediaPipe on the main thread).
Recordings and exports use WebCodecs where the browser has it, `MediaRecorder` otherwise.

The page has a canvas, sized with CSS (the engine renders at the source's resolution and keeps its aspect ratio,
`fit: 'cover'` by default), and a button, since iOS opens the camera only from a user gesture
([`index.html`](../examples/minimal/index.html), with its Content-Security-Policy, see
[section 10](#10-csp-and-privacy-checklist)):

```html
<canvas id="view"></canvas>
<p><button id="start">Start the camera</button> <output id="status"></output></p>
<script type="module" src="./src/main.ts"></script>
```

The script ([`src/main.ts`](../examples/minimal/src/main.ts)):

```ts ouaf=file:examples/minimal/src/main.ts
import { CameraError, CameraSource, createEngine } from '@ouaf/core'

const canvas = document.querySelector<HTMLCanvasElement>('#view')!
const start = document.querySelector<HTMLButtonElement>('#start')!
const status = document.querySelector<HTMLOutputElement>('#status')!

// `ouaf/` holds the files of scripts/copy-engine-files.ts; relative URLs resolve against the page.
const engine = createEngine({ canvas, assetsBaseUrl: 'ouaf/' })
engine.on('stats', (s) => (status.value = `${Math.round(s.fps)} fps, face tracking ${Math.round(s.trackingHz)} Hz`))
engine.on('warning', (w) => console.warn(`[ouaf] ${w.code}: ${w.message}`))
engine.on('error', (e) => (status.value = e.message))

let camera: CameraSource | undefined

// The camera opens on a user gesture (iOS asks for one).
start.addEventListener('click', async () => {
  start.disabled = true
  try {
    camera ??= await CameraSource.open({ facingMode: 'user' })
    await engine.setSource(camera)
    // Built by `ouaf pack` from filters/glasses (package.json, `copy-files`).
    await engine.addFilter('filters/glasses.ouaf')
  } catch (error) {
    status.value = error instanceof CameraError ? `Camera: ${error.code}` : String(error)
    start.disabled = false
  }
})
```

`createEngine` takes the canvas and `assetsBaseUrl`, the URL the engine's own files are served under
([section 2](#2-the-files-to-serve)). Its other options (`EngineOptions` in
[`engine.ts`](../packages/core/src/engine/engine.ts)) are documented one by one: `maxFaces` (1 to 16, default 1),
`fit`, `scale` or `width` and `height` (internal resolution), `trackerBackend`, `sandboxUrl`
([section 10](#10-csp-and-privacy-checklist)), `adaptation` and `adaptiveResolution` (device adaptation, spec §16),
`seed`, `plugins`.

Filters are served as `.ouaf` packages, built with `npx ouaf pack <folder>` ([`AUTHORING.md`](../AUTHORING.md)
section 17); a folder URL (`filters/glasses/`) works too, for development.

Run the example from a clone:

```sh
npm ci
npm run fetch-models                         # the face models (once), see section 2
npm run dev -w @ouaf/example-minimal         # http://localhost:5173/; a phone needs HTTPS (see the playground)
npm run build -w @ouaf/example-minimal       # examples/minimal/dist/, a static site
```

`dev` and `build` first run `copy-files`: the engine's files into `public/ouaf/`, and `filters/glasses` packed into
`public/filters/glasses.ouaf`.

## 2. The files to serve

The engine fetches its runtimes, decoders, models and built-in resources at run time from `assetsBaseUrl`, never
from a CDN ([`docs/privacy.md`](privacy.md)). Serve these paths under it:

| Path under `assetsBaseUrl` | Files | Copied from | Fetched |
|---|---|---|---|
| `litert/wasm/` | `litert_wasm_internal.{js,wasm}`, `litert_wasm_compat_internal.{js,wasm}`, `litert_wasm_threaded_internal.{js,wasm}` | `@litertjs/core/wasm/` | when face tracking starts (LiteRT.js backend, in a worker); the `_compat_` build where relaxed SIMD is missing; the `_threaded_` build only on a cross-origin isolated page (below) |
| `mediapipe/wasm/` | `vision_wasm_internal.{js,wasm}` | `@mediapipe/tasks-vision/wasm/` | when MediaPipe is measured, chosen or the fallback |
| `models/` | `face_detector.tflite`, `face_landmarks_detector.tflite`, `face_blendshapes.tflite` (LiteRT.js); `face_landmarker.task` (MediaPipe) | `npm run fetch-models` (below) | with face tracking |
| `draco/` | `draco_wasm_wrapper.js`, `draco_decoder.wasm` | `three/examples/jsm/libs/draco/gltf/` | by a filter with a Draco-compressed model |
| `basis/` | `basis_transcoder.{js,wasm}` | `three/examples/jsm/libs/basis/` | by a filter with a Basis-encoded KTX2 image |
| `builtins/fonts/`, `builtins/luts/` | `*.woff2`, `*.cube` | `@ouaf/builtins/assets/` | by a filter that uses a `builtin:` font or LUT |

Serve `.wasm` files as `application/wasm` (streaming compilation), and answer a missing file with a 404 rather than
an application's fallback page (the engine detects an HTML page, but the message is clearer). Nothing else is required
of the server; cross-origin isolation is optional (below).

### Cross-origin isolation (optional)

On a page that is cross-origin isolated, the face tracker also measures LiteRT.js's threaded build, and keeps it where
it is faster ([#169](https://github.com/open-ar-filter/ouaf/issues/169): on a mid-range phone, 2 threads track about
30 % faster). The engine runs the same without it. To isolate the page:

- Send the page with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or
  `credentialless`). Every cross-origin resource of the page then needs CORP or CORS, and COOP cuts the link between
  the page and the popups it opens (OAuth, payment windows). An engine inside an iframe needs the whole frame tree
  isolated, and `allow="cross-origin-isolated"` on its iframe.
- Serve the face tracker's worker script (as your bundler emits it) and `litert/wasm/litert_wasm_threaded_internal.js`
  with COEP too: the threads are workers started on that file.
- A sandbox from another site (`sandboxUrl`, [section 10](#10-csp-and-privacy-checklist)): serve it with
  `SANDBOX_HEADERS`, which include COEP and CORP. The default `srcdoc` sandbox needs nothing.
- With a CSP header on the worker's response, `worker-src` must allow the origin of `assetsBaseUrl`.

Filter scripts get no shared memory either way: the script runtime removes `SharedArrayBuffer`, `Atomics` and
`WebAssembly` where the browser isolates the sandbox with the page ([`SECURITY.md`](../SECURITY.md#the-sandbox-on-a-site-of-its-own)).

**Licences.** These files, and the code your bundler takes from `@ouaf/core`, are third-party components you
redistribute: keep the two files listed in
[`THIRD-PARTY-NOTICES.md`, "What a host that serves these files must keep"](../THIRD-PARTY-NOTICES.md#what-a-host-that-serves-these-files-must-keep)
next to them (the example copies them to the root of `assetsBaseUrl`).

### A copy script

[`examples/minimal/scripts/copy-engine-files.ts`](../examples/minimal/scripts/copy-engine-files.ts) copies exactly
these files into `public/ouaf/`, resolving each from `@ouaf/core` and its dependencies, so that it works wherever npm
puts them. It is independent of the bundler: copy it into your project and serve its output folder as it is. The
playground does the same in [`apps/playground/vite.config.ts`](../apps/playground/vite.config.ts) (served in dev,
emitted by the build), and `ouaf preview` in [`packages/cli/src/preview.ts`](../packages/cli/src/preview.ts).

### The face models

No package ships the face models yet. `npm run fetch-models`, at the root of a clone, downloads MediaPipe's
`face_landmarker.task` (Apache-2.0, pinned by SHA-256 in
[`apps/playground/scripts/fetch-models.ts`](../apps/playground/scripts/fetch-models.ts)), checks it, and extracts the
three TFLite models LiteRT.js runs into `apps/playground/models/`. The example's copy script takes them from there
(or from `OUAF_MODELS`). Without them, the engine runs without face tracking: it emits a `tracker-fallback`
warning for each backend that cannot start, then an `error` ("No face tracker could start"), and face filters draw
nothing.

**#57** decides how hosts get them: a package, or an `ouaf` command that downloads and checks them.

### Vite

The example's [`vite.config.ts`](../examples/minimal/vite.config.ts) is all Vite needs:

```ts ouaf=file:examples/minimal/vite.config.ts
import { defineConfig } from 'vite'

// What a Vite host needs for `@ouaf/core` (docs/embedding.md). The engine's files are copied into public/ouaf/ by
// scripts/copy-engine-files.ts: Vite serves them as they are.
export default defineConfig({
  // Relative URLs in the build: dist/ can be served from any path.
  base: './',
  // The face tracker's worker is an ES module worker that loads parts of itself lazily, which the default `iife`
  // format of worker bundles cannot do.
  worker: { format: 'es' },
  // Imported only by that worker, so found only once it starts: pre-bundled at start, else the dev server reloads the
  // page then.
  optimizeDeps: { include: ['@litertjs/core'] },
})
```

The build also emits three.js's own copies of the Draco and Basis decoders into `assets/` (three's loaders point
at them by default); the engine does not use them, it fetches those of `assetsBaseUrl`.

### Other bundlers: the face tracker's worker

The LiteRT.js tracker starts its worker with `new Worker(new URL('./face.worker.ts', import.meta.url), { type:
'module' })`, a pattern Vite and webpack 5 turn into a separate script. Bundlers that do not (Rolldown, esbuild)
bundle `@ouaf/core/face-worker` as an entry of its own and give the engine a tracker that starts it, as
`ouaf preview` does ([`page.ts`](../packages/cli/src/preview/page.ts)); the tracker installed last replaces the
built-in one:

```ts ouaf=snippet
import { createDefaultFaceTracker, createEngine, type OuafPlugin } from '@ouaf/core'

// face-worker.js: your bundle of `@ouaf/core/face-worker`, served next to the page.
const faceTracker: OuafPlugin = {
  name: 'host-face-tracker',
  version: '1.0.0',
  setup(api) {
    const createWorker = () => new Worker(new URL('face-worker.js', document.baseURI), { type: 'module', name: 'ouaf-face-tracker' })
    api.registerTracker(createDefaultFaceTracker({ liteRt: { createWorker } }))
  },
}
const engine = createEngine({ canvas, assetsBaseUrl: 'ouaf/', plugins: [faceTracker] })
```

**#57** plans to ship that worker built, so that no bundler has to understand the pattern.

## 3. Sources

`engine.setSource(input)` sets what the engine renders and tracks. Sources come in two regimes (spec §12.1):

- **live**: a camera, a playing video, a canvas the page draws into. Frames are rendered as they come, with the latest
  tracking result;
- **file**: a still image, an `OfflineVideoSource`, frames pushed with `engine.pushFrame(frame, time)`. Each frame
  waits for its own tracking result and for the filters' scripts, time is the media time and random choices are
  seeded: the same input gives the same images, whatever the device's speed.

```ts ouaf=snippet
import { CameraSource, OfflineVideoSource, VideoFileSource } from '@ouaf/core'

// Live
const rear = await CameraSource.open({ facingMode: 'environment', width: 1280, height: 720 })
await engine.setSource(rear)
await engine.setSource(await VideoFileSource.open('clips/demo.mp4', { loop: true }))
await engine.setSource(document.querySelector('video')!) // a <video> the page plays
await engine.setSource(document.querySelector('canvas#drawing')!, { mirror: false })

// File
await engine.setSource(document.querySelector('img')!)
const clip = await OfflineVideoSource.open(file) // a File, a Blob, bytes or a URL of an MP4 or MOV
await engine.setSource(clip)
engine.on('sourceEnd', ({ frames, time }) => console.log(`${frames} frames, ${time} s`))
```

`CameraSource.open` mirrors the front camera (and desktop webcams) by default (`mirror: 'auto'`), and rejects with a
`CameraError` whose `code` says why: `insecure-context`, `not-supported`, `permission-denied`, `not-found`, `in-use`,
`overconstrained`, `aborted`, `unknown`. A camera that is busy (closed by another page a moment before) is asked
again a few times first. `engine.clearSource()` stops rendering and keeps the last image.

A source the page passes stays the page's: the engine never stops it, not even in `dispose()`
([section 9](#9-dispose)). `setSource` throws `IncompatibleSourceError` for what it cannot read: an unsupported
object, a disposed source, the engine's own canvas, an image without pixels, a cross-origin image or canvas that is
not CORS-enabled.

## 4. Filters

`engine.addFilter(src, params?)` loads a filter, checks it (the same validator as `ouaf validate`, plus the engine
version and the plugins it requires) and puts it on top of the stack. It accepts a URL of a `.ouaf` package, a URL of
a filter folder or of its `manifest.json`, a package as a `Blob`, `File`, `ArrayBuffer` or `Uint8Array`, or a
`FilterSource` (`memorySource`, `urlSource`, `packageSource`). A package served under another name than `*.ouaf`
loads with `fetchPackage(url)`.

Before the filter joins the stack, the engine also compiles its GPU programs and uploads its images, a little at a
time between the frames of the stack already drawn: the promise resolves once the filter can be drawn without a
stall, also the first time a face appears or a hidden layer is shown. `setFilters` does the same for the new stack
before it swaps it in.

```ts ouaf=snippet
const glasses = await engine.addFilter('filters/glasses.ouaf', { size: 1.1 }) // initial params
const picked = await engine.addFilter(file) // a .ouaf the user picked
glasses.enabled = false // stays loaded, not drawn
glasses.moveTo(0) // drawn first within each stage
picked.remove()

// Replace the whole stack: loaded in parallel, swapped in one frame; on failure the old stack stays.
const stack = await engine.setFilters([
  'filters/vintage.ouaf',
  { src: 'filters/glasses.ouaf', params: { mustache: false } },
])
console.log(stack.map((f) => f.id), engine.filters.length)
```

A filter that lists a plugin in `requires.plugins` loads only on an engine where that plugin is installed
(`MissingPluginError` otherwise). The project's official plugins are packages of their own, installed like any
plugin; today, `@ouaf/caricature` (the `caricature` face morph):

```ts ouaf=snippet
import { createEngine } from '@ouaf/core'
import { caricaturePlugin } from '@ouaf/caricature'

const engine = createEngine({ canvas, assetsBaseUrl: 'ouaf/', plugins: [caricaturePlugin] })
```

A handle (`FilterHandle`) gives the filter's `manifest`, its validation `warnings`, `params`, `presets`, its position
(`index`), and `suspended` (hidden by device adaptation, [section 6](#6-events-and-messages)). The same filter can be
added twice: `key` tells the instances apart.

## 5. Parameters

A filter's parameters are declared in its manifest (`manifest.params`: type, default, bounds, label, group), which is
enough to build controls; **#56** will generate them (`<ouaf-filter-controls>`).

```ts ouaf=snippet
const params = filter.manifest.params ?? {}
for (const [name, def] of Object.entries(params)) {
  if (def.type !== 'number') continue
  const label = typeof def.label === 'string' ? def.label : (def.label?.['en'] ?? name)
  const input = Object.assign(document.createElement('input'), { type: 'range', title: label })
  input.min = String(def.min ?? 0)
  input.max = String(def.max ?? 1)
  input.step = def.step === undefined ? 'any' : String(def.step)
  input.value = String(filter.params[name])
  input.addEventListener('input', () => filter.setParam(name, input.valueAsNumber))
  document.body.append(input)
}

filter.setParams({ size: 1.2, mustache: false }, { transition: 0 }) // all or nothing, no animation
filter.applyPreset(filter.presets[0]!)
filter.setOptions('country', { fr: 'France', de: 'Deutschland' }) // a select declared with options: { from: "host" }
filter.setParam('photo', file) // an asset param: a File or Blob the user picked
filter.on('paramChange', ({ name, previous, value }) => console.log(name, previous, '→', value))
```

`setParam` validates at once and throws `InvalidParamError` (`reason`: `range`, `type`, `enum`, `unknown-param`…)
for an invalid value, which is never clamped or fixed; a valid one is applied at the start of the next frame, animated
over the parameter's `transition`. The file of an `asset` parameter is checked on its content once loaded: a refused
file is reported on `engine.on('error')` and the parameter keeps its previous file.

## 6. Events and messages

`engine.on(name, listener)` returns a function that unsubscribes (`engine.off` too). Listeners run synchronously; a
listener that throws does not stop the others, its error becomes a `warning`.

| Event | Payload | When |
|---|---|---|
| `stats` | `EngineStats`: `fps`, `trackingHz`, `faces`, `frameMs`, `tracker`, `width`, `height`, `renderScale`… | about once a second while frames are rendered |
| `warning` | `EngineWarning`: `code`, `message`, `filter` | something the engine worked around ([section 8](#8-errors-and-warnings)) |
| `error` | `Error` (an `OuafError` with a `code`, mostly) | asynchronous failures: tracking, a script that stopped, a refused asset file |
| `performance` | `PerformanceEvent`: `state` (`ok`, `degraded`, `unsupported`), `dropped`, `trackingHz` | device adaptation changed (spec §16); `engine.performance` gives the current one |
| `sourceEnd` | `{ frames, time }` | an `OfflineVideoSource` without `loop` rendered its last frame |
| `filter:<name>` | `{ filter, data }` | a filter's script called `f.emit('<name>', data)` |

```ts ouaf=snippet
engine.on('performance', ({ state }) => {
  if (state === 'unsupported') console.info('Face tracking is too slow on this device: face filters are hidden.')
})
engine.on('filter:score', ({ filter, data }) => console.log(filter.id, data))
filter.on('expression', ({ name, faceId }) => console.log(`face ${faceId}: ${name}`)) // blink, smile, mouthOpen…

// Messages to the scripts that listen to `message:theme` (spec §13): all of the stack, or one filter.
engine.send('theme', { dark: true })
filter.send('theme', { dark: true })
```

## 7. Outputs

The engine hands images and videos to the page, in memory; it stores and uploads nothing, and never opens the
microphone itself. Overlay layers marked `excludeFromCapture` are left out of every output.

```ts ouaf=snippet
import { OfflineVideoSource } from '@ouaf/core'

const photo = await engine.snapshot({ type: 'image/jpeg', quality: 0.9 }) // the next frame, as a Blob

const recording = engine.record() // MP4 by WebCodecs where available, else MediaRecorder (MP4 or WebM)
const video = await recording.stop()

const mic = await navigator.mediaDevices.getUserMedia({ audio: true })
const withSound = engine.record({ audio: mic }) // the page's own tracks; the engine does not stop them

const stream = engine.outputStream({ frameRate: 30 }) // a MediaStream, e.g. for WebRTC; stop its track when done

// Frame by frame, as fast as the device can: an MP4 with the clip's frame count, duration and audio.
const job = engine.export(await OfflineVideoSource.open(file), { onProgress: ({ frame, frames }) => console.log(`${frame}/${frames}`) })
const mp4 = await job.done
```

`record` throws `OuafError('unsupported')` where the browser can record nothing; `export` rejects `done` with
`aborted` after `job.cancel()` or another `setSource`.

## 8. Errors and warnings

Calls throw or reject at once for what the page asked (an invalid filter, param, source or message); failures that
happen later arrive on `engine.on('error')`; problems the engine worked around arrive on `engine.on('warning')`. Every
error is an `OuafError` with a stable `code` (except `CameraError`, `VideoFileError` and `Mp4Error` for media, and
`RangeError` for invalid options), and every warning has a stable `code`: react to the code, show the `message` to
people (it may change between versions).

| Error | `code` | From |
|---|---|---|
| `InvalidManifestError` | `invalid-manifest` | `addFilter`, `setFilters`: `issues` lists the validator's problems (JSON pointer, message, hint) |
| `PackageError` | `invalid-package` | a `.ouaf` that breaks a package rule: `reason` (the `ouaf validate` code), `path` |
| `IncompatibleEngineError` | `incompatible-engine` | the filter's `engine` range excludes this engine (`ENGINE_VERSION`) |
| `MissingPluginError` | `missing-plugin` | a plugin of `requires.plugins` is not installed |
| `AssetError` | `asset` | a file of the filter cannot be loaded or is refused: `ref` |
| `InvalidParamError` | `invalid-param` | `setParam`, `setParams`, `applyPreset`, initial params: `param`, `reason` |
| `ShaderCompileError` | `shader` | a filter's shader does not compile: `details` |
| `IncompatibleSourceError` | `incompatible-source` | `setSource`, `pushFrame`, `export` |
| `GpuContextLostError`, `GpuStalledError` | `gpu-context-lost`, `gpu-stalled` | `error` event: a filter's shader was disabled |
| `OuafError` | `script`, `script-stopped` | `error` event: a filter's script could not start, or stopped answering; the rest of the filter works |
| `OuafError` | `disposed`, `unsupported`, `aborted`, `invalid-message`, `plugin-conflict`, `unknown-layer-type`, `filter-load` | see the method that throws it |

```ts ouaf=snippet
import { IncompatibleEngineError, InvalidManifestError, OuafError, PackageError } from '@ouaf/core'

try {
  await engine.addFilter(file)
} catch (error) {
  if (error instanceof InvalidManifestError) console.error(error.issues.map((i) => `${i.path}: ${i.message}`).join('\n'))
  else if (error instanceof PackageError) console.error(`Not a valid .ouaf (${error.reason} ${error.path})`)
  else if (error instanceof IncompatibleEngineError) console.error(`This filter needs engine ${error.range}`)
  else if (error instanceof OuafError) console.error(error.code, error.message)
  else throw error
}

engine.on('warning', ({ code, message, filter }) => {
  if (code === 'heavy-stack') console.info('This stack of filters may be too heavy for this device.')
  else console.warn(`[ouaf] ${code}${filter ? ` (${filter})` : ''}: ${message}`)
})
```

Warning codes (`OuafWarningCode`): `listener`, `export-no-audio`, `gpu-context-lost`, `heavy-stack`,
`background-conflict`, `param-file-missing`, `param`, `layer`, `render-pass`, `tracker-backend`, `tracker-fallback`,
`tracker`, `script-slow`, `script`; each is documented in [`errors.ts`](../packages/core/src/engine/errors.ts).

## 9. Dispose

```ts ouaf=snippet
engine.dispose() // stops the source feed, frees filters, scripts, tracker, outputs and listeners
camera.dispose() // a source the page passed stays the page's: release the camera yourself
```

`dispose()` loses the canvas's WebGL context for good, to free GPU memory at once: a new engine needs a new canvas.
Pending calls reject, and later calls throw, `OuafError('disposed')`; `dispose()` itself can be called again.

## 10. CSP and privacy checklist

The engine processes the camera and the face data on the device and sends nothing anywhere
([`docs/privacy.md`](privacy.md)); filters are untrusted code, run in a sandbox ([`SECURITY.md`](../SECURITY.md)).
What remains is the host's part:

- [ ] **Serve the engine's files yourself** ([section 2](#2-the-files-to-serve)), from your origin or your own CDN,
  and keep the licence files next to them.
- [ ] **Decide on MediaPipe's usage metrics.** MediaPipe, one of the two tracker backends, sends usage statistics (no
  images, no face data) to Google about once a minute ([details](privacy.md#mediapipe-usage-metrics)). Block them
  with `connect-src` (below), or force the LiteRT.js backend (`trackerBackend: 'litert'`, MediaPipe then loads only
  where the worker cannot run), or tell your users.
- [ ] **Set a Content-Security-Policy**, as a response header (preferred) or a `<meta>` tag. What the engine needs,
  directive by directive, is in [`docs/privacy.md`, "Hosts with a strict CSP"](privacy.md#hosts-with-a-strict-csp).
  The example's policy allows every feature but Basis-encoded KTX2 images:

  ```http
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' blob:; worker-src 'self' blob:; connect-src 'self'; img-src 'self' blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'
  ```

  - `connect-src 'self'` blocks the metrics; add the origins you load filter packages from, and `ws:` for a dev
    server's hot reload if it needs it.
  - `'wasm-unsafe-eval'`: the face tracker and the decoders compile WebAssembly.
  - `'unsafe-inline' blob:` in `script-src` is for the script sandbox in its default form, a `srcdoc` iframe that
    inherits the page's policy; drop it with `sandboxUrl` (below).
  - Basis-encoded KTX2 images also need `'unsafe-eval'` in `script-src`: the Basis transcoder's worker inherits the
    page's policy and its Emscripten bindings build functions from strings.
- [ ] **The tracker's worker gets its own policy.** A worker loaded from a URL does not get the page's `<meta>`
  policy, only the CSP header of its own script's response. If you send a CSP header on every response, the face
  worker's must allow `'unsafe-eval'` and `'wasm-unsafe-eval'` in `script-src` (LiteRT.js evaluates its Emscripten
  script) and `assetsBaseUrl` in `connect-src`; otherwise the engine falls back to MediaPipe, with a `warning`.
- [ ] **Consider serving the script sandbox from another site** (`sandboxUrl`,
  [`SECURITY.md`](../SECURITY.md#the-sandbox-on-a-site-of-its-own)): the page then needs `frame-src` for that origin
  instead of `script-src 'unsafe-inline'`, and where the browser isolates that site, a script that exhausts its memory
  crashes the sandbox's process, not the page's. Serve the document with its headers, for example from Node:

  ```ts ouaf=snippet
  import { createServer } from 'node:http'
  import { SANDBOX_HEADERS, sandboxDocument } from '@ouaf/core'

  // On https://ouaf-sandbox.example.net, a registrable domain other than the pages'.
  createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/sandbox.html') return void res.writeHead(404).end()
    res.writeHead(200, SANDBOX_HEADERS).end(sandboxDocument())
  }).listen(8080)
  ```

  and give its URL to the engine: `createEngine({ canvas, assetsBaseUrl, sandboxUrl:
  'https://ouaf-sandbox.example.net/sandbox.html' })`. The document changes only with `SANDBOX_PROTOCOL`: update the
  hosted copy when you update the engine.
- [ ] **In an iframe**, the page that embeds yours must delegate the camera: `<iframe allow="camera">`.
- [ ] **Filters from users** are untrusted: the engine validates every package and runs scripts in the sandbox, but
  read [`SECURITY.md`](../SECURITY.md#threat-model) for what it does and does not protect against.
- [ ] **Tell your users what you keep.** The engine stores one entry in `localStorage`, the tracker backend measured on
  the device (`ouaf:tracker-backend:…`, [details](privacy.md#stored-on-the-device)), never sent anywhere. Photos,
  recordings and streams are yours to handle: the engine uploads nothing.

## 11. Not there yet

- **npm packages** (#57): `npm install @ouaf/core`, built JavaScript and type declarations, the face models, a built
  face worker, `THIRD-PARTY-NOTICES.md` inside the package, `three` as a peer dependency.
- **Web components** (#56): `<ouaf-filter>` and `<ouaf-filter-controls>`, thin wrappers over this API.
- The engine's architecture and its provisional parts: [`docs/decisions/engine-architecture.md`](decisions/engine-architecture.md).
