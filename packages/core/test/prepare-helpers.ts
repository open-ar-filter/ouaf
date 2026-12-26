/** A `PrepareContext` that records what a layer hands over (`LayerInstance.prepare`, #271), for the layer tests. */
import type { Camera, Material, Object3D, Texture, WebGLRenderTarget } from 'three'
import type { PrepareContext } from '../src/engine/layer-type.ts'

export interface PreparedWork {
  scenes: Array<{ object: Object3D; camera: Camera; target: WebGLRenderTarget | null }>
  fullscreen: Material[]
  textures: Texture[]
}

export function recordingGpu(): { gpu: PrepareContext; asked: PreparedWork } {
  const asked: PreparedWork = { scenes: [], fullscreen: [], textures: [] }
  const gpu: PrepareContext = {
    scene: async (object, camera, target = null) => void asked.scenes.push({ object, camera, target }),
    fullscreen: async (material) => void asked.fullscreen.push(material),
    texture: async (texture) => void asked.textures.push(texture),
  }
  return { gpu, asked }
}
