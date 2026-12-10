import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto"
import { promisify } from "node:util"
import { brotliCompress, brotliDecompress, constants } from "node:zlib"
import { MIN_PASSWORD_LENGTH, type PortableTransfer, validateTransfer } from "./format"

/**
 * Compact portable file:
 *
 *   magic | version | flags | codec | kdf | params | updatedAt | salt | nonce | body
 *
 * The body is Brotli-compressed JSON, encrypted with AES-256-GCM when a
 * password is set. The header is authenticated as AAD, so the format, params,
 * and timestamp cannot be swapped without invalidating the tag.
 */
export const CONTAINER_MAGIC = "OCTP"
export const CONTAINER_VERSION = 1
export const CONTAINER_HEADER_SIZE = 48
export const CONTAINER_SALT_SIZE = 16
export const CONTAINER_NONCE_SIZE = 12
export const CONTAINER_TAG_SIZE = 16

const FLAG_ENCRYPTED = 1 << 0
const FLAG_COMPRESSED = 1 << 1
const KNOWN_FLAGS = FLAG_ENCRYPTED | FLAG_COMPRESSED
const CODEC_BROTLI = 1
const KDF_SCRYPT = 1
const KEY_LENGTH = 32
const DEFAULT_LOG_N = 17
const DEFAULT_R = 8
const DEFAULT_P = 1
const MAX_LOG_N = 18
const MAX_R = 16
const MAX_P = 4
const MAX_MEMORY = 512 * 1024 * 1024
const OFFSET_UPDATED = 12
const OFFSET_SALT = 20
const OFFSET_NONCE = 36
const WRONG_PASSWORD = "Wrong password or damaged portable file"

const compress = promisify(brotliCompress)
const decompress = promisify(brotliDecompress)

export interface ContainerWriteOptions {
  /** Encrypts the body when set. The password is never stored. */
  readonly password?: string
}

export interface ContainerReadOptions {
  readonly password?: string
}

export interface ContainerRead {
  readonly data?: PortableTransfer
  readonly locked?: boolean
  readonly encrypted?: boolean
  readonly updatedAt?: number
  readonly error?: string
}

/** Encodes a transfer as the compact binary container. */
export async function encodeContainer(
  data: PortableTransfer,
  options: ContainerWriteOptions = {},
): Promise<Buffer> {
  if (options.password !== undefined && options.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters`)
  }

  const json = Buffer.from(JSON.stringify(data), "utf8")
  const compressed = (await compress(json, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: 9,
      [constants.BROTLI_PARAM_SIZE_HINT]: json.length,
    },
  })) as Buffer

  const encrypted = options.password !== undefined
  const header = Buffer.alloc(CONTAINER_HEADER_SIZE)
  header.write(CONTAINER_MAGIC, 0, "ascii")
  header.writeUInt8(CONTAINER_VERSION, 4)
  header.writeUInt8(FLAG_COMPRESSED | (encrypted ? FLAG_ENCRYPTED : 0), 5)
  header.writeUInt8(CODEC_BROTLI, 6)
  header.writeUInt8(KDF_SCRYPT, 7)
  header.writeUInt8(DEFAULT_LOG_N, 8)
  header.writeUInt8(DEFAULT_R, 9)
  header.writeUInt8(DEFAULT_P, 10)
  header.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(data.info.time.updated))), OFFSET_UPDATED)

  if (!encrypted) return Buffer.concat([header, compressed])

  const salt = randomBytes(CONTAINER_SALT_SIZE)
  const nonce = randomBytes(CONTAINER_NONCE_SIZE)
  salt.copy(header, OFFSET_SALT)
  nonce.copy(header, OFFSET_NONCE)

  const key = await deriveKey(options.password as string, salt, DEFAULT_LOG_N, DEFAULT_R, DEFAULT_P)
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  cipher.setAAD(header)
  const body = Buffer.concat([cipher.update(compressed), cipher.final()])
  return Buffer.concat([header, body, cipher.getAuthTag()])
}

/** Decodes a compact container, or reports that a password is needed. */
export async function decodeContainer(
  buffer: Buffer,
  options: ContainerReadOptions = {},
): Promise<ContainerRead> {
  if (buffer.length < CONTAINER_HEADER_SIZE) return { error: "The portable file is too short" }
  if (buffer.toString("ascii", 0, 4) !== CONTAINER_MAGIC) {
    return { error: "The portable file has an unknown format" }
  }
  if (buffer.readUInt8(4) !== CONTAINER_VERSION) {
    return { error: `The portable file uses unsupported version ${buffer.readUInt8(4)}` }
  }

  const flags = buffer.readUInt8(5)
  if ((flags & ~KNOWN_FLAGS) !== 0 || (flags & FLAG_COMPRESSED) === 0) {
    return { error: "The portable file has invalid flags" }
  }
  if (buffer.readUInt8(6) !== CODEC_BROTLI || buffer.readUInt8(7) !== KDF_SCRYPT) {
    return { error: "The portable file uses an unsupported codec" }
  }

  const logN = buffer.readUInt8(8)
  const r = buffer.readUInt8(9)
  const p = buffer.readUInt8(10)
  if (logN > MAX_LOG_N || r < 1 || r > MAX_R || p < 1 || p > MAX_P) {
    return { error: "The portable file uses unsupported key settings" }
  }

  const updatedAt = Number(buffer.readBigUInt64BE(OFFSET_UPDATED))
  if (!Number.isSafeInteger(updatedAt)) return { error: "The portable file has an invalid time" }

  const encrypted = (flags & FLAG_ENCRYPTED) !== 0
  if (encrypted && options.password === undefined) {
    return { locked: true, encrypted: true, updatedAt }
  }

  let compressed: Buffer
  if (encrypted) {
    const salt = buffer.subarray(OFFSET_SALT, OFFSET_SALT + CONTAINER_SALT_SIZE)
    const nonce = buffer.subarray(OFFSET_NONCE, OFFSET_NONCE + CONTAINER_NONCE_SIZE)
    const body = buffer.subarray(CONTAINER_HEADER_SIZE)
    if (body.length < CONTAINER_TAG_SIZE) return { error: "The portable file is incomplete" }

    const ciphertext = body.subarray(0, body.length - CONTAINER_TAG_SIZE)
    const tag = body.subarray(body.length - CONTAINER_TAG_SIZE)
    try {
      const key = await deriveKey(options.password as string, salt, logN, r, p)
      const decipher = createDecipheriv("aes-256-gcm", key, nonce)
      decipher.setAAD(buffer.subarray(0, CONTAINER_HEADER_SIZE))
      decipher.setAuthTag(tag)
      compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    } catch {
      return { error: WRONG_PASSWORD }
    }
  } else {
    compressed = buffer.subarray(CONTAINER_HEADER_SIZE)
  }

  let json: Buffer
  try {
    json = (await decompress(compressed)) as Buffer
  } catch {
    return { error: "The portable file is damaged or empty" }
  }

  try {
    const data = validateTransfer(JSON.parse(json.toString("utf8")))
    return { data, updatedAt, encrypted }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The portable file is invalid" }
  }
}

async function deriveKey(
  password: string,
  salt: Buffer,
  logN: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password.normalize("NFC"),
      salt,
      KEY_LENGTH,
      { N: 2 ** logN, r, p, maxmem: MAX_MEMORY },
      (error, key) => {
        if (error) reject(error)
        else resolve(Buffer.from(key))
      },
    )
  })
}
