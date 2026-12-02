import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decryptDirectMessage,
  encryptDirectMessage,
  createManagedKeySetup,
  restoreManagedDeviceKeys,
} from './src/e2ee.ts'
import { decryptKeyEscrow, encryptKeyEscrow } from './src/key-escrow.ts'

test('direct messages decrypt on a device restored with the managed account key', {
  timeout: 30_000,
}, async () => {
  const alice = await createManagedKeySetup('alice')
  const bob = await createManagedKeySetup('bob')
  const restoredBob = await restoreManagedDeviceKeys(
    'bob',
    bob.deviceKeys.identityPublicKey,
    bob.identityPrivateKey,
  )
  const conversationId = 'conversation-test'
  const clientMessageId = crypto.randomUUID()
  const encrypted = await encryptDirectMessage(
    alice.deviceKeys,
    conversationId,
    'alice',
    clientMessageId,
    'hello individual chat',
    [
      {
        id: alice.deviceKeys.deviceId,
        identity_public_key: alice.deviceKeys.identityPublicKey,
      },
      {
        id: restoredBob.deviceId,
        identity_public_key: restoredBob.identityPublicKey,
      },
    ],
  )
  const bobEnvelope = encrypted.envelopes.find(
    ({ recipientDeviceId }) => recipientDeviceId === restoredBob.deviceId,
  )
  assert.ok(bobEnvelope)

  const message = {
    id: crypto.randomUUID(),
    senderId: 'alice',
    senderDeviceId: alice.deviceKeys.deviceId,
    clientMessageId,
    cryptoVersion: encrypted.cryptoVersion,
    cryptoSuite: encrypted.cryptoSuite,
    ciphertext: encrypted.ciphertext,
    envelope: bobEnvelope.ciphertext,
    createdAt: Date.now(),
  }

  assert.equal(
    await decryptDirectMessage(
      restoredBob,
      conversationId,
      message,
      alice.deviceKeys.signingPublicKey,
    ),
    'hello individual chat',
  )
  await assert.rejects(() =>
    decryptDirectMessage(
      restoredBob,
      conversationId,
      { ...message, ciphertext: `A${message.ciphertext.slice(1)}` },
      alice.deviceKeys.signingPublicKey,
    ),
  )
})

test('server key escrow encrypts and authenticates the account key', async () => {
  const secret = 'test-secret-with-more-than-thirty-two-characters'
  const privateKey = crypto.getRandomValues(new Uint8Array(64))
  const escrow = await encryptKeyEscrow(secret, 'alice', 'public-key', privateKey)

  assert.deepEqual(await decryptKeyEscrow(secret, 'alice', escrow), privateKey)
  await assert.rejects(() =>
    decryptKeyEscrow('another-test-secret-with-more-than-thirty-two-chars', 'alice', escrow),
  )
  await assert.rejects(() => decryptKeyEscrow(secret, 'bob', escrow))
})
