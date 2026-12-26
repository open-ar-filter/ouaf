# Third-party notices

Ouaf's own code is under the [Apache License 2.0](LICENSE). This file lists the third-party components that the engine
(`@ouaf/core`) and its tools redistribute: the code a bundler puts into a page that embeds the engine, and the files a
host serves next to it under `assetsBaseUrl` (WebAssembly runtimes, decoders, models). The version given is the one
whose licence was checked: an update rarely changes a licence, so these versions may lag behind `package-lock.json`;
check the licence again when a component changes its major version. `packages/core/test/third-party-notices.test.ts`
fails when a dependency the engine brings into a page has no row here.

Credited elsewhere, with their own licences:

- built-in fonts (SIL OFL 1.1) and LUTs (CC0): [`packages/builtins/assets/CREDITS.md`](packages/builtins/assets/CREDITS.md);
- test clips (CC BY 4.0, Ifremer): [`test-media/README.md`](test-media/README.md); reference faces (CC0):
  [`test-media/faces/README.md`](test-media/faces/README.md);
- demo filters and test fixtures (CC0): [`filters/LICENSE`](filters/LICENSE).

## What a host that serves these files must keep

A page that embeds the engine redistributes the components below: its bundle contains the code of the first table, its
server sends the files of the second. Keep, where you serve them (for example at the root of `assetsBaseUrl`):

- **this file**, which holds the copyright notices and the MIT and BSD licence texts;
- **Ouaf's [`LICENSE`](LICENSE)**, the text of the Apache License 2.0. It also stands for the licence of MediaPipe,
  LiteRT.js, the face models, the Draco decoder and the Basis transcoder: their npm packages and model files carry
  no licence file of their own, and that licence requires a copy of its text with every redistribution.

The built-in fonts carry their copyright notice and the OFL in their own `name` table, which is enough for the OFL:
`builtins/` needs nothing more. The playground's production build (`npm run build`) writes both files at the root of
its output, next to `mediapipe/`, `litert/`, `draco/`, `basis/` and `models/`.

## Bundled into the page

The JavaScript of `@ouaf/core` and of its dependencies, as a bundler (Vite for the playground, Rolldown for
`ouaf preview`) builds it.

| Component | Checked at | Licence | Copyright | Source |
|---|---|---|---|---|
| three.js (`three`), with the add-ons the engine imports (`GLTFLoader`, `DRACOLoader`, `KTX2Loader`, `RoomEnvironment`, `SkeletonUtils`…) | 0.187.0 | MIT | 2010-2026 three.js authors | <https://github.com/mrdoob/three.js> |
| meshoptimizer decoder, `three/examples/jsm/libs/meshopt_decoder.module.js` (its WebAssembly is embedded in the module) | meshoptimizer 1.1, the copy in `three` | MIT | 2016-2026 Arseny Kapoulkine | <https://github.com/zeux/meshoptimizer> |
| KTX-Parse, `three/examples/jsm/libs/ktx-parse.module.js` (imported by `KTX2Loader`) | the copy in `three` | MIT | 2020 Don McCurdy | <https://github.com/donmccurdy/KTX-Parse> |
| zstddec, `three/examples/jsm/libs/zstddec.module.js` (imported by `KTX2Loader`), with Zstandard compiled to WebAssembly | the copy in `three` | MIT AND BSD-3-Clause | 2020 Don McCurdy; 2016-present Yann Collet, Facebook, Inc. | <https://github.com/donmccurdy/zstddec>, <https://github.com/facebook/zstd> |
| TypeBox (`typebox`), through `@ouaf/spec` | 1.4.12 | MIT | 2017-2026 Haydn Paterson | <https://github.com/sinclairzx81/typebox> |
| MediaPipe Tasks Vision (`@mediapipe/tasks-vision`) | 1.2.3 | Apache-2.0 | Google (package author: mediapipe@google.com) | <https://www.npmjs.com/package/@mediapipe/tasks-vision> |
| MediaPipe canonical face model data: vertices, triangles and texture coordinates, in `packages/core/src/anchoring/` (`canonical-face.ts`, `canonical-mesh.ts`, `face-mesh.ts`, `face-uv.ts`, `head-uv.ts`), drawn in the UV templates `docs/spec/face-uv-template.{svg,png}` and `docs/spec/head-uv-template.{svg,png}` | `face_landmarker.task` `float16/1` | Apache-2.0 | 2020 The MediaPipe Authors | <https://github.com/google-ai-edge/mediapipe> (`mediapipe/modules/face_geometry/data/canonical_face_model.obj`) |
| LiteRT.js (`@litertjs/core`) | 2.6.0 | Apache-2.0 | Google | <https://github.com/google-ai-edge/LiteRT> (`litert/js/packages/core`) |
| LiteRT.js wasm utilities (`@litertjs/wasm-utils`), through `@litertjs/core` | 2.6.0 | Apache-2.0 | Google | <https://github.com/google-ai-edge/LiteRT> (`litert/js/packages/wasm_utils`) |

