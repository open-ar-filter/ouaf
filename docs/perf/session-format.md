# Performance session export format (`ouaf-perf-session`, version 1)

Recordings made with the playground performance panel (or with `SessionRecorder` from `@ouaf/core/perf`) are
exported as one JSON document. The TypeScript type `PerfSession` in
[`packages/core/src/perf-session.ts`](../../packages/core/src/perf-session.ts) is the reference; this page
summarizes it for people analysing the files.

## Conventions

- `format` is always `"ouaf-perf-session"`. `version` is an integer bumped on any breaking change: check it
  before reading a file.
- Times are milliseconds relative to the start of the recording, on the page's `performance.now()` clock, unless
  stated otherwise. Raw values are rounded to 0.01 ms (`mediaTime`: 0.00001 s); statistics to 0.001.
- A statistic that cannot be computed (no data) is `null`.
- Percentiles use linear interpolation between the closest ranks (NumPy's default).
- Timer precision depends on the browser (`device.timerResolutionMs`: about 0.1 ms in Chromium and about 1 ms in Safari
  and Firefox without cross-origin isolation): sub-millisecond differences are not meaningful there.

## Top-level fields

| Field        | Description |
|--------------|-------------|
| `startedAt`  | Wall-clock start (ISO 8601, UTC). |
| `durationMs` | Length of the recording, hidden periods included. |
| `stopReason` | `"manual"`, `"duration"` (5/10-minute preset reached), `"full"` (sample buffers full; the recorder holds 72 000 samples = 10 min at 120 fps), or `null` if exported while recording. |
| `app`        | Producer description, e.g. `{ "name": "ouaf-playground", "core": "0.1.0", "scheduler": "video-frame" }`. |
| `pipeline`   | `PipelineInfo` at the start: `delegate` (`"GPU"`, `"CPU"` or `null` when unknown), camera `videoWidth`×`videoHeight`, `renderWidth`×`renderHeight`, `maxFaces`. Changes are logged as `pipeline` events. |
| `device`     | Best-effort device description, every field optional: `userAgent`, `platform`, `language`, `userAgentData` (Client Hints incl. `model`, `platformVersion`, `architecture` when granted), `hardwareConcurrency`, `deviceMemory`, `maxTouchPoints`, `screen` (`width`, `height`, `devicePixelRatio`, `orientation`), `gpu` (`api`, `vendor`, `renderer`, `unmaskedVendor`, `unmaskedRenderer` from `WEBGL_debug_renderer_info`, `maxTextureSize`), `crossOriginIsolated`, `timerResolutionMs`. |
| `summary`    | Statistics over the whole recording (see below), plus `hiddenMs` (time the page was hidden) and `droppedEvents`. |
| `intervalMs`, `intervals` | Statistics per consecutive interval (60 000 ms by default), each with `startMs` and `durationMs` (the last one may be shorter). Use them to spot thermal throttling: fps falling or tracking time rising over the minutes. |
| `events`     | Notable events, in order (see below). |
| `columns`    | Names of the extra sample columns, in order (see [Extra columns](#extra-columns)). Absent when the recording has none. |
| `samples`    | Raw per-frame data in columns (see below). |

### Statistics (`summary` and each interval)

`samples` (count), `fps`, `frameMs`, `trackingMs`, `renderMs` (each `{ mean, p50, p95, p99, max }`) and `faces`
(mean number of detected faces). With extra columns, also `columns`: per column, `{ count, sum, mean, p50, p95, p99,
max }` over the samples that have a value (`count` of them; `sum` gives totals, e.g. dropped frames).

`frameMs` is the time between consecutive samples. Deltas that span a `visibility` or `pipeline` event are
excluded (the camera was paused or restarted, so the delta is not a frame time), and `fps` is
`1000 / mean(frameMs)` over the remaining deltas. A sample belongs to the interval containing its `t`.

### Events

Each event has `t` (ms since the start) and `type`:

| `type`       | Fields | Meaning |
|--------------|--------|---------|
| `visibility` | `state`: `"hidden"` / `"visible"` | The page was hidden (no frames are processed while hidden). |
| `pipeline`   | `pipeline` | The pipeline changed (camera switch, restart, delegate). |
| `full`       | — | The sample buffers were full; the recording stopped. |
| `wakeLock`   | `state`: `"acquired"`, `"released"`, `"unsupported"`, `"error"`; `message?` | Screen Wake Lock status (the screen may have dimmed or locked without it). |
| `battery`    | `level?` (0–1), `charging?` | Battery status at the start and on change (Battery Status API, Chromium). Charging heats the device. |
| `pressure`   | `source` (`"cpu"`), `state` (`"nominal"`, `"fair"`, `"serious"`, `"critical"`) | Compute Pressure API changes (Chromium desktop), a hint of thermal throttling. |
| `note`       | `message` | Free-form annotation. |

### Samples

`samples` holds one array per column, all of the same length, one entry per processed camera frame:

| Column       | Unit | Source |
|--------------|------|--------|
| `t`          | ms since the start | `FrameSample.now` (frame callback time) |
| `mediaTime`  | s | `FrameSample.mediaTime` (camera media time; gaps reveal frames dropped before processing) |
| `trackingMs` | ms | time spent in `FaceTracker.detect` |
| `renderMs`   | ms | time spent rendering |
| `faces`      | count | faces detected |

A 10-minute run at 30 fps is about 18 000 samples, roughly 0.6 MB of JSON (plus about 0.1 MB per extra column).

## Extra columns

A producer can record additional numeric columns per sample (`SessionRecorderOptions.columns`, values from
`FrameSample.extra`). This is an additive extension of version 1: readers that do not know a column can ignore it.

- `columns` (top level) lists their names, in order;
- each one is an array in `samples`, same length as `t`, rounded to 0.01, with `null` for samples without a value;
- `summary.columns` and each interval's `columns` hold their statistics.

The producer may also add fields to `app` describing the variant (see below).

### Spike #6: tracking in a worker vs main thread (`/spikes/worker.html`)

`app` adds `spike` (`"6-worker-vs-main"`), `mode` (`"main"` / `"worker"`), `transfer` (`"videoframe"`, `"bitmap"`,
`"none"` on the main thread), `loadMs` (synthetic main-thread work per frame), `requestedDelegate`, `videoFrame` and
`offscreenCanvas` (API availability), `longTasks` (whether long tasks are observable), `telemetry` (what happened to
MediaPipe's usage-metrics request) and `warnings`. `pipeline.delegate` is the delegate actually used (in the worker in
worker mode).

`trackingMs` is the **main-thread** time spent on tracking: `FaceTracker.detect` on the main thread; in worker mode,
capture + `postMessage` + result handling (the sum of `captureMs`, `postMs` and `receiveMs`). A sample is a camera
frame handled by the page. Values coming from asynchronous events (a worker result, the lag probe, long tasks) belong
to the next sample.

| Column            | Unit | Meaning |
|-------------------|------|---------|
| `inferenceMs`     | ms   | `detect` time of the result first drawn in this sample (worker clock in worker mode); `null` when no new result. |
| `workerMs`        | ms   | Worker only: frame message received → result posted (inference plus worker overhead). |
| `captureMs`       | ms   | Worker only: main-thread time of `new VideoFrame(video)` or of the `createImageBitmap(video)` call. |
| `postMs`          | ms   | Worker only: main-thread time of the `postMessage` sending the frame (`bitmap`: sent once the bitmap resolves, so it lands on the next sample). |
| `receiveMs`       | ms   | Worker only: main-thread time handling the result (buffer view, copy into the rendered frame). |
| `latencyMs`       | ms   | Frame callback time (`t`) of the tracked frame → its results available on the main thread. |
| `cameraLatencyMs` | ms   | Same from the camera capture time (`requestVideoFrameCallback` `captureTime`; Chromium with a local camera, `null` elsewhere). |
| `resultAgeMs`     | ms   | Age of the results drawn with this frame: this sample's `t` minus the `t` of the frame they were computed on (0 on the main thread). |
| `dropped`         | 0/1  | Worker only: 1 when the frame was not sent because the worker was still busy (at most one frame in flight). |
| `missed`          | count | Camera frames presented without a frame callback since the previous sample (`presentedFrames` gap); `null` without `requestVideoFrameCallback`. |
| `lagMs`           | ms   | Largest event-loop lag since the previous sample: a probe every 20 ms (timer, then `MessageChannel` message) measures how late it runs. About 0.1 ms on an idle page. |
| `longTaskMs`      | ms   | Total duration of the main-thread long tasks (> 50 ms) reported since the previous sample; `null` where unsupported (only Chromium reports them). |

### Spike #7: shared WebGL context, GPU-side masks (`/spikes/gl-share.html`)

`trackingMs` is the MediaPipe inference time (segmentation, plus face tracking with `face=…`) and `renderMs` the
three.js draw only. `app` adds the variant (`path`, `copy`, `reset`, `delegate`, `mask` size and storage, `adapter`,
`contexts` created by the page and `pipelineContexts` created by the variant, `autoResizeDisabled`…); the alignment
check result is logged as a `note` event.

| Column           | Unit  | Meaning |
|------------------|-------|---------|
| `segmentationMs` | ms    | Main-thread time of `ImageSegmenter.segmentForVideo` until its callback runs (GPU delegate: submission only, the GPU work may still be queued). |
| `transferMs`     | ms    | Getting the mask out of MediaPipe: `getAsWebGLTexture` + `resetState` (`shared`), `getAsFloat32Array` readback (`cpu`, `webgpu&copy=readback`, incl. byte conversion), drawing it into MediaPipe's canvas (`webgpu`). |
| `uploadMs`       | ms    | Getting it into the renderer: texture upload (`cpu`), `copyExternalImageToTexture` (`webgpu`) or `writeTexture` (`webgpu&copy=readback`); `null` for `shared`. |
| `pipelineMs`     | ms    | Whole frame on the main thread: face tracking (when enabled), segmentation, transfer, upload, render. |
| `readbacks`      | count | `readPixels` / `getBufferSubData` calls during the frame, in every WebGL context of the page. |
| `readbackBytes`  | bytes | Bytes requested by those calls. |
| `syncCalls`      | count | Calls that wait on the GPU without transferring data: `clientWaitSync` with a timeout, `finish`, `getError`, `checkFramebufferStatus`. |
| `maskReads`      | count | `MPMask.getAsFloat32Array` / `getAsUint8Array` calls made by the page. |

### Spike #83: face models on another runtime (`/spikes/runtime.html`)

The page was removed in #165 (history up to commit `3bae26b`); the fields below describe the sessions it exported.

`trackingMs` is the main-thread time spent in tracking during the frame callback (MediaPipe: the whole `detect`;
LiteRT.js: the synchronous part of a run, the rest completes after the callback; LiteRT.js in a worker, `mode=worker`:
capture, post and result handling of the runs completed since the previous sample) and `renderMs` the 2D canvas draw
(frame and landmarks). `app` adds `runtime`, `variant`, `description`, `crossOriginIsolated`, `cores`, `threads`,
`blendshapes`, `crop`, `detectorCrop`, `schedule`, `requestedMode` and `mode` (`main` after a fallback), `transfer`,
`workerCrossOriginIsolated` and `warnings`; the "Check vs MediaPipe" result and the warnings are logged as `note`
events.

| Column          | Unit  | Meaning |
|-----------------|-------|---------|
| `runs`          | count | Pipeline runs completed since the previous sample (MediaPipe: 1). Summed per second, this is the tracking rate (`track Hz` in the overlay); with `schedule=eager` it can exceed 1. |
| `pipelineMs`    | ms    | Start → result of the last run completed since the previous sample (`null` when none). MediaPipe: same as `trackingMs`. |
| `detectMs`      | ms    | LiteRT.js: letterbox, face detector and decoding, when it ran (no face tracked, or `detect=always`). |
| `detectCropMs`  | ms    | LiteRT.js: the letterbox alone (part of `detectMs`): 128×128 on a 2D canvas or WebGL2 (`detcrop`), readback and conversion to floats. With WebGL2 it includes the frame upload. |
| `cropMs`        | ms    | LiteRT.js: rotated crop of the ROI to 256×256 (2D canvas, or WebGL2 with `crop=gpu`; the frame upload when the detector did not do it), readback and conversion to floats. |
| `landmarksMs`   | ms    | LiteRT.js: landmark model, input upload and output readback included. |
| `blendshapesMs` | ms    | LiteRT.js: blendshapes model (146 points → 52 scores), when enabled. |
| `readMs`        | ms    | LiteRT.js: copying outputs back to JavaScript (GPU → CPU with WebGPU), also counted in the stages above. |
| `dropped`       | 0/1   | LiteRT.js: 1 when the previous frame was never analysed (the pipeline was busy when it was presented, and this one replaces it). Attributed to the next sample. |
| `presence`      | 0–1   | LiteRT.js: face presence score of the landmark model (below 0.5 the detector runs again). |
| `latencyMs`     | ms    | LiteRT.js: frame callback of the analysed frame → result available on the main thread (eager runs: from the latest frame callback). |
| `resultAgeMs`   | ms    | LiteRT.js: age of the result drawn in this sample (this frame's `now` minus the `now` of the analysed frame). |
| `ioMs`          | ms    | LiteRT.js in a worker: run time seen by the page minus the time spent in the worker (capture, transfer and message delivery both ways). |

## Example

```json
{
  "format": "ouaf-perf-session",
  "version": 1,
  "startedAt": "2026-11-21T12:00:00.000Z",
  "durationMs": 600000,
  "stopReason": "duration",
  "app": { "name": "ouaf-playground", "core": "0.1.0", "scheduler": "video-frame" },
  "pipeline": { "delegate": "GPU", "videoWidth": 1280, "videoHeight": 720, "renderWidth": 1280, "renderHeight": 720, "maxFaces": 2 },
  "device": { "userAgent": "…", "hardwareConcurrency": 8, "gpu": { "api": "webgl2", "unmaskedRenderer": "Adreno (TM) 730" } },
  "summary": { "samples": 17950, "fps": 29.92, "frameMs": { "mean": 33.42, "p50": 33.3, "p95": 36.1, "p99": 41.2, "max": 120.4 }, "…": "…", "hiddenMs": 0, "droppedEvents": 0 },
  "intervalMs": 60000,
  "intervals": [
    { "startMs": 0, "durationMs": 60000, "samples": 1800, "fps": 30, "…": "…" }
  ],
  "events": [
    { "t": 1.2, "type": "wakeLock", "state": "acquired" }
  ],
  "samples": {
    "t": [12.5, 45.83, 79.17],
    "mediaTime": [0.03333, 0.06667, 0.1],
    "trackingMs": [11.2, 10.9, 12.05],
    "renderMs": [1.8, 1.75, 1.9],
    "faces": [1, 1, 1]
  }
}
```
