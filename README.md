# Ouaf — Open Universal AR Filter

A free and open-source engine for real-time AR filters on the web (Snapchat-style face filters, and later body,
hands and voice), designed to be embedded as a library, with an open filter format.

- **Writing a filter**: [`AUTHORING.md`](AUTHORING.md), the authoring guide for people and AI agents
  ([`llms.txt`](llms.txt) indexes the docs for LLMs)
- **Embedding the engine in a page**: [`docs/embedding.md`](docs/embedding.md), the guide for hosts, and the smallest
  host page, [`examples/minimal`](examples/minimal)
- Format specification: [`docs/spec/ouaf-v1.md`](docs/spec/ouaf-v1.md) (draft)
- Manifest JSON Schema: [`docs/spec/ouaf-v1.schema.json`](docs/spec/ouaf-v1.schema.json) (generated — do not edit by hand)
- TypeBox schemas and validator: [`packages/spec`](packages/spec)
- Engine: [`packages/core`](packages/core)
- Command-line tool (`ouaf validate`, `ouaf pack`, `ouaf preview`, `ouaf pack-alpha`): [`packages/cli`](packages/cli)
- Official plugins: [`packages/caricature`](packages/caricature) (the `caricature` face morph)
- Dev app: [`apps/playground`](apps/playground)
- Demo filters: [`filters/`](filters/README.md)
- Performance recordings (playground export format): [`docs/perf/session-format.md`](docs/perf/session-format.md)

```sh
npm install
npm test               # unit tests of every package (Vitest)
npm run test:coverage  # unit tests with coverage report in coverage/
npm run typecheck
npm run build:schema   # regenerates the JSON Schema from packages/spec
npm run fetch-models   # downloads the face tracking models (needed for face tracking in the playground)
npm run dev            # serves the playground over HTTPS on the LAN
npm run build          # production build of the playground
npm run test:browser   # browser tests on the test clips (Playwright; needs `npm run fetch-models`)
npm run test:browser:coverage  # same, with a coverage report in coverage-browser/
```

### Running filters

The playground's engine page, `/engine.html`, runs filters with `@ouaf/core` the way a host page would: pick a
source (front or rear camera, a test clip), add filters (the demos, the test fixtures, your own folder under
`filters/`), stack, disable and reorder them, change their parameters, take photos, record and export videos, and
watch the frame rate, the tracking rate and the engine's warnings. The stack is kept in the URL, and a filter reloads
when one of its files changes:

```text
https://localhost:5173/engine.html?filter=/filters/wink-crown/&source=pesquet-walk&autostart
```

`/bench.html` times every demo and stack on the device ([`filters/bench.json`](filters/bench.json)).

The playground built from `main` is online at <https://open-ar-filter.github.io/ouaf/engine.html>, with the demos
on the test clips or on your camera (the video stays on the device, [`docs/privacy.md`](docs/privacy.md)).

### Testing on a phone

The camera (`getUserMedia`) only works in a secure context, so `npm run dev` serves the playground over HTTPS
with a self-signed certificate and listens on every interface. Open the `Network: https://…:5173/` URL printed
by Vite on a phone connected to the same network, accept the certificate warning, then tap **Start camera**.

### Without a camera

`/?source=<clip>` plays one of the [test clips](test-media/README.md) instead of the camera (e.g.
`/?source=pesquet-talk`), so tracking and rendering can be checked, and devices measured, on a fixed input.

### Face tracking assets

The built-in face tracker has two backends, and picks one by measuring them on the device's first frames (spec
§16.4): our own pipeline on [LiteRT.js](https://www.npmjs.com/package/@litertjs/core) in a worker, tried first, and
MediaPipe Tasks (FaceLandmarker) on the main thread. On a cross-origin isolated page, LiteRT.js with wasm threads is
measured too (`/engine.html?coi=1` sends the page with the COOP and COEP headers that isolate it; see
[`face-runtime.md`](docs/decisions/face-runtime.md#wasm-threads-in-the-engine-169)). Both are self-hosted: nothing is
loaded from a CDN at runtime.
The playground serves their wasm files under `/litert/wasm/` and `/mediapipe/wasm/`, and the models under `/models/`
(in dev and in the build). The models are not committed: `npm run fetch-models` downloads MediaPipe's
`face_landmarker.task`, checks its SHA-256, extracts the TFLite models LiteRT.js runs from it, and stores them in
`apps/playground/models/` (gitignored). Without them, the playground still runs and the **Faces** row says why
tracking is unavailable.

MediaPipe Tasks always sends usage metrics (no images, no face data) to Google; the LiteRT.js pipeline sends nothing.
The playground blocks the metrics with a Content-Security-Policy; see [`docs/privacy.md`](docs/privacy.md) for what
is sent and how to block it.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) (setup, checks, conventions) and the [Code of Conduct](CODE_OF_CONDUCT.md).
Coding agents: [`AGENTS.md`](AGENTS.md).

## License

- Code (engine, packages, tools, generated JSON Schema): [Apache-2.0](LICENSE)
- Specification text (`docs/spec/*.md`): [CC-BY-4.0](docs/spec/LICENSE)
- Demo filters, test fixtures and their assets (`filters/`): [CC0-1.0](filters/LICENSE)
- Test clips (`test-media/`): CC BY 4.0, Ifremer — see [`test-media/README.md`](test-media/README.md)
- Built-in fonts and LUTs: OFL-1.1 and CC0-1.0 — see [`packages/builtins/assets/CREDITS.md`](packages/builtins/assets/CREDITS.md)
- Third-party components the engine redistributes (three.js, MediaPipe, LiteRT.js, the decoders, the face models), and
  what a host serving them must keep: [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)