## Served next to the engine

The files a host serves under `assetsBaseUrl` (see `EngineOptions` in `packages/core/src/engine/engine.ts`; the
playground serves them in `apps/playground/vite.config.ts`, `ouaf preview` in `packages/cli/src/preview.ts`). The
engine fetches them from the page's host only, never from a third party (`docs/privacy.md`).

| Path | Files | Component | Checked at | Licence | Source |
|---|---|---|---|---|---|
| `mediapipe/wasm/` | `vision_wasm_internal.{js,wasm}`, `vision_wasm_module_internal.{js,wasm}`, from `@mediapipe/tasks-vision/wasm/` | MediaPipe Tasks Vision runtime, Google | as `@mediapipe/tasks-vision` above | Apache-2.0 | see above |
| `litert/wasm/` | `litert_wasm_internal.{js,wasm}`, `litert_wasm_compat_internal.{js,wasm}`, and `litert_wasm_threaded_internal.{js,wasm}` for cross-origin isolated pages, from `@litertjs/core/wasm/` | LiteRT.js runtime, Google | as `@litertjs/core` above | Apache-2.0 | see above |
| `draco/` | `draco_wasm_wrapper.js`, `draco_decoder.wasm`, from `three/examples/jsm/libs/draco/gltf/` | Draco decoder (glTF build), Google | the copy in `three` | Apache-2.0 (`three/examples/jsm/libs/draco/README.md`) | <https://github.com/google/draco> |
| `basis/` | `basis_transcoder.{js,wasm}`, from `three/examples/jsm/libs/basis/` | Basis Universal transcoder, Binomial LLC | the copy in `three` | Apache-2.0 (`three/examples/jsm/libs/basis/README.md`) | <https://github.com/BinomialLLC/basis_universal> |
| `models/` | `face_landmarker.task`, and the `face_detector.tflite`, `face_landmarks_detector.tflite`, `face_blendshapes.tflite` extracted from it | MediaPipe Face Landmarker: BlazeFace short range, Face Mesh V2, Blendshape V2, Google | `float16/1`, SHA-256 `64184e22…0bc9ff` | Apache-2.0 (model cards) | <https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task> |
| `models/` | `selfie_segmenter.tflite` (playground only, spike #7; the engine does not use it) | MediaPipe Selfie Segmenter, Google | `float16/1`, SHA-256 `191ac952…26658b` | Apache-2.0 (model card) | <https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite> |
| `builtins/` | fonts and LUTs | see [`CREDITS.md`](packages/builtins/assets/CREDITS.md) | | | |

The models are not in the repository nor in any package: `npm run fetch-models` downloads them, pinned by SHA-256
(`apps/playground/scripts/fetch-models.ts`).

## Installed by npm, not copied

The `ouaf` command (`@ouaf/cli`) depends on these; npm installs them with their own licence files, and Ouaf does not
copy them anywhere.

| Component | Licence | Use | Source |
|---|---|---|---|
| Rolldown (`rolldown`) | MIT | bundles `filter.ts` in `ouaf pack`, and the page of `ouaf preview` | <https://github.com/rolldown/rolldown> |
| TypeBox (`typebox`) | MIT | validation in `ouaf validate` | see above |
| Playwright (`playwright`), optional peer dependency | Apache-2.0 | headless Chromium of `ouaf preview` | <https://github.com/microsoft/playwright> |

## Licence texts

### MIT License

Applies to:

- three.js: Copyright © 2010-2026 three.js authors
- meshoptimizer: Copyright (C) 2016-2026, by Arseny Kapoulkine (arseny.kapoulkine@gmail.com)
- KTX-Parse: Copyright (c) 2020 Don McCurdy
- zstddec: Copyright (c) 2020 Don McCurdy
- TypeBox: Copyright (c) 2017-2026 Haydn Paterson

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### BSD 3-Clause License (Zstandard, in zstddec)

```text
BSD License

For Zstandard software

Copyright (c) 2016-present, Yann Collet, Facebook, Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above copyright notice, this
 list of conditions and the following disclaimer.

 * Redistributions in binary form must reproduce the above copyright notice,
 this list of conditions and the following disclaimer in the documentation
 and/or other materials provided with the distribution.

 * Neither the name Facebook nor the names of its contributors may be used to
 endorse or promote products derived from this software without specific
 prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Apache License 2.0

MediaPipe Tasks Vision, LiteRT.js, the MediaPipe models, the Draco decoder and the Basis Universal transcoder: the
full text is Ouaf's own [`LICENSE`](LICENSE), also at the root of each `@ouaf/*` package.
