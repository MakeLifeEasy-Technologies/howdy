import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createNewKeySetup,
  decryptDirectMessage,
  encryptDirectMessage,
  restoreDeviceKeys,
} from './src/e2ee.ts'

test('direct messages decrypt for recipients, reject tampering, and restore from the recovery phrase', {
  timeout: 30_000,
}, async () => {
  const alice = await createNewKeySetup('alice')
  const bob = await createNewKeySetup('bob')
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
        id: bob.deviceKeys.deviceId,
        identity_public_key: bob.deviceKeys.identityPublicKey,
      },
    ],
  )
  const bobEnvelope = encrypted.envelopes.find(
    ({ recipientDeviceId }) => recipientDeviceId === bob.deviceKeys.deviceId,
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
      bob.deviceKeys,
      conversationId,
      message,
      alice.deviceKeys.signingPublicKey,
    ),
    'hello individual chat',
  )
  await assert.rejects(() =>
    decryptDirectMessage(
      bob.deviceKeys,
      conversationId,
      { ...message, ciphertext: `A${message.ciphertext.slice(1)}` },
      alice.deviceKeys.signingPublicKey,
    ),
  )
  await assert.rejects(() => restoreDeviceKeys('alice', bob.phrase, alice.backup))

  const restoredAlice = await restoreDeviceKeys('alice', alice.phrase, alice.backup)
  assert.equal(restoredAlice.identityPublicKey, alice.deviceKeys.identityPublicKey)
})
