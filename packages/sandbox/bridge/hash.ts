/** A 64-bit FNV-1a hash in hex, to keep long names unique once shortened. */
export function shortHash(text: string): string {
  let hash = 0xcbf29ce484222325n

  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }

  return hash.toString(16).padStart(16, '0')
}
