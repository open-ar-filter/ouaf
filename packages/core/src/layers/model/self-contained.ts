/**
 * Repacks a checked glTF / GLB model so that three.js's `GLTFLoader` reads it without a single request (#249).
 *
 * `GLTFLoader` loads a `data:` buffer or image with `fetch()`, and the image of a buffer view through a `blob:` URL
 * that it fetches too. A page whose Content-Security-Policy limits `connect-src` refuses both: `docs/privacy.md`
 * recommends `connect-src 'self'` to hosts, and the playground and `ouaf preview` set it. A `.gltf` then fails to
 * load, and a GLB loads without its textures.
 *
 * Here every `data:` buffer and image moves into the BIN chunk of a GLB (images as buffer views), and the textures of
 * `EXT_texture_webp` / `EXT_texture_avif` point at their WebP / AVIF image, formats the engine decodes everywhere
 * (spec §10.4; their fallback image is left unused). `bitmapTextures` (textures.ts) then decodes every texture from
 * its bytes. Pure JavaScript: no three.js, no DOM.
 */
import { decodeDataUri, gltfChunks, sniff } from '@ouaf/spec'

const GLB_MAGIC = 0x46546c67 // 'glTF'
const JSON_CHUNK = 0x4e4f534a // 'JSON'
const BIN_CHUNK = 0x004e4942 // 'BIN\0'

/** Texture extensions whose image the engine decodes like a plain one, in the order they are preferred. */
const IMAGE_EXTENSIONS = ['EXT_texture_webp', 'EXT_texture_avif']

const MIME_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', ktx2: 'image/ktx2',
}

type Extensions = Record<string, Record<string, unknown> | undefined>

interface Json {
  buffers?: Array<{ uri?: unknown; byteLength?: number } | null>
  bufferViews?: Array<{ buffer?: unknown; byteOffset?: number; byteLength?: number; extensions?: Extensions } | null>
  images?: Array<{ uri?: unknown; bufferView?: number; mimeType?: string } | null>
  textures?: Array<{ source?: number; extensions?: Extensions } | null>
}

/**
 * The model as a GLB that embeds everything in its BIN chunk, with its textures on plain images; `bytes` itself when
 * it is one already. `bytes` passed `checkGltf` (assets.ts): a `.gltf` only has `data:` URIs.
 *
 * Left as they are: a model without a JSON chunk to read, and a `.gltf` whose buffer 0 has no data (a meshopt
 * fallback buffer: the BIN chunk can only be buffer 0).
 */
export function selfContainedGlb(bytes: Uint8Array): Uint8Array {
  const chunks = gltfChunks(bytes)
  if ('code' in chunks) return bytes
  let json: Json
  try {
    json = JSON.parse(new TextDecoder().decode(chunks.json)) as Json
  } catch {
    return bytes
  }
  const buffers = json.buffers ?? []
  const images = json.images ?? []
  const hasUri = (r: { uri?: unknown } | null) => typeof r?.uri === 'string'

  const retargeted = retargetTextures(json)
  if (!buffers.some(hasUri) && !images.some(hasUri)) return retargeted ? glb(json, chunks.bin) : bytes
  const first = buffers[0]
  if (first && !hasUri(first) && !chunks.bin) return bytes

  // The new BIN chunk: the GLB's own, then each data: buffer, then each data: image, 4-byte aligned.
  const parts: Uint8Array[] = []
  let length = 0
  const append = (data: Uint8Array): number => {
    const offset = length
    parts.push(data)
    length += data.length
    const pad = (4 - (length % 4)) % 4
    if (pad) {
      parts.push(new Uint8Array(pad))
      length += pad
    }
    return offset
  }
  // Where each buffer starts in the new BIN chunk.
  const base = new Map<number, number>()
  if (first && !hasUri(first) && chunks.bin) base.set(0, append(chunks.bin))
  buffers.forEach((b, i) => {
    if (typeof b?.uri !== 'string') return
    base.set(i, append(decodeDataUri(b.uri)))
    delete b.uri
  })
  const move = (ref: { buffer?: unknown; byteOffset?: unknown }) => {
    const at = typeof ref.buffer === 'number' ? base.get(ref.buffer) : undefined
    if (at === undefined) return
    ref.byteOffset = (typeof ref.byteOffset === 'number' ? ref.byteOffset : 0) + at
    ref.buffer = 0
  }
  const views = (json.bufferViews ??= [])
  for (const view of views) {
    if (!view) continue
    move(view)
    // Compression extensions (EXT_ / KHR_meshopt_compression) read their data from a buffer of their own.
    for (const ext of Object.values(view.extensions ?? {})) if (ext && typeof ext.buffer === 'number') move(ext)
  }
  for (const image of images) {
    if (typeof image?.uri !== 'string') continue
    const data = decodeDataUri(image.uri)
    views.push({ buffer: 0, byteOffset: append(data), byteLength: data.length })
    image.bufferView = views.length - 1
    const format = sniff(data)?.format
    image.mimeType ??= (format && MIME_TYPES[format]) || 'application/octet-stream'
    delete image.uri
  }
  const bin = new Uint8Array(length)
  let at = 0
  for (const p of parts) {
    bin.set(p, at)
    at += p.length
  }
  json.buffers = buffers.length ? buffers : [{}]
  json.buffers[0] = { ...json.buffers[0], byteLength: length }
  return glb(json, bin)
}

/** Points the textures of `IMAGE_EXTENSIONS` at the extension's image. Whether a texture changed. */
function retargetTextures(json: Json): boolean {
  let changed = false
  for (const texture of json.textures ?? []) {
    const exts = texture?.extensions
    if (!texture || !exts) continue
    const name = IMAGE_EXTENSIONS.find((n) => typeof exts[n]?.source === 'number')
    if (!name) continue
    texture.source = exts[name]!.source as number
    for (const n of IMAGE_EXTENSIONS) delete exts[n]
    if (Object.keys(exts).length === 0) delete texture.extensions
    changed = true
  }
  return changed
}

/** A GLB of `json` and `bin`. */
function glb(json: Json, bin: Uint8Array | undefined): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = text.length + ((4 - (text.length % 4)) % 4)
  const binLength = bin ? bin.length + ((4 - (bin.length % 4)) % 4) : 0
  const total = 12 + 8 + jsonLength + (bin ? 8 + binLength : 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, JSON_CHUNK, true)
  out.set(text, 20)
  out.fill(0x20, 20 + text.length, 20 + jsonLength) // the JSON chunk is padded with spaces
  if (bin) {
    const at = 20 + jsonLength
    view.setUint32(at, binLength, true)
    view.setUint32(at + 4, BIN_CHUNK, true)
    out.set(bin, at + 8)
  }
  return out
}
