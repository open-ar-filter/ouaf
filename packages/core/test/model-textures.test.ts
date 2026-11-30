import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LinearFilter, LinearMipmapLinearFilter, Mesh, MirroredRepeatWrapping, NearestFilter, RepeatWrapping, Texture, type MeshBasicMaterial } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeDataUri, gltfChunks } from '@ouaf/spec'
import { parseModel } from '../src/layers/model/assets.ts'
import { selfContainedGlb } from '../src/layers/model/self-contained.ts'

const FIXTURES = resolve(import.meta.dirname, '../../../filters/fixtures/model-screen/assets')
const file = (name: string) => new Uint8Array(readFileSync(resolve(FIXTURES, name)))
const encode = (json: object) => new TextEncoder().encode(JSON.stringify(json))
const base64 = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`

/** The JSON and the BIN chunk of a GLB. */
function read(bytes: Uint8Array): { json: any; bin: Uint8Array | undefined } {
  const chunks = gltfChunks(bytes)
  if ('code' in chunks) throw new Error(chunks.message)
  return { json: JSON.parse(new TextDecoder().decode(chunks.json)), bin: chunks.bin }
}

/** Bytes of buffer view `index` of a repacked GLB. */
function view(bytes: Uint8Array, index: number): Uint8Array {
  const { json, bin } = read(bytes)
  const v = json.bufferViews[index]
  expect(v.buffer).toBe(0)
  return bin!.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)
}

describe('selfContainedGlb (#249)', () => {
  it('returns a GLB that embeds everything as it is', () => {
    const bytes = file('textured.glb')
    expect(selfContainedGlb(bytes)).toBe(bytes)
    // What it cannot read is left to checkGltf / GLTFLoader.
    const junk = new TextEncoder().encode('solid cube')
    expect(selfContainedGlb(junk)).toBe(junk)
  })

  it('moves the data: buffer and image of a .gltf into the BIN chunk, images as buffer views', () => {
    const gltf = JSON.parse(readFileSync(resolve(FIXTURES, 'textured.gltf'), 'utf8'))
    const packed = selfContainedGlb(encode(gltf))
    const { json, bin } = read(packed)
    expect(json.buffers).toEqual([{ byteLength: bin!.length }])
    expect(bin!.length % 4).toBe(0)
    // The bytes of each original buffer view are where the new one says.
    const original = decodeDataUri(gltf.buffers[0].uri)
    gltf.bufferViews.forEach((v: { byteOffset?: number; byteLength: number }, i: number) => {
      expect(view(packed, i)).toEqual(original.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength))
    })
    // The image: a new buffer view, its MIME type read from its content.
    const image = json.images[0]
    expect(image.uri).toBeUndefined()
    expect(image.mimeType).toBe('image/png')
    expect(image.bufferView).toBe(gltf.bufferViews.length)
    expect(view(packed, image.bufferView)).toEqual(decodeDataUri(gltf.images[0].uri))
    // Same image as the GLB's.
    const glb = file('textured.glb')
    const glbImage = read(glb).json.images[0]
    expect(view(packed, image.bufferView)).toEqual(view(glb, glbImage.bufferView))
  })

  it('keeps the BIN chunk first, then data: buffers; moves the views of every buffer and of compression extensions', () => {
    const bin = new Uint8Array([1, 2, 3, 4, 5]) // not a multiple of 4: what follows is aligned
    const extra = new Uint8Array([9, 8, 7, 6, 5, 4])
    const gltf = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: 5 }, { uri: base64(extra), byteLength: 6 }, { byteLength: 64, extensions: { EXT_meshopt_compression: { fallback: true } } }],
      bufferViews: [
        { buffer: 0, byteOffset: 1, byteLength: 3 },
        { buffer: 1, byteOffset: 2, byteLength: 4 },
        { buffer: 2, byteLength: 16, extensions: { EXT_meshopt_compression: { buffer: 1, byteOffset: 1, byteLength: 2 } } },
        null,
      ],
    }
    const text = new TextEncoder().encode(JSON.stringify(gltf).padEnd(Math.ceil(JSON.stringify(gltf).length / 4) * 4, ' '))
    const binPadded = new Uint8Array(8)
    binPadded.set(bin)
    const glb = new Uint8Array(12 + 8 + text.length + 8 + 8)
    const dv = new DataView(glb.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, glb.length, true)
    dv.setUint32(12, text.length, true)
    dv.setUint32(16, 0x4e4f534a, true)
    glb.set(text, 20)
    dv.setUint32(20 + text.length, 8, true)
    dv.setUint32(24 + text.length, 0x004e4942, true)
    glb.set(binPadded, 28 + text.length)

    const packed = selfContainedGlb(glb)
    const { json, bin: out } = read(packed)
    expect(Array.from(view(packed, 0))).toEqual([2, 3, 4])
    expect(Array.from(view(packed, 1))).toEqual([7, 6, 5, 4])
    // The meshopt data moved with its buffer; the fallback buffer is left alone (meshopt never reads it).
    const meshopt = json.bufferViews[2].extensions.EXT_meshopt_compression
    expect(meshopt.buffer).toBe(0)
    expect(Array.from(out!.subarray(meshopt.byteOffset, meshopt.byteOffset + 2))).toEqual([8, 7])
    expect(json.bufferViews[2].buffer).toBe(2)
    expect(json.buffers[1]).toEqual({ byteLength: 6 }) // its data moved, nothing refers to it any more
    expect(json.buffers[0].byteLength).toBe(out!.length)
  })

  it('creates buffer 0 for a .gltf with data: images only', () => {
    // Bytes that are no image (and an empty one): their type is sniffed, octet-stream when unknown.
    const packed = selfContainedGlb(encode({ asset: { version: '2.0' }, images: [{ uri: base64(new Uint8Array([1, 2, 3])) }, { uri: base64(new Uint8Array(0)) }] }))
    const { json } = read(packed)
    expect(json.buffers).toEqual([{ byteLength: 4 }])
    expect(json.images).toEqual([{ bufferView: 0, mimeType: 'application/octet-stream' }, { bufferView: 1, mimeType: 'application/octet-stream' }])
  })

  it('leaves a .gltf whose buffer 0 has no data: the BIN chunk can only be buffer 0', () => {
    const bytes = encode({ asset: { version: '2.0' }, buffers: [{ byteLength: 4 }, { uri: base64(new Uint8Array(4)), byteLength: 4 }] })
    expect(selfContainedGlb(bytes)).toBe(bytes)
    const notJson = new TextEncoder().encode('{"asset":')
    expect(selfContainedGlb(notJson)).toBe(notJson)
  })

  it('points the textures of EXT_texture_webp / EXT_texture_avif at their image', () => {
    const { json, bin } = read(file('textured.glb'))
    json.textures = [
      { source: 0, extensions: { EXT_texture_webp: { source: 1 } } },
      { extensions: { EXT_texture_avif: { source: 2 }, OTHER: {} } },
      { source: 0 },
    ]
    const packed = selfContainedGlb(glbOf(json, bin!))
    const out = read(packed)
    expect(out.json.textures).toEqual([{ source: 1 }, { source: 2, extensions: { OTHER: {} } }, { source: 0 }])
    expect(out.bin).toEqual(bin)
  })
})

/** A GLB of `json` and `bin`, through the repacking of a .gltf (its data: buffer becomes the BIN chunk). */
function glbOf(json: any, bin: Uint8Array): Uint8Array {
  return selfContainedGlb(encode({ ...json, buffers: [{ byteLength: bin.length, uri: base64(bin) }] }))
}

describe('bitmapTextures (#249)', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** Stubs createImageBitmap; resolves with a fake bitmap, or rejects for blobs `fail` accepts. */
  const stub = (fail: (blob: Blob) => boolean = () => false) => {
    const calls: Array<{ blob: Blob; options: unknown }> = []
    vi.stubGlobal('createImageBitmap', async (blob: Blob, options: unknown) => {
      calls.push({ blob, options })
      if (fail(blob)) throw new Error('cannot decode')
      return { width: 4, height: 4, close() {} }
    })
    return calls
  }

  const map = (asset: Awaited<ReturnType<typeof parseModel>>) => {
    let found: Texture | null | undefined
    asset.scene.traverse((o) => {
      if (o instanceof Mesh) found = (o.material as MeshBasicMaterial).map
    })
    return found
  }

  it('decodes the textures of a GLB and a .gltf from their bytes, set up as GLTFLoader does', async () => {
    const calls = stub()
    for (const name of ['textured.glb', 'textured.gltf']) {
      const texture = map(await parseModel(file(name), undefined))
      expect(texture).toBeInstanceOf(Texture)
      expect(texture!.image).toMatchObject({ width: 4, height: 4 })
      expect(texture!.flipY).toBe(false)
      expect([texture!.magFilter, texture!.minFilter, texture!.generateMipmaps]).toEqual([NearestFilter, NearestFilter, false])
      expect([texture!.wrapS, texture!.wrapT]).toEqual([RepeatWrapping, RepeatWrapping])
      expect(texture!.userData.mimeType).toBe('image/png')
    }
    expect(calls).toHaveLength(2)
    expect(calls[0]!.options).toEqual({ premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
    const png = new Uint8Array(await calls[0]!.blob.arrayBuffer())
    expect(calls[0]!.blob.type).toBe('image/png')
    expect(Array.from(png.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]) // "PNG"
  })

  it('applies the sampler: defaults, wrapping, linear filters; one decoding per image', async () => {
    const calls = stub()
    const gltf = JSON.parse(readFileSync(resolve(FIXTURES, 'textured.gltf'), 'utf8'))
    gltf.samplers = [{ wrapS: 33648, magFilter: 9729, minFilter: 9729 }]
    gltf.textures = [{ source: 0 }, { source: 0, sampler: 0 }]
    gltf.materials[0].pbrMetallicRoughness.baseColorTexture.index = 1
    gltf.materials.push({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extensions: { KHR_materials_unlit: {} } })
    gltf.meshes.push({ primitives: [{ ...gltf.meshes[0].primitives[0], material: 1 }] })
    gltf.nodes.push({ mesh: 1 })
    gltf.scenes[0].nodes.push(1)
    const asset = await parseModel(encode(gltf), undefined)
    const textures: Texture[] = []
    asset.scene.traverse((o) => {
      if (o instanceof Mesh) textures.push((o.material as MeshBasicMaterial).map!)
    })
    const [sampled, plain] = textures
    expect([sampled!.wrapS, sampled!.wrapT, sampled!.magFilter, sampled!.minFilter, sampled!.generateMipmaps]).toEqual([MirroredRepeatWrapping, RepeatWrapping, LinearFilter, LinearFilter, false])
    expect([plain!.wrapS, plain!.magFilter, plain!.minFilter, plain!.generateMipmaps]).toEqual([RepeatWrapping, LinearFilter, LinearMipmapLinearFilter, true])
    expect(calls).toHaveLength(1)
  })

  it('leaves the material without a texture when its image does not decode, as GLTFLoader does', async () => {
    stub(() => true)
    expect(map(await parseModel(file('textured.glb'), undefined))).toBeNull()
  })

  it('leaves the material without a texture when there is no createImageBitmap (Node)', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    const asset = await parseModel(file('textured.glb'), undefined)
    expect(map(asset)).toBeNull()
    expect(asset.bounds.isEmpty()).toBe(false)
  })
})
