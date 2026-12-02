import { generateMnemonic, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

const KEY_DATABASE = 'howdy-device-keys'
const KEY_DATABASE_VERSION = 1
const KEY_STORE = 'devices'
const RECOVERY_ITERATIONS = 600_000
const SIGNATURE_BYTES = 64
const MESSAGE_CRYPTO_SUITE = 'HOWDY_RSA3072_AESGCM256_ECDSAP256_V1'
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/

export interface KeyBackup {
  protocolVersion: 1
  identityPublicKey: string
  salt: string
  iv: string
  ciphertext: string
  createdAt?: number
}

export interface DeviceKeys {
  accountId: string
  deviceId: string
  identityPublicKey: string
  identityPrivateKey: CryptoKey
  signingPublicKey: string
  signingPrivateKey: CryptoKey
}

export interface NewKeySetup {
  phrase: string
  backup: KeyBackup
  deviceKeys: DeviceKeys
}

export interface RecipientDevice {
  id: string
  identity_public_key: string
}

export interface EncryptedDirectMessage {
  id: string
  senderId: string
  senderDeviceId: string
  clientMessageId: string
  cryptoVersion: number
  cryptoSuite: string
  ciphertext: string
  envelope: string
  createdAt: number
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!BASE64URL_PATTERN.test(value)) throw new Error('Invalid encrypted data.')
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)
  const binary = atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function concatBytes(...values: Uint8Array[]): Uint8Array {
  const length = values.reduce((total, value) => total + value.length, 0)
  const result = new Uint8Array(length)
  let offset = 0
  for (const value of values) {
    result.set(value, offset)
    offset += value.length
  }
  return result
}

function getAssociatedData(
  conversationId: string,
  senderId: string,
  senderDeviceId: string,
  clientMessageId: string,
): Uint8Array {
  return new TextEncoder().encode(
    `howdy:message:v1:${conversationId}:${senderId}:${senderDeviceId}:${clientMessageId}`,
  )
}

function normalizePhrase(phrase: string): string {
  return phrase.trim().split(/\s+/).join(' ').normalize('NFKD')
}

async function deriveRecoveryKey(phrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(normalizePhrase(phrase))),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: RECOVERY_ITERATIONS,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function encryptPrivateKeyBackup(
  accountId: string,
  phrase: string,
  identityPublicKey: string,
  privateKeyBytes: Uint8Array,
): Promise<KeyBackup> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const recoveryKey = await deriveRecoveryKey(phrase, salt)
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: new TextEncoder().encode(`howdy:identity-backup:v1:${accountId}`),
    },
    recoveryKey,
    toArrayBuffer(privateKeyBytes),
  )

  return {
    protocolVersion: 1,
    identityPublicKey,
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
  }
}

async function makeSigningKeys(): Promise<{
  publicKey: string
  privateKey: CryptoKey
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const privateBytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(privateBytes),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  return { publicKey: bytesToBase64Url(publicBytes), privateKey }
}

export async function createNewKeySetup(accountId: string): Promise<NewKeySetup> {
  const phrase = generateMnemonic(wordlist, 256)
  const identityPair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 3072,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt'],
  )
  const privateBytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', identityPair.privateKey))
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey('spki', identityPair.publicKey))
  const identityPublicKey = bytesToBase64Url(publicBytes)
  const identityPrivateKey = await crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(privateBytes),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  )
  const signingKeys = await makeSigningKeys()
  const backup = await encryptPrivateKeyBackup(
    accountId,
    phrase,
    identityPublicKey,
    privateBytes,
  )

  return {
    phrase,
    backup,
    deviceKeys: {
      accountId,
      deviceId: crypto.randomUUID(),
      identityPublicKey,
      identityPrivateKey,
      signingPublicKey: signingKeys.publicKey,
      signingPrivateKey: signingKeys.privateKey,
    },
  }
}

export async function restoreDeviceKeys(
  accountId: string,
  suppliedPhrase: string,
  backup: KeyBackup,
): Promise<DeviceKeys> {
  const phrase = normalizePhrase(suppliedPhrase)
  if (backup.protocolVersion !== 1 || !validateMnemonic(phrase, wordlist)) {
    throw new Error('Enter the 24-word recovery phrase exactly as it was saved.')
  }

  try {
    const recoveryKey = await deriveRecoveryKey(phrase, base64UrlToBytes(backup.salt))
    const privateBytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(base64UrlToBytes(backup.iv)),
        additionalData: new TextEncoder().encode(`howdy:identity-backup:v1:${accountId}`),
      },
      recoveryKey,
      toArrayBuffer(base64UrlToBytes(backup.ciphertext)),
    )
    const identityPrivateKey = await crypto.subtle.importKey(
      'pkcs8',
      privateBytes,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['decrypt'],
    )
    const signingKeys = await makeSigningKeys()
    return {
      accountId,
      deviceId: crypto.randomUUID(),
      identityPublicKey: backup.identityPublicKey,
      identityPrivateKey,
      signingPublicKey: signingKeys.publicKey,
      signingPrivateKey: signingKeys.privateKey,
    }
  } catch {
    throw new Error('That recovery phrase could not unlock this account.')
  }
}

export async function saveDeviceKeys(deviceKeys: DeviceKeys): Promise<void> {
  const database = await openKeyDatabase()
  try {
    const transaction = database.transaction(KEY_STORE, 'readwrite')
    const completed = transactionComplete(transaction)
    transaction.objectStore(KEY_STORE).put(deviceKeys)
    await completed
  } finally {
    database.close()
  }
}

