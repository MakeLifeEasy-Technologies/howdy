const DATABASE_NAME = 'howdy-encrypted-history'
const DATABASE_VERSION = 1
const MESSAGE_STORE = 'messages'
const BY_CONVERSATION_INDEX = 'by-conversation'
const BY_ACCOUNT_DEVICE_INDEX = 'by-account-device'
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/

export interface EncryptedMessageRecord {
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

interface CachedEncryptedMessage extends EncryptedMessageRecord {
  accountId: string
  deviceId: string
  conversationId: string
}

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in globalThis)) {
    return Promise.reject(new Error('Encrypted history storage is not available in this browser.'))
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (database.objectStoreNames.contains(MESSAGE_STORE)) return

      const store = database.createObjectStore(MESSAGE_STORE, {
        keyPath: ['accountId', 'deviceId', 'id'],
      })
      store.createIndex(BY_CONVERSATION_INDEX, [
        'accountId',
        'deviceId',
        'conversationId',
        'createdAt',
        'id',
      ])
      store.createIndex(BY_ACCOUNT_DEVICE_INDEX, ['accountId', 'deviceId'])
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error ?? new Error('Unable to open encrypted history.'))
    request.onblocked = () => reject(new Error('Encrypted history upgrade is blocked by another tab.'))
  })
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('Encrypted history transaction failed.'))
    }
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('Encrypted history transaction was aborted.'))
    }
  })
}

function validateScope(accountId: string, deviceId: string, conversationId?: string): void {
  if (!accountId || !deviceId || (conversationId !== undefined && !conversationId)) {
    throw new Error('Account, device, and conversation identifiers are required.')
  }
}

function validateMessage(message: EncryptedMessageRecord): void {
  if (
    !message.id ||
    !message.senderId ||
    !message.senderDeviceId ||
    !message.clientMessageId ||
    !Number.isInteger(message.cryptoVersion) ||
    message.cryptoVersion < 1 ||
    !message.cryptoSuite ||
    message.cryptoSuite.length > 64 ||
    !Number.isInteger(message.createdAt) ||
    !BASE64URL_PATTERN.test(message.ciphertext) ||
    message.ciphertext.length > 131072 ||
    !BASE64URL_PATTERN.test(message.envelope) ||
    message.envelope.length > 16384
  ) {
    throw new Error('Only valid encrypted message records can be cached.')
  }
}

export async function cacheEncryptedMessage(
  accountId: string,
  deviceId: string,
  conversationId: string,
  message: EncryptedMessageRecord,
): Promise<void> {
  validateScope(accountId, deviceId, conversationId)
  validateMessage(message)

  const database = await openDatabase()
  try {
    const transaction = database.transaction(MESSAGE_STORE, 'readwrite')
    const completed = transactionComplete(transaction)
    const record: CachedEncryptedMessage = {
      accountId,
      deviceId,
      conversationId,
      id: message.id,
      senderId: message.senderId,
      senderDeviceId: message.senderDeviceId,
      clientMessageId: message.clientMessageId,
      cryptoVersion: message.cryptoVersion,
      cryptoSuite: message.cryptoSuite,
      ciphertext: message.ciphertext,
      envelope: message.envelope,
      createdAt: message.createdAt,
    }
    transaction.objectStore(MESSAGE_STORE).put(record)
    await completed
  } finally {
    database.close()
  }
}

export async function listCachedMessages(
  accountId: string,
  deviceId: string,
  conversationId: string,
  limit = 50,
): Promise<EncryptedMessageRecord[]> {
  validateScope(accountId, deviceId, conversationId)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('The encrypted history limit must be between 1 and 100.')
  }

  const database = await openDatabase()
  try {
    const transaction = database.transaction(MESSAGE_STORE, 'readonly')
    const completed = transactionComplete(transaction)
    const index = transaction.objectStore(MESSAGE_STORE).index(BY_CONVERSATION_INDEX)
    const range = IDBKeyRange.bound(
      [accountId, deviceId, conversationId, 0, ''],
      [accountId, deviceId, conversationId, Number.MAX_SAFE_INTEGER, '\uffff'],
    )
    const cached: CachedEncryptedMessage[] = []

    await new Promise<void>((resolve, reject) => {
      const request = index.openCursor(range, 'prev')
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor || cached.length >= limit) {
          resolve()
          return
        }
        cached.push(cursor.value as CachedEncryptedMessage)
        cursor.continue()
      }
      request.onerror = () => reject(request.error ?? new Error('Unable to read encrypted history.'))
    })
    await completed

    return cached.reverse().map((message) => ({
      id: message.id,
      senderId: message.senderId,
      senderDeviceId: message.senderDeviceId,
      clientMessageId: message.clientMessageId,
      cryptoVersion: message.cryptoVersion,
      cryptoSuite: message.cryptoSuite,
      ciphertext: message.ciphertext,
      envelope: message.envelope,
      createdAt: message.createdAt,
    }))
  } finally {
    database.close()
  }
}

export async function clearCachedConversation(
  accountId: string,
  deviceId: string,
  conversationId: string,
): Promise<void> {
  validateScope(accountId, deviceId, conversationId)

  const database = await openDatabase()
  try {
    const transaction = database.transaction(MESSAGE_STORE, 'readwrite')
    const completed = transactionComplete(transaction)
    const index = transaction.objectStore(MESSAGE_STORE).index(BY_CONVERSATION_INDEX)
    const range = IDBKeyRange.bound(
      [accountId, deviceId, conversationId, 0, ''],
      [accountId, deviceId, conversationId, Number.MAX_SAFE_INTEGER, '\uffff'],
    )
    const request = index.openCursor(range)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      cursor.delete()
      cursor.continue()
    }
    request.onerror = () => {
      transaction.abort()
    }
    await completed
  } finally {
    database.close()
  }
}

export async function clearCachedAccountHistory(
  accountId: string,
  deviceId: string,
): Promise<void> {
  validateScope(accountId, deviceId)

  const database = await openDatabase()
  try {
    const transaction = database.transaction(MESSAGE_STORE, 'readwrite')
    const completed = transactionComplete(transaction)
    const index = transaction.objectStore(MESSAGE_STORE).index(BY_ACCOUNT_DEVICE_INDEX)
    const range = IDBKeyRange.only([accountId, deviceId])
    index.openKeyCursor(range).onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursor | null>).result
      if (!cursor) return
      transaction.objectStore(MESSAGE_STORE).delete(cursor.primaryKey)
      cursor.continue()
    }
    await completed
  } finally {
    database.close()
  }
}
