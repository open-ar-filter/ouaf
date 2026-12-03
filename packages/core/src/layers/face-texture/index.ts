/**
 * Built-in plugin of the `faceTexture` layer type (spec §6.3, #41). Its assets are read by the image, spritesheet and
 * video loaders of the sticker plugin.
 */
import type { OuafPlugin } from '../../engine/plugin.ts'
import { faceTextureLayerType } from './layer.ts'

export const faceTexturePlugin: OuafPlugin = {
  name: 'face-texture',
  version: '1.0.0',
  official: true,
  setup(api) {
    api.registerLayerType(faceTextureLayerType)
  },
}