export async function getSavedDeviceKeys(accountId: string): Promise<DeviceKeys | null> {
  const database = await openKeyDatabase()
  try {
    const transaction = database.transaction(KEY_STORE, 'readonly')
    const completed = transactionComplete(transaction)
    const request = transaction.objectStore(KEY_STORE).get(accountId)
    const value: unknown = await requestResult(request)
    await completed
    if (!isDeviceKeys(value) || value.accountId !== accountId) return null
    return value
  } finally {
    database.close()
  }
}

function isDeviceKeys(value: unknown): value is DeviceKeys {
  return (
    typeof value === 'object' &&
    value !== null &&
    'accountId' in value &&
    typeof value.accountId === 'string' &&
    'deviceId' in value &&
    typeof value.deviceId === 'string' &&
    'identityPublicKey' in value &&
    typeof value.identityPublicKey === 'string' &&
    'identityPrivateKey' in value &&
    value.identityPrivateKey instanceof CryptoKey &&
    'signingPublicKey' in value &&
    typeof value.signingPublicKey === 'string' &&
    'signingPrivateKey' in value &&
    value.signingPrivateKey instanceof CryptoKey
  )
}

function openKeyDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in globalThis)) {
    return Promise.reject(new Error('Encrypted device storage is not available in this browser.'))
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(KEY_DATABASE, KEY_DATABASE_VERSION)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(KEY_STORE)) {
        request.result.createObjectStore(KEY_STORE, { keyPath: 'accountId' })
      }
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error('Unable to open device-key storage.'))
    request.onblocked = () => reject(new Error('Device-key storage is blocked by another tab.'))
  })
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Device-key storage failed.'))
  })
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('Device-key storage transaction failed.'))
    }
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('Device-key storage transaction was aborted.'))
    }
  })
}

export async function encryptDirectMessage(
  deviceKeys: DeviceKeys,
  conversationId: string,
  senderId: string,
  clientMessageId: string,
  text: string,
  recipients: RecipientDevice[],
): Promise<{
  cryptoVersion: 1
  cryptoSuite: string
  ciphertext: string
  envelopes: Array<{ recipientDeviceId: string; ciphertext: string }>
}> {
  if (!text.trim() || Array.from(text).length > 2000) {
    throw new Error('Messages must be between 1 and 2000 characters.')
  }
  if (recipients.length === 0 || recipients.length > 64) {
    throw new Error('The conversation devices could not be loaded.')
  }

  const rawContentKey = crypto.getRandomValues(new Uint8Array(32))
  const contentKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(rawContentKey),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const associatedData = getAssociatedData(
    conversationId,
    senderId,
    deviceKeys.deviceId,
    clientMessageId,
  )
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(associatedData) },
      contentKey,
      toArrayBuffer(new TextEncoder().encode(text)),
    ),
  )
  const signedData = concatBytes(associatedData, iv, encrypted)
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      deviceKeys.signingPrivateKey,
      toArrayBuffer(signedData),
    ),
  )
  if (signature.length !== SIGNATURE_BYTES) {
    throw new Error('This browser returned an unsupported message signature.')
  }

  const ciphertext = bytesToBase64Url(concatBytes(iv, signature, encrypted))
  const envelopes = await Promise.all(
    recipients.map(async (recipient) => {
      const publicKey = await crypto.subtle.importKey(
        'spki',
        toArrayBuffer(base64UrlToBytes(recipient.identity_public_key)),
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        false,
        ['encrypt'],
      )
      const wrappedKey = await crypto.subtle.encrypt(
        { name: 'RSA-OAEP' },
        publicKey,
        toArrayBuffer(rawContentKey),
      )
      return {
        recipientDeviceId: recipient.id,
        ciphertext: bytesToBase64Url(new Uint8Array(wrappedKey)),
      }
    }),
  )

  return {
    cryptoVersion: 1,
    cryptoSuite: MESSAGE_CRYPTO_SUITE,
    ciphertext,
    envelopes,
  }
}

export async function decryptDirectMessage(
  deviceKeys: DeviceKeys,
  conversationId: string,
  message: EncryptedDirectMessage,
  senderSigningPublicKey: string,
): Promise<string> {
  if (message.cryptoVersion !== 1 || message.cryptoSuite !== MESSAGE_CRYPTO_SUITE) {
    throw new Error('This message uses an unsupported encryption version.')
  }
  const packed = base64UrlToBytes(message.ciphertext)
  if (packed.length <= 12 + SIGNATURE_BYTES + 16) {
    throw new Error('The encrypted message is incomplete.')
  }

  const iv = packed.slice(0, 12)
  const signature = packed.slice(12, 12 + SIGNATURE_BYTES)
  const encrypted = packed.slice(12 + SIGNATURE_BYTES)
  const associatedData = getAssociatedData(
    conversationId,
    message.senderId,
    message.senderDeviceId,
    message.clientMessageId,
  )
  const signingKey = await crypto.subtle.importKey(
    'spki',
    toArrayBuffer(base64UrlToBytes(senderSigningPublicKey)),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )
  const signedData = concatBytes(associatedData, iv, encrypted)
  const signatureValid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    toArrayBuffer(signature),
    toArrayBuffer(signedData),
  )
  if (!signatureValid) throw new Error('The sender signature could not be verified.')

  const rawContentKey = await crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    deviceKeys.identityPrivateKey,
    toArrayBuffer(base64UrlToBytes(message.envelope)),
  )
  const contentKey = await crypto.subtle.importKey(
    'raw',
    rawContentKey,
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  )
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(associatedData) },
    contentKey,
    toArrayBuffer(encrypted),
  )
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
}
