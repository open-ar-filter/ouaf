/**
 * Package sources: the unzipped folder (development), the .ouaf zip, or files in memory (`ouaf pack` output, tests).
 * Validation only sees this interface, so every command checks packages the same way.
 */
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { PACKAGE_MAX_ARCHIVE_BYTES, zipEntryType, type PackageEntryInfo } from '@ouaf/spec'
import { readZipEntries, readZipEntry, ZipError, type ZipEntry } from './zip.ts'

/** What an entry of a package is: a file, a symbolic link, or something else. */
export type EntryType = PackageEntryInfo['type']

/** A file of the package: path ("assets/hat.png"), type and uncompressed size (the shape `@ouaf/spec` checks). */
export type PackageEntry = PackageEntryInfo

/** A package to validate, from a folder, a `.ouaf` archive or memory: its entries, and a reader of their content. */
export interface PackageSource {
  kind: 'folder' | 'zip' | 'memory'
  /** What the user passed (folder or file path), for messages. */
  label: string
  /** Files of the package (directories are implied by the paths). */
  entries: PackageEntry[]
  /** Size of the archive itself for a zip; undefined otherwise. */
  archiveSize?: number
  read(path: string): Promise<Uint8Array>
}

/** Cannot open the input at all (missing path, unreadable or corrupt archive). */
export class SourceError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** A package source over a folder (development): its files, links and special entries. */
export async function openFolder(dir: string, label = dir): Promise<PackageSource> {
  const entries: PackageEntry[] = []
  const walk = async (abs: string): Promise<void> => {
    for (const d of await readdir(abs, { withFileTypes: true })) {
      const full = join(abs, d.name)
      const path = relative(dir, full).split(sep).join('/')
      if (d.isDirectory()) await walk(full)
      else if (d.isSymbolicLink()) entries.push({ path, type: 'symlink', size: 0 })
      else if (d.isFile()) entries.push({ path, type: 'file', size: (await lstat(full)).size })
      else entries.push({ path, type: 'other', size: 0 })
    }
  }
  await walk(dir)
  entries.sort((a, b) => (a.path < b.path ? -1 : 1))
  return {
    kind: 'folder',
    label,
    entries,
    read: async (path) => new Uint8Array(await readFile(join(dir, ...path.split('/')))),
  }
}

/** A package source over the bytes of a `.ouaf` archive. Throws `SourceError` when it is not a readable zip. */
export function zipSource(zip: Uint8Array, label: string): PackageSource {
  let raw: ZipEntry[]
  try {
    raw = readZipEntries(zip)
  } catch (e) {
    if (e instanceof ZipError) throw new SourceError(e.code, `${label}: ${e.message}`)
    throw e
  }
  const byPath = new Map<string, ZipEntry>()
  const entries: PackageEntry[] = []
  for (const z of raw) {
    const type = zipEntryType(z)
    if (type === 'directory') continue
    entries.push({ path: z.name, type, size: z.size })
    if (!byPath.has(z.name)) byPath.set(z.name, z)
  }
  return {
    kind: 'zip',
    label,
    entries,
    archiveSize: zip.length,
    read: async (path) => {
      const z = byPath.get(path)
      if (!z) throw new SourceError('not-found', `${path}: not in the archive.`)
      return readZipEntry(zip, z)
    },
  }
}

/** A package source over a `.ouaf` file. An archive over the size limit is not read (spec §3, #225). */
export async function openZip(file: string, label = file): Promise<PackageSource> {
  const size = (await stat(file)).size
  if (size > PACKAGE_MAX_ARCHIVE_BYTES) return oversized(size, label)
  return zipSource(new Uint8Array(await readFile(file)), label)
}

/**
 * An archive larger than `PACKAGE_MAX_ARCHIVE_BYTES`, which no package within the limits is (spec §3): left unread, as
 * the engine does. Validation reports `package-too-large` from `archiveSize` and reads nothing (#225).
 */
function oversized(size: number, label: string): PackageSource {
  return {
    kind: 'zip',
    label,
    entries: [],
    archiveSize: size,
    read: async (path) => {
      throw new SourceError('package-too-large', `${path}: the archive is too large to be read.`)
    },
  }
}

/** In-memory package, e.g. the output of `ouaf pack` before it is written, or test fixtures. */
export function memorySource(files: Record<string, Uint8Array | string>, label = '<memory>'): PackageSource {
  const enc = new TextEncoder()
  const data = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? enc.encode(v) : v]))
  return {
    kind: 'memory',
    label,
    entries: [...data].map(([path, bytes]) => ({ path, type: 'file' as const, size: bytes.length })).sort((a, b) => (a.path < b.path ? -1 : 1)),
    read: async (path) => {
      const bytes = data.get(path)
      if (!bytes) throw new SourceError('not-found', `${path}: not in the package.`)
      return bytes
    },
  }
}

/** Opens a folder or a .ouaf (zip) file. */
export async function openPackage(input: string): Promise<PackageSource> {
  let st
  try {
    st = await lstat(input)
  } catch {
    throw new SourceError('not-found', `${input}: no such file or folder.`)
  }
  // Following a link given on the command line is fine; links inside the package are reported.
  if (st.isSymbolicLink()) {
    try {
      st = await stat(input)
    } catch {
      throw new SourceError('not-found', `${input}: a symbolic link to a file or folder that does not exist.`)
    }
  }
  if (st.isDirectory()) return openFolder(input)
  if (st.isFile()) {
    if (st.size > PACKAGE_MAX_ARCHIVE_BYTES) return oversized(st.size, input)
    let bytes
    try {
      bytes = await readFile(input)
    } catch (e) {
      throw new SourceError('not-found', `${input}: cannot be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`)
    }
    return zipSource(new Uint8Array(bytes), input)
  }
  throw new SourceError('not-found', `${input}: not a folder or a .ouaf file.`)
}
