export interface KeyEscrowCiphertext {
  identityPublicKey: string
  salt: string
  iv: string
  ciphertext: string
  createdAt?: number
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid encrypted key data.')
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)
  const binary = atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

async function deriveEscrowKey(
  secret: string,
  accountId: string,
  salt: Uint8Array,
): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('The server key-escrow secret is not configured.')
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(secret)),
    'HKDF',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: new TextEncoder().encode(`howdy:server-key-escrow:v1:${accountId}`),
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptKeyEscrow(
  secret: string,
  accountId: string,
  identityPublicKey: string,
  identityPrivateKey: Uint8Array,
): Promise<KeyEscrowCiphertext> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveEscrowKey(secret, accountId, salt)
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: new TextEncoder().encode(`howdy:server-key-escrow:v1:${accountId}`),
    },
    key,
    toArrayBuffer(identityPrivateKey),
  )
  return {
    identityPublicKey,
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
  }
}

export async function decryptKeyEscrow(
  secret: string,
  accountId: string,
  escrow: KeyEscrowCiphertext,
): Promise<Uint8Array> {
  const key = await deriveEscrowKey(secret, accountId, base64UrlToBytes(escrow.salt))
  const privateKey = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(base64UrlToBytes(escrow.iv)),
      additionalData: new TextEncoder().encode(`howdy:server-key-escrow:v1:${accountId}`),
    },
    key,
    toArrayBuffer(base64UrlToBytes(escrow.ciphertext)),
  )
  return new Uint8Array(privateKey)
}
