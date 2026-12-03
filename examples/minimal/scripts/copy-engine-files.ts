/**
 * Copies the files the engine fetches at run time into `public/ouaf/`, the `assetsBaseUrl` of the page
 * (docs/embedding.md, "The files to serve"). Vite serves `public/` as it is in dev and copies it into `dist/`; any
 * other bundler or static server can serve the same folder. Nothing is fetched from a CDN at run time
 * (docs/privacy.md).
 *
 * Every file comes from `@ouaf/core` and its dependencies, except the face models: no package ships them yet (#57).
 * They are taken from `OUAF_MODELS`, by default the folder `npm run fetch-models` fills for the playground. Without
 * them the page still runs, without face tracking.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(here, '../public/ouaf')
const models = process.env.OUAF_MODELS ?? resolve(here, '../../../apps/playground/models')

// Resolved from @ouaf/core, whose dependencies they are.
const core = createRequire(createRequire(import.meta.url).resolve('@ouaf/core'))
const dirOf = (file: string) => dirname(core.resolve(file))

/** Destination under `assetsBaseUrl` → source folder and the files the engine fetches from it. */
const FILES: Array<{ to: string; from: string; files: RegExp }> = [
  // MediaPipe Tasks, the face tracker's main-thread backend.
  { to: 'mediapipe/wasm', from: dirOf('@mediapipe/tasks-vision/vision_wasm_internal.wasm'), files: /^vision_wasm_internal\.(js|wasm)$/ },
  // LiteRT.js, the face tracker's worker backend: with relaxed SIMD, without (`_compat_`), with threads (`_threaded_`,
  // used only on a cross-origin isolated page).
  { to: 'litert/wasm', from: dirOf('@litertjs/core/wasm/litert_wasm_internal.wasm'), files: /^litert_wasm(_compat|_threaded)?_internal\.(js|wasm)$/ },
  // Decoders, fetched only by filters with a Draco-compressed model or a Basis-encoded KTX2 image.
  { to: 'draco', from: dirOf('three/examples/jsm/libs/draco/gltf/draco_decoder.wasm'), files: /^draco_(wasm_wrapper\.js|decoder\.wasm)$/ },
  { to: 'basis', from: dirOf('three/examples/jsm/libs/basis/basis_transcoder.wasm'), files: /^basis_transcoder\.(js|wasm)$/ },
  // Built-in fonts and LUTs (`builtin:font/sans`, `builtin:lut/noir`), fetched only when a filter uses one.
  { to: 'builtins/fonts', from: resolve(dirOf('@ouaf/builtins'), '../assets/fonts'), files: /\.woff2$/ },
  { to: 'builtins/luts', from: resolve(dirOf('@ouaf/builtins'), '../assets/luts'), files: /\.cube$/ },
  // The face models: `face_landmarker.task` for MediaPipe, the three models extracted from it for LiteRT.js.
  { to: 'models', from: models, files: /^(face_landmarker\.task|face_(detector|landmarks_detector|blendshapes)\.tflite)$/ },
  // What a host serving these files must keep next to them (THIRD-PARTY-NOTICES.md). The notices are not in a
  // package yet (#57): they come from the repository.
  { to: '.', from: resolve(dirOf('@ouaf/core'), '..'), files: /^LICENSE$/ },
  { to: '.', from: resolve(here, '../../..'), files: /^THIRD-PARTY-NOTICES\.md$/ },
]

rmSync(out, { recursive: true, force: true })
for (const { to, from, files } of FILES) {
  const names = existsSync(from) ? readdirSync(from).filter((name) => files.test(name)) : []
  if (names.length === 0) {
    console.warn(`No file to copy into ${to}/ from ${from}${to === 'models' ? ': run `npm run fetch-models` at the root, or set OUAF_MODELS (no face tracking without them)' : ''}.`)
    continue
  }
  mkdirSync(join(out, to), { recursive: true })
  for (const name of names) copyFileSync(join(from, name), join(out, to, name))
  console.log(`${join('public/ouaf', to)}/: ${names.join(', ')}`)
}
