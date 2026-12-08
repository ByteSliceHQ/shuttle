const BLOCK = 512
const MAX_FILE_BYTES = 512 * 1024
const MAX_REPO_BYTES = 25 * 1024 * 1024

export interface TarEntry {
  readonly path: string
  readonly content: string
}

function readOctal(bytes: Uint8Array, start: number, length: number): number {
  let value = 0
  const end = start + length

  for (let index = start; index < end; index += 1) {
    const byte = bytes[index] ?? 0

    if (byte === 0 || byte === 32) {
      continue
    }

    if (byte < 48 || byte > 55) {
      break
    }

    value = value * 8 + (byte - 48)
  }

  return value
}

function readString(bytes: Uint8Array, start: number, length: number): string {
  let end = start

  while (end < start + length && bytes[end] !== 0) {
    end += 1
  }

  return new TextDecoder().decode(bytes.subarray(start, end))
}

/** Whether `bytes` look like a file that is not text. */
export function isBinary(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 8000)

  for (let index = 0; index < sample; index += 1) {
    const byte = bytes[index]

    if (byte === 0) {
      return true
    }
  }

  return false
}

/**
 * Parse a ustar/pax tar archive (already gunzipped) into text file entries.
 * Skips binaries and files over {@link MAX_FILE_BYTES}; stops after {@link MAX_REPO_BYTES}.
 */
export function parseTar(buffer: ArrayBuffer): TarEntry[] {
  return parseTarCounted(buffer).entries
}

/** A tarball's text files, and how many regular files were left out as binary or too large. */
export interface TarContents {
  readonly entries: TarEntry[]
  readonly skipped: number
}

/** `parseTar`, with how many regular files it left out as binary or too large. */
export function parseTarCounted(buffer: ArrayBuffer): TarContents {
  const bytes = new Uint8Array(buffer)
  const entries: TarEntry[] = []
  let skipped = 0
  let offset = 0
  let totalBytes = 0
  let paxPath: string | null = null

  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK)
    offset += BLOCK

    if (header.every((byte) => byte === 0)) {
      break
    }

    const size = readOctal(header, 124, 12)
    const typeFlag = header[156] ?? 0
    const name = readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    const headerPath = prefix === '' ? name : `${prefix}/${name}`
    const path = paxPath ?? headerPath
    paxPath = null

    const dataEnd = offset + size
    const data = bytes.subarray(offset, Math.min(dataEnd, bytes.length))
    offset = dataEnd + ((BLOCK - (size % BLOCK)) % BLOCK)

    // 'x' (112) or 'X' (88) = pax extended header; 'g' (103) = global pax.
    if (typeFlag === 120 || typeFlag === 88 || typeFlag === 103) {
      const text = new TextDecoder().decode(data)
      const match = text.match(/(?:^|\n)\d+ path=(.+?)(?:\n|$)/)

      if (match?.[1] !== undefined && typeFlag !== 103) {
        paxPath = match[1]
      }

      continue
    }

    // Regular files: '0' or NUL.
    if (typeFlag !== 0 && typeFlag !== 48) {
      continue
    }

    if (path === '' || path.endsWith('/')) {
      continue
    }

    if (size > MAX_FILE_BYTES || isBinary(data)) {
      skipped += 1
      continue
    }

    totalBytes += size

    if (totalBytes > MAX_REPO_BYTES) {
      skipped += 1
      break
    }

    entries.push({
      path,
      content: new TextDecoder().decode(data),
    })
  }

  return { entries, skipped }
}

/** Strip the GitHub tarball's leading `<owner>-<repo>-<sha>/` segment. */
export function stripTarRoot(path: string): string {
  const slash = path.indexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

export { MAX_FILE_BYTES, MAX_REPO_BYTES }

/** The longest path a ustar header holds in its name field, and in its prefix field. */
const NAME_BYTES = 100
const PREFIX_BYTES = 155

/** A path as a ustar header writes it: a prefix and a name, joined by a slash. Null when it does not fit. */
function splitTarPath(path: string): { readonly prefix: string; readonly name: string } | null {
  const encoder = new TextEncoder()

  if (encoder.encode(path).byteLength <= NAME_BYTES) {
    return { prefix: '', name: path }
  }

  const slash = path.lastIndexOf('/')

  if (slash <= 0) {
    return null
  }

  const prefix = path.slice(0, slash)
  const name = path.slice(slash + 1)

  return name !== '' &&
    encoder.encode(name).byteLength <= NAME_BYTES &&
    encoder.encode(prefix).byteLength <= PREFIX_BYTES
    ? { prefix, name }
    : null
}

/** Whether `packTar` can write a file at `path`. */
export function tarPathFits(path: string): boolean {
  return splitTarPath(path) !== null
}

function writeField(header: Uint8Array, offset: number, value: string): void {
  header.set(new TextEncoder().encode(value), offset)
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`
}

/**
 * Regular files as a ustar archive, in the order given, so many files reach a sandbox in one
 * write. Throws for a path that does not fit a header (`tarPathFits`).
 */
export function packTar(
  entries: readonly { readonly path: string; readonly content: Uint8Array }[],
) {
  const blocks: Uint8Array[] = []

  for (const entry of entries) {
    const split = splitTarPath(entry.path)

    if (split === null) {
      throw new Error(`tar: path does not fit a header: ${entry.path}`)
    }

    const header = new Uint8Array(BLOCK)

    writeField(header, 0, split.name)
    writeField(header, 100, octal(0o644, 8))
    writeField(header, 108, octal(0, 8))
    writeField(header, 116, octal(0, 8))
    writeField(header, 124, octal(entry.content.byteLength, 12))
    writeField(header, 136, octal(0, 12))
    writeField(header, 148, '        ')
    writeField(header, 156, '0')
    writeField(header, 257, 'ustar\0')
    writeField(header, 263, '00')
    writeField(header, 345, split.prefix)

    writeField(
      header,
      148,
      `${header
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, '0')}\0 `,
    )

    const data = new Uint8Array(Math.ceil(entry.content.byteLength / BLOCK) * BLOCK)

    data.set(entry.content)
    blocks.push(header, data)
  }

  blocks.push(new Uint8Array(BLOCK * 2))

  const archive = new Uint8Array(blocks.reduce((sum, block) => sum + block.byteLength, 0))
  let offset = 0

  for (const block of blocks) {
    archive.set(block, offset)
    offset += block.byteLength
  }

  return archive
}
