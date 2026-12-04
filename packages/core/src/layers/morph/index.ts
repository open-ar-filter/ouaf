/**
 * Built-in plugin of the `morph` layer type (spec §6.3, #50). Its vocabulary is in the core registry
 * (`createRegistry()`), like every v1 type.
 */
import type { OuafPlugin } from '../../engine/plugin.ts'
import { createMorphLayer } from './layer.ts'

export const morphPlugin: OuafPlugin = {
  name: 'morph',
  version: '1.0.0',
  official: true,
  setup(api) {
    api.registerLayerType({ type: 'morph', create: createMorphLayer })
  },
}
