/**
 * A `GLTFLoader` plugin that decodes the embedded textures of a model from their bytes with `createImageBitmap`
 * (#249). `GLTFLoader` would `fetch()` a `blob:` URL of each image, which a page's `connect-src` policy refuses
 * (self-contained.ts): the model would load without its textures. Decoding a `Blob` makes no request, so it needs
 * nothing from the page's policy.
 *
 * It handles the textures of an image in a buffer view, which is every texture once `selfContainedGlb` has repacked
 * the model (KTX2 ones, `KHR_texture_basisu`, are left to `GLTFLoader`, which has no loader for them yet: #116). The
 * texture is set up as `GLTFLoader` sets up its own: same decoding options as its `ImageBitmapLoader`, `flipY` false,
 * sampler. Without `createImageBitmap` (Node) the material is left without its texture, as when an image does not
 * decode: the engine decodes stickers with it too.
 */
import {
  ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, LinearMipmapNearestFilter, MirroredRepeatWrapping,
  NearestFilter, NearestMipmapLinearFilter, NearestMipmapNearestFilter, RepeatWrapping, Texture,
  type MagnificationTextureFilter, type MinificationTextureFilter, type Wrapping,
} from 'three'
import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

/** WebGL constants of glTF samplers. */
const FILTERS: Readonly<Record<number, MinificationTextureFilter>> = {
  9728: NearestFilter, 9729: LinearFilter,
  9984: NearestMipmapNearestFilter, 9985: LinearMipmapNearestFilter,
  9986: NearestMipmapLinearFilter, 9987: LinearMipmapLinearFilter,
}
const WRAPPINGS: Readonly<Record<number, Wrapping>> = { 33071: ClampToEdgeWrapping, 33648: MirroredRepeatWrapping, 10497: RepeatWrapping }

interface Sampler {
  magFilter?: number
  minFilter?: number
  wrapS?: number
  wrapT?: number
}

/** The plugin's name (`GLTFLoader` keys its plugins by name). */
export const BITMAP_TEXTURES = 'OUAF_bitmap_textures'

/** Register with `loader.register(bitmapTextures)`. */
export function bitmapTextures(parser: GLTFParser): GLTFLoaderPlugin {
  // One decoded image per source, one texture per source and sampler (as GLTFLoader caches them).
  const bitmaps = new Map<number, Promise<ImageBitmap>>()
  const textures = new Map<string, Promise<Texture | null>>()
  const json = parser.json as {
    textures?: Array<{ source?: number; sampler?: number; name?: string }>
    images?: Array<{ bufferView?: number; mimeType?: string; name?: string; uri?: string }>
    samplers?: Sampler[]
  }

  const bitmap = (sourceIndex: number, bufferView: number, mimeType: string | undefined) => {
    let p = bitmaps.get(sourceIndex)
    if (!p) {
      p = parser.getDependency('bufferView', bufferView).then(async (data: ArrayBuffer) =>
        // ImageBitmapLoader's options in GLTFLoader: straight alpha, no color space conversion.
        createImageBitmap(new Blob([data], mimeType ? { type: mimeType } : {}), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }),
      )
      bitmaps.set(sourceIndex, p)
    }
    return p
  }

  return {
    name: BITMAP_TEXTURES,
    loadTexture(textureIndex: number) {
      const def = json.textures?.[textureIndex]
      const sourceIndex = def?.source
      const image = sourceIndex === undefined ? undefined : json.images?.[sourceIndex]
      if (sourceIndex === undefined || image?.bufferView === undefined) return null
      const key = `${sourceIndex}:${def!.sampler}`
      let texture = textures.get(key)
      if (!texture) {
        texture = bitmap(sourceIndex, image.bufferView, image.mimeType).then(
          (decoded) => {
            const t = new Texture(decoded)
            t.flipY = false
            t.name = def!.name || image.name || ''
            const sampler = (def!.sampler === undefined ? undefined : json.samplers?.[def!.sampler]) ?? {}
            t.magFilter = (FILTERS[sampler.magFilter ?? -1] as MagnificationTextureFilter | undefined) ?? LinearFilter
            t.minFilter = FILTERS[sampler.minFilter ?? -1] ?? LinearMipmapLinearFilter
            t.wrapS = WRAPPINGS[sampler.wrapS ?? -1] ?? RepeatWrapping
            t.wrapT = WRAPPINGS[sampler.wrapT ?? -1] ?? RepeatWrapping
            t.generateMipmaps = t.minFilter !== NearestFilter && t.minFilter !== LinearFilter
            t.userData.mimeType = image.mimeType
            t.needsUpdate = true
            parser.associations.set(t, { textures: textureIndex })
            return t
          },
          // As GLTFLoader: an image that does not decode leaves its material without the texture. Its header was
          // checked (checkGltf), so this is a corrupt or unsupported image.
          () => null,
        )
        textures.set(key, texture)
      }
      return texture as Promise<Texture>
    },
  }
}
