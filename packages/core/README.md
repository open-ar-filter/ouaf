# @ouaf/core

The Ouaf engine: runs [Ouaf](https://github.com/open-ar-filter/ouaf) filters, an open format for real-time AR
filters, on a camera, a video or images in the browser. Face tracking runs on the device, rendering in WebGL2;
filters' scripts run in a sandbox; nothing is sent anywhere.

## Install

Not published yet ([#57](https://github.com/open-ar-filter/ouaf/issues/57)): today the package is used from a
clone of the repository, as a workspace (see
[`examples/minimal`](https://github.com/open-ar-filter/ouaf/tree/main/examples/minimal)). Once published:
`npm install @ouaf/core`.

## Example

```ts ouaf=snippet
import { CameraSource, createEngine } from '@ouaf/core'

const engine = createEngine({ canvas: document.querySelector('canvas')!, assetsBaseUrl: '/ouaf/' })
await engine.setSource(await CameraSource.open({ facingMode: 'user' }))
const glasses = await engine.addFilter('/filters/glasses.ouaf')
glasses.setParam('size', 1.2)
engine.on('stats', (s) => console.log(`${s.fps} fps, face tracking ${s.trackingHz} Hz`))
```

The engine fetches its WebAssembly runtimes, decoders, face models and built-in fonts from `assetsBaseUrl`, which
the page serves itself: the [embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md)
lists them, and covers sources, parameters, events, outputs (photos, recordings, streams, exports), errors and the
Content-Security-Policy a page needs.

## More

- [Embedding guide](https://github.com/open-ar-filter/ouaf/blob/main/docs/embedding.md): from `npm install` to a filter on the camera
- [Authoring guide](https://github.com/open-ar-filter/ouaf/blob/main/AUTHORING.md): writing filters
- [Privacy](https://github.com/open-ar-filter/ouaf/blob/main/docs/privacy.md) and [security](https://github.com/open-ar-filter/ouaf/blob/main/SECURITY.md)
- [Third-party notices](https://github.com/open-ar-filter/ouaf/blob/main/THIRD-PARTY-NOTICES.md): what a host serving the engine's files must keep

Licence: [Apache-2.0](LICENSE).
