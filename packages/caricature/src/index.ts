/**
 * `@ouaf/caricature`, an official plugin of Ouaf (spec §14): the `caricature` layer type, a face morph that exaggerates
 * how a face differs from the average face. Install it on the engine (`plugins: [caricaturePlugin]` or
 * `engine.use(caricaturePlugin)`); a filter uses it with `"requires": { "face": true, "plugins": ["caricature@^1"] }`.
 */
import type { OuafPlugin } from '@ouaf/core'
import { createCaricatureLayer } from './layer.ts'
import { CARICATURE_VOCABULARY, PLUGIN_NAME, PLUGIN_VERSION } from './vocabulary.ts'

/** The plugin: its vocabulary and the implementation of its `caricature` layer type. */
export const caricaturePlugin: OuafPlugin = {
  name: PLUGIN_NAME,
  version: PLUGIN_VERSION,
  official: true,
  vocabulary: CARICATURE_VOCABULARY,
  setup(api) {
    api.registerLayerType({ type: 'caricature', create: createCaricatureLayer })
  },
}

export { createCaricatureLayer } from './layer.ts'
export { MeanFaces, neutralWeight, MEAN_SECONDS } from './mean-face.ts'
export { CaricatureLayer, CARICATURE_CONTRIBUTION, CARICATURE_VOCABULARY, PLUGIN_NAME, PLUGIN_VERSION } from './vocabulary.ts'
