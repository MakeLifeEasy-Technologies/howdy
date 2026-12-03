import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  createManagedKeySetup,
  deleteSavedDeviceKeys,
  decryptDirectMessage,
  encryptDirectMessage,
  getSavedDeviceKeys,
  restoreManagedDeviceKeys,
  saveDeviceKeys,
  type DeviceKeys,
  type EncryptedDirectMessage,
  type ManagedKeySetup,
  type RecipientDevice,
} from './e2ee'
import './App.css'

type User = { id: string; email: string }
type Profile = { displayName: string; about: string; updatedAt: number }
type DirectoryProfile = Profile & {
  userId: string
  email: string
  hasProfile: boolean
  hasDevice: boolean
  isRegistered: boolean
}
type Conversation = {
  id: string
  kind: 'direct' | 'group'
  createdAt: number
  lastMessageAt: number | null
  peerUserId: string | null
  peerEmail: string | null
  peerName: string | null
  peerIsOnline: boolean
  peerLastSeenAt: number | null
}
type ConversationDevice = RecipientDevice & {
  user_id: string
  signing_public_key: string
  revoked_at: number | null
}
type DirectChatMessage = EncryptedDirectMessage & { text: string }
type ChatMessage = {
  id: string
  userId: string
  email: string
  text: string
  createdAt: number
}
type SocketState = 'connecting' | 'connected' | 'disconnected'
type CryptoSetupState = 'loading' | 'legacy' | 'ready' | 'error'
type LegacyKeyBackup = {
  protocolVersion: 1
  identityPublicKey: string
  salt: string
  iv: string
  ciphertext: string
  createdAt?: number
}
type ManagedKeyEscrow = {
  protocolVersion: 1
  identityPublicKey: string
  identityPrivateKey: string
}

function Icon({ name, size = 20 }: { name: 'chat' | 'arrow' | 'logout'; size?: number }) {
  const paths = {
    chat: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.8-3.2A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    logout: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

async function getApiError(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string'
    ) {
      return body.error
    }
  } catch {
    return fallback
  }
  return fallback
}

function getUser(body: unknown): User | null {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('user' in body) ||
    typeof body.user !== 'object' ||
    body.user === null ||
    !('id' in body.user) ||
    typeof body.user.id !== 'string' ||
    !('email' in body.user) ||
    typeof body.user.email !== 'string'
  ) {
    return null
  }
  return { id: body.user.id, email: body.user.email }
}

function getProfile(body: unknown): Profile | null {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('profile' in body) ||
    typeof body.profile !== 'object' ||
    body.profile === null ||
    !('displayName' in body.profile) ||
    typeof body.profile.displayName !== 'string' ||
    !('about' in body.profile) ||
    typeof body.profile.about !== 'string' ||
    !('updatedAt' in body.profile) ||
    typeof body.profile.updatedAt !== 'number'
  ) {
    return null
  }
  return {
    displayName: body.profile.displayName,
    about: body.profile.about,
    updatedAt: body.profile.updatedAt,
  }
}

function getDirectoryProfiles(body: unknown): DirectoryProfile[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('profiles' in body) ||
    !Array.isArray(body.profiles)
  ) {
    return []
  }
  return body.profiles.filter(
    (profile): profile is DirectoryProfile =>
      typeof profile === 'object' &&
      profile !== null &&
      'userId' in profile &&
      typeof profile.userId === 'string' &&
      'email' in profile &&
      typeof profile.email === 'string' &&
      'displayName' in profile &&
      typeof profile.displayName === 'string' &&
      'about' in profile &&
      typeof profile.about === 'string' &&
      'updatedAt' in profile &&
      typeof profile.updatedAt === 'number' &&
      'hasProfile' in profile &&
      typeof profile.hasProfile === 'boolean' &&
      'hasDevice' in profile &&
      typeof profile.hasDevice === 'boolean' &&
      'isRegistered' in profile &&
      typeof profile.isRegistered === 'boolean',
  )
}

function getKeyBackup(body: unknown): LegacyKeyBackup | null | undefined {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('backup' in body)
  ) {
    return undefined
  }
  if (body.backup === null) return null
  if (
    typeof body.backup !== 'object' ||
    body.backup === null ||
    !('protocolVersion' in body.backup) ||
    body.backup.protocolVersion !== 1 ||
    !('identityPublicKey' in body.backup) ||
    typeof body.backup.identityPublicKey !== 'string' ||
    !('salt' in body.backup) ||
    typeof body.backup.salt !== 'string' ||
    !('iv' in body.backup) ||
    typeof body.backup.iv !== 'string' ||
    !('ciphertext' in body.backup) ||
    typeof body.backup.ciphertext !== 'string'
  ) {
    return undefined
  }
  return {
    protocolVersion: 1,
    identityPublicKey: body.backup.identityPublicKey,
    salt: body.backup.salt,
    iv: body.backup.iv,
    ciphertext: body.backup.ciphertext,
    ...('createdAt' in body.backup && typeof body.backup.createdAt === 'number'
      ? { createdAt: body.backup.createdAt }
      : {}),
  }
}

function getManagedKeyEscrow(body: unknown): ManagedKeyEscrow | null | undefined {
  if (typeof body !== 'object' || body === null || !('escrow' in body)) return undefined
  if (body.escrow === null) return null
  if (
    typeof body.escrow !== 'object' ||
    body.escrow === null ||
    !('protocolVersion' in body.escrow) ||
    body.escrow.protocolVersion !== 1 ||
    !('identityPublicKey' in body.escrow) ||
    typeof body.escrow.identityPublicKey !== 'string' ||
    !('identityPrivateKey' in body.escrow) ||
    typeof body.escrow.identityPrivateKey !== 'string'
  ) {
    return undefined
  }
  return {
    protocolVersion: 1,
    identityPublicKey: body.escrow.identityPublicKey,
    identityPrivateKey: body.escrow.identityPrivateKey,
  }
}

function getConversations(body: unknown): Conversation[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('conversations' in body) ||
    !Array.isArray(body.conversations)
  ) {
    return []
  }
  return body.conversations.flatMap((conversation): Conversation[] => {
    if (
      typeof conversation !== 'object' ||
      conversation === null ||
      !('id' in conversation) ||
      typeof conversation.id !== 'string' ||
      !('kind' in conversation) ||
      (conversation.kind !== 'direct' && conversation.kind !== 'group') ||
      !('created_at' in conversation) ||
      typeof conversation.created_at !== 'number'
    ) {
      return []
    }
    return [{
      id: conversation.id,
      kind: conversation.kind,
      createdAt: conversation.created_at,
      lastMessageAt:
        'last_message_at' in conversation && typeof conversation.last_message_at === 'number'
          ? conversation.last_message_at
          : null,
      peerUserId:
        'peer_user_id' in conversation && typeof conversation.peer_user_id === 'string'
          ? conversation.peer_user_id
          : null,
      peerEmail:
        'peer_email' in conversation && typeof conversation.peer_email === 'string'
          ? conversation.peer_email
          : null,
      peerName:
        'peer_name' in conversation && typeof conversation.peer_name === 'string'
          ? conversation.peer_name
          : null,
      peerIsOnline: 'peer_is_online' in conversation && conversation.peer_is_online === 1,
      peerLastSeenAt:
        'peer_last_seen_at' in conversation && typeof conversation.peer_last_seen_at === 'number'
          ? conversation.peer_last_seen_at
          : null,
    }]
  })
}

function getUnreadCounts(body: unknown): Record<string, number> {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('unread' in body) ||
    typeof body.unread !== 'object' ||
    body.unread === null ||
    Array.isArray(body.unread)
  ) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(body.unread).filter(
      ([conversationId, count]) =>
        typeof conversationId === 'string' && typeof count === 'number' && count > 0,
    ),
  )
}

function getConversationDevices(body: unknown): ConversationDevice[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('devices' in body) ||
    !Array.isArray(body.devices)
  ) {
    return []
  }
  return body.devices.filter(
    (device): device is ConversationDevice =>
      typeof device === 'object' &&
      device !== null &&
      'id' in device &&
      typeof device.id === 'string' &&
      'user_id' in device &&
      typeof device.user_id === 'string' &&
      'identity_public_key' in device &&
      typeof device.identity_public_key === 'string' &&
      'signing_public_key' in device &&
      typeof device.signing_public_key === 'string' &&
      'revoked_at' in device &&
      (device.revoked_at === null || typeof device.revoked_at === 'number'),
  )
}

function getEncryptedMessages(body: unknown): EncryptedDirectMessage[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('messages' in body) ||
    !Array.isArray(body.messages)
  ) {
    return []
  }
  return body.messages.filter(
    (message): message is EncryptedDirectMessage =>
      typeof message === 'object' &&
      message !== null &&
      'id' in message &&
      typeof message.id === 'string' &&
      'senderId' in message &&
      typeof message.senderId === 'string' &&
      'senderDeviceId' in message &&
      typeof message.senderDeviceId === 'string' &&
      'clientMessageId' in message &&
      typeof message.clientMessageId === 'string' &&
      'cryptoVersion' in message &&
      typeof message.cryptoVersion === 'number' &&
      'cryptoSuite' in message &&
      typeof message.cryptoSuite === 'string' &&
      'ciphertext' in message &&
      typeof message.ciphertext === 'string' &&
      'envelope' in message &&
      typeof message.envelope === 'string' &&
      'createdAt' in message &&
      typeof message.createdAt === 'number',
  )
}

class DeviceRegistrationError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function loadDecryptedMessages(
  conversationId: string,
  deviceKeys: DeviceKeys,
): Promise<DirectChatMessage[]> {
  const [devicesResponse, messagesResponse] = await Promise.all([
    fetch(`/api/conversations/${conversationId}/devices`, { credentials: 'same-origin' }),
    fetch(
      `/api/conversations/${conversationId}/messages?deviceId=${encodeURIComponent(deviceKeys.deviceId)}`,
      { credentials: 'same-origin' },
    ),
  ])
  if (!devicesResponse.ok) {
    throw new Error(await getApiError(devicesResponse, 'Unable to load encryption keys.'))
  }
  if (!messagesResponse.ok) {
    throw new Error(await getApiError(messagesResponse, 'Unable to load direct messages.'))
  }

  const devices = getConversationDevices(await devicesResponse.json())
  const messages = getEncryptedMessages(await messagesResponse.json())
  const signingKeys = new Map(devices.map((device) => [device.id, device.signing_public_key]))

  return Promise.all(
    messages.map(async (message) => {
      const signingKey = signingKeys.get(message.senderDeviceId)
      if (!signingKey) throw new Error('A sender device key is missing for this message.')
      const text = await decryptDirectMessage(deviceKeys, conversationId, message, signingKey)
      return { ...message, text }
    }),
  )
}

async function registerDeviceKeys(deviceKeys: DeviceKeys): Promise<void> {
  const response = await fetch('/api/devices', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: deviceKeys.deviceId,
      identityPublicKey: deviceKeys.identityPublicKey,
      signingPublicKey: deviceKeys.signingPublicKey,
    }),
  })
  if (!response.ok) {
    throw new DeviceRegistrationError(
      await getApiError(response, 'Unable to register this encrypted device.'),
      response.status,
    )
  }
}

async function saveManagedKeyEscrow(setup: ManagedKeySetup): Promise<void> {
  const response = await fetch('/api/key-escrow', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      identityPublicKey: setup.deviceKeys.identityPublicKey,
      identityPrivateKey: setup.identityPrivateKey,
    }),
  })
  if (!response.ok) {
    throw new Error(await getApiError(response, 'Unable to save automatic key recovery.'))
  }
  const body: unknown = await response.json()
  if (
    typeof body !== 'object' ||
    body === null ||
    !('escrow' in body) ||
    typeof body.escrow !== 'object' ||
    body.escrow === null ||
    !('identityPublicKey' in body.escrow) ||
    body.escrow.identityPublicKey !== setup.deviceKeys.identityPublicKey
  ) {
    throw new Error('The key service returned an invalid escrow record.')
  }
}

function getCreatedConversationId(body: unknown): string | null {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('conversation' in body) ||
    typeof body.conversation !== 'object' ||
    body.conversation === null ||
    !('id' in body.conversation) ||
    typeof body.conversation.id !== 'string'
  ) {
    return null
  }
  return body.conversation.id
}

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase()
}

function isChatMessage(value: unknown): value is ChatMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'userId' in value &&
    typeof value.userId === 'string' &&
    'email' in value &&
    typeof value.email === 'string' &&
    'text' in value &&
    typeof value.text === 'string' &&
    'createdAt' in value &&
    typeof value.createdAt === 'number'
  )
}

function getChatMessages(body: unknown): ChatMessage[] {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('messages' in body) ||
    !Array.isArray(body.messages)
  ) {
    return []
  }
  return body.messages.filter(isChatMessage)
}

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort(
    (first, second) => first.createdAt - second.createdAt || first.id.localeCompare(second.id),
  )
}

function formatTime(createdAt: number): string {
  return new Date(createdAt * 1000).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatLastSeen(lastSeenAt: number | null): string {
  if (lastSeenAt === null) return 'Offline'

  const lastSeen = new Date(lastSeenAt * 1000)
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const lastSeenStart = new Date(lastSeen.getFullYear(), lastSeen.getMonth(), lastSeen.getDate())
  const daysAgo = Math.round((todayStart.getTime() - lastSeenStart.getTime()) / 86_400_000)
  const time = lastSeen.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

  if (daysAgo === 0) return `Last seen today at ${time}`
  if (daysAgo === 1) return `Last seen yesterday at ${time}`
  const date = lastSeen.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: lastSeen.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
  return `Last seen ${date} at ${time}`
}

function localDateKey(createdAt: number): string {
  const date = new Date(createdAt * 1000)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function formatMessageDate(createdAt: number): string {
  const messageDate = new Date(createdAt * 1000)
  const today = new Date()
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const messageStart = new Date(
    messageDate.getFullYear(),
    messageDate.getMonth(),
    messageDate.getDate(),
  )
  const daysAgo = Math.round((todayStart.getTime() - messageStart.getTime()) / 86_400_000)
  if (daysAgo === 0) return 'TODAY'
  if (daysAgo === 1) return 'YESTERDAY'
  return messageDate.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: messageDate.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  }).toUpperCase()
}

function App() {
  const [authReady, setAuthReady] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [loginError, setLoginError] = useState('')
  const [loginNotice, setLoginNotice] = useState('')
  const [loginEmail, setLoginEmail] = useState('')
  const [loginCode, setLoginCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [cryptoSetupState, setCryptoSetupState] = useState<CryptoSetupState>('loading')
  const [deviceKeys, setDeviceKeys] = useState<DeviceKeys | null>(null)
  const [remoteKeyBackup, setRemoteKeyBackup] = useState<LegacyKeyBackup | null>(null)
  const [cryptoBusy, setCryptoBusy] = useState(false)
  const [cryptoError, setCryptoError] = useState('')
  const [resetAcknowledged, setResetAcknowledged] = useState(false)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({})
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null)
  const [directMessages, setDirectMessages] = useState<DirectChatMessage[]>([])
  const [loadedDirectConversationId, setLoadedDirectConversationId] = useState<string | null>(null)
  const [directError, setDirectError] = useState('')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileDialogOpen, setProfileDialogOpen] = useState(false)
  const [profileDraftName, setProfileDraftName] = useState('')
  const [profileDraftAbout, setProfileDraftAbout] = useState('')
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [directory, setDirectory] = useState<DirectoryProfile[]>([])
  const [directoryError, setDirectoryError] = useState('')
  const [peopleSearch, setPeopleSearch] = useState('')
  const [loadedDirectorySearch, setLoadedDirectorySearch] = useState<string | null>(null)
  const [selectedProfile, setSelectedProfile] = useState<DirectoryProfile | null>(null)
  const [mobileListOpen, setMobileListOpen] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [socketState, setSocketState] = useState<SocketState>('connecting')
  const [teamActivePeopleCount, setTeamActivePeopleCount] = useState<number | null>(null)
  const [chatError, setChatError] = useState('')
  const socketRef = useRef<WebSocket | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let active = true
    void fetch('/api/me', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!active || response.status === 401) return
        if (!response.ok) {
          setLoginError(await getApiError(response, 'Unable to check your sign-in status.'))
          return
        }

        const signedInUser = getUser(await response.json())
        if (signedInUser) setUser(signedInUser)
        else setLoginError('The account service returned an invalid response.')
      })
      .catch(() => {
        if (active) setLoginError('The account service could not be reached.')
      })
      .finally(() => {
        if (active) setAuthReady(true)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const messengerActive = Boolean(user && cryptoSetupState === 'ready')
    document.body.classList.toggle('messenger-layout-active', messengerActive)
    document.documentElement.classList.toggle('messenger-layout-active', messengerActive)
    return () => {
      document.body.classList.remove('messenger-layout-active')
      document.documentElement.classList.remove('messenger-layout-active')
    }
  }, [user, cryptoSetupState])

  useEffect(() => {
    if (!user) return
    let active = true

    void fetch('/api/profile', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!active) return
        if (!response.ok) {
          setProfileError(await getApiError(response, 'Unable to load your profile.'))
          return
        }
        const nextProfile = getProfile(await response.json())
        setProfile(nextProfile)
      })
      .catch(() => {
        if (active) setProfileError('Unable to load your profile.')
      })

    return () => {
      active = false
    }
  }, [user])

  useEffect(() => {
    if (!user) return
    let active = true

    void (async () => {
      try {
        const savedKeys = await getSavedDeviceKeys(user.id)
        if (savedKeys) {
          try {
            await registerDeviceKeys(savedKeys)
            if (!active) return
            setDeviceKeys(savedKeys)
            setCryptoSetupState('ready')
            return
          } catch (error) {
            if (!(error instanceof DeviceRegistrationError) || error.status !== 409) throw error
            await deleteSavedDeviceKeys(user.id)
          }
        }

        const escrowResponse = await fetch('/api/key-escrow', { credentials: 'same-origin' })
        if (!escrowResponse.ok) {
          throw new Error(await getApiError(escrowResponse, 'Unable to load automatic key recovery.'))
        }
        const escrow = getManagedKeyEscrow(await escrowResponse.json())
        if (escrow === undefined) throw new Error('The key service returned an invalid response.')
        if (escrow) {
          const restoredKeys = await restoreManagedDeviceKeys(
            user.id,
            escrow.identityPublicKey,
            escrow.identityPrivateKey,
          )
          if (!active) return
          await saveDeviceKeys(restoredKeys)
          await registerDeviceKeys(restoredKeys)
          setDeviceKeys(restoredKeys)
          setCryptoSetupState('ready')
          return
        }

        const response = await fetch('/api/key-backup', { credentials: 'same-origin' })
        if (!response.ok) {
          throw new Error(await getApiError(response, 'Unable to load encrypted account keys.'))
        }
        const backup = getKeyBackup(await response.json())
        if (backup === undefined) throw new Error('The key service returned an invalid response.')
        if (backup) {
          if (!active) return
          setRemoteKeyBackup(backup)
          setCryptoSetupState('legacy')
          return
        }

        const setup = await createManagedKeySetup(user.id)
        if (!active) return
        await saveManagedKeyEscrow(setup)
        await saveDeviceKeys(setup.deviceKeys)
        await registerDeviceKeys(setup.deviceKeys)
        setDeviceKeys(setup.deviceKeys)
        setCryptoSetupState('ready')
      } catch (error) {
        if (!active) return
        setCryptoError(error instanceof Error ? error.message : 'Unable to initialize encryption.')
        setCryptoSetupState('error')
      }
    })()

    return () => {
      active = false
    }
  }, [user])

  useEffect(() => {
    if (!user) return
    let active = true
    const search = peopleSearch
    const timer = window.setTimeout(() => {
      void fetch(`/api/profiles?q=${encodeURIComponent(search)}`, {
        credentials: 'same-origin',
      })
        .then(async (response) => {
          if (!active) return
          if (!response.ok) {
            setDirectoryError(await getApiError(response, 'Unable to load people.'))
            setLoadedDirectorySearch(search)
            return
          }
          setDirectory(getDirectoryProfiles(await response.json()))
          setDirectoryError('')
          setLoadedDirectorySearch(search)
        })
        .catch(() => {
          if (active) {
            setDirectoryError('Unable to load people.')
            setLoadedDirectorySearch(search)
          }
        })
    }, 200)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [user, peopleSearch])

  const directoryLoading = loadedDirectorySearch !== peopleSearch

  useEffect(() => {
    if (!user) return
    let active = true

    void fetch('/api/chat/messages', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!active) return
        if (!response.ok) {
          setChatError(await getApiError(response, 'Unable to load team chat history.'))
          return
        }
        const body: unknown = await response.json()
        setMessages((current) => mergeMessages(current, getChatMessages(body)))
      })
      .catch(() => {
        if (active) setChatError('Unable to load team chat history.')
      })

    const socketUrl = new URL('/api/chat/socket', window.location.href)
    socketUrl.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(socketUrl)
    socketRef.current = socket
    socket.onopen = () => {
      if (active) setSocketState('connected')
    }
    socket.onmessage = (event: MessageEvent<string>) => {
      if (!active) return
      let payload: unknown
      try {
        payload = JSON.parse(event.data)
      } catch {
        setChatError('The chat server sent an invalid response.')
        return
      }

      const incomingMessage =
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'message' &&
        'message' in payload &&
        isChatMessage(payload.message)
          ? payload.message
          : null
      if (incomingMessage) {
        setMessages((current) => mergeMessages(current, [incomingMessage]))
      } else if (
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'presence' &&
        'activePeopleCount' in payload &&
        typeof payload.activePeopleCount === 'number' &&
        Number.isInteger(payload.activePeopleCount) &&
        payload.activePeopleCount >= 0
      ) {
        setTeamActivePeopleCount(payload.activePeopleCount)
      } else if (
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'error' &&
        'message' in payload &&
        typeof payload.message === 'string'
      ) {
        setChatError(payload.message)
      }
    }
    socket.onclose = () => {
      if (active) {
        setSocketState('disconnected')
        setTeamActivePeopleCount(null)
      }
    }
    socket.onerror = () => {
      if (active) setChatError('The team chat connection failed.')
    }

    return () => {
      active = false
      socketRef.current = null
      socket.close(1000, 'Page closed.')
    }
  }, [user])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, directMessages])

  useEffect(() => {
    const totalUnread = Object.values(unreadCounts).reduce((total, count) => total + count, 0)
    document.title = totalUnread > 0 ? `(${Math.min(99, totalUnread)}) Howdy` : 'Howdy'
  }, [unreadCounts])

  useEffect(() => {
    if (!user || cryptoSetupState !== 'ready') return
    let active = true

    void fetch('/api/conversations', { credentials: 'same-origin' })
      .then(async (response) => {
        if (!active) return
        if (!response.ok) {
          setDirectError(await getApiError(response, 'Unable to load direct chats.'))
          return
        }
        setConversations(getConversations(await response.json()))
      })
      .catch(() => {
        if (active) setDirectError('Unable to load direct chats.')
      })

    return () => {
      active = false
    }
  }, [user, cryptoSetupState])

  useEffect(() => {
    if (!user || !deviceKeys || cryptoSetupState !== 'ready') return

    const heartbeat = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        await registerDeviceKeys(deviceKeys)
      } catch {
        // Presence expires automatically when this device stops checking in.
      }
    }

    void heartbeat()
    const timer = window.setInterval(() => void heartbeat(), 30_000)
    document.addEventListener('visibilitychange', heartbeat)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', heartbeat)
    }
  }, [user, deviceKeys, cryptoSetupState])

  useEffect(() => {
    if (!user || cryptoSetupState !== 'ready') return
    let active = true

    const refreshUnreadCounts = async () => {
      try {
        const response = await fetch('/api/conversations/unread', { credentials: 'same-origin' })
        if (!response.ok) return
        const body: unknown = await response.json()
        if (active) setUnreadCounts(getUnreadCounts(body))
      } catch {
        // The next refresh will reconcile counts when the network is available.
      }
    }

    const refreshConversationStatus = async () => {
      try {
        const response = await fetch('/api/conversations', { credentials: 'same-origin' })
        if (!response.ok) return
        const body: unknown = await response.json()
        if (active) setConversations(getConversations(body))
      } catch {
        // Keep the last known status until a later refresh succeeds.
      }
    }

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshUnreadCounts()
        void refreshConversationStatus()
      }
    }
    void refreshUnreadCounts()
    void refreshConversationStatus()
    const timer = window.setInterval(refreshWhenVisible, 15_000)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [user, cryptoSetupState])

  useEffect(() => {
    if (!selectedConversationId || !deviceKeys) return
    let active = true
    const conversationId = selectedConversationId

    const refreshMessages = async () => {
      try {
        const decryptedMessages = await loadDecryptedMessages(conversationId, deviceKeys)
        if (!active) return
        setDirectMessages(decryptedMessages)
        setDirectError('')
        try {
          await fetch(`/api/conversations/${conversationId}/read`, {
            method: 'POST',
            credentials: 'same-origin',
          })
          const unreadResponse = await fetch('/api/conversations/unread', {
            credentials: 'same-origin',
          })
          if (active && unreadResponse.ok) {
            setUnreadCounts(getUnreadCounts(await unreadResponse.json()))
          }
        } catch {
          // The unread count refresh will retry when connectivity returns.
        }
      } catch (error) {
        if (!active) return
        setDirectError(error instanceof Error ? error.message : 'Unable to decrypt direct messages.')
      } finally {
        if (active) setLoadedDirectConversationId(conversationId)
      }
    }

    void refreshMessages()
    const socketUrl = new URL(
      `/api/conversations/${conversationId}/socket`,
      window.location.href,
    )
    socketUrl.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(socketUrl)
    socket.onmessage = (event: MessageEvent<string>) => {
      if (!active) return
      let payload: unknown
      try {
        payload = JSON.parse(event.data)
      } catch {
        setDirectError('The direct chat server sent an invalid response.')
        return
      }
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'type' in payload &&
        payload.type === 'message-available'
      ) {
        void refreshMessages()
      }
    }
    socket.onerror = () => {
      if (active) setDirectError('Live updates are unavailable; reload the chat to sync messages.')
    }

    return () => {
      active = false
      socket.close(1000, 'Conversation changed.')
    }
  }, [selectedConversationId, deviceKeys])

  function signOut() {
    window.location.assign('/api/logout')
  }

  function openProfileEditor() {
    setProfileDraftName(profile?.displayName ?? user?.email.split('@')[0] ?? '')
    setProfileDraftAbout(profile?.about ?? '')
    setProfileError('')
    setProfileDialogOpen(true)
  }

  async function resetEncryptionKeys() {
    if (!user || !remoteKeyBackup || !resetAcknowledged) return
    setCryptoError('')
    setCryptoBusy(true)
    try {
      const response = await fetch('/api/encryption/reset', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      })
      if (!response.ok) {
        throw new Error(await getApiError(response, 'Unable to reset encrypted chat.'))
      }

      await deleteSavedDeviceKeys(user.id)
      const setup = await createManagedKeySetup(user.id)
      await saveManagedKeyEscrow(setup)
      await saveDeviceKeys(setup.deviceKeys)
      await registerDeviceKeys(setup.deviceKeys)
      setRemoteKeyBackup(null)
      setDeviceKeys(setup.deviceKeys)
      setCryptoSetupState('ready')
    } catch (error) {
      setCryptoError(error instanceof Error ? error.message : 'Unable to reset encrypted chat.')
    } finally {
      setCryptoBusy(false)
    }
  }

  async function startDirectConversation(person: DirectoryProfile) {
    if (!person.isRegistered) return
    setProfileError('')
    try {
      const response = await fetch('/api/conversations/direct', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: person.email }),
      })
      if (!response.ok) {
        setProfileError(await getApiError(response, 'Unable to start a direct chat.'))
        return
      }
      const conversationId = getCreatedConversationId(await response.json())
      if (!conversationId) {
        setProfileError('The conversation service returned an invalid response.')
        return
      }

      const listResponse = await fetch('/api/conversations', { credentials: 'same-origin' })
      if (!listResponse.ok) {
        setProfileError(await getApiError(listResponse, 'Unable to load direct chats.'))
        return
      }
      setConversations(getConversations(await listResponse.json()))
      setDirectMessages([])
      setLoadedDirectConversationId(null)
      setDirectError('')
      setSelectedConversationId(conversationId)
      setSelectedProfile(null)
      setMobileListOpen(false)
    } catch {
      setProfileError('Unable to start a direct chat.')
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!user) return

    setProfileError('')
    setProfileBusy(true)
    try {
      const response = await fetch('/api/profile', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          displayName: profileDraftName,
          about: profileDraftAbout,
        }),
      })
      if (!response.ok) {
        setProfileError(await getApiError(response, 'Unable to save your profile.'))
        return
      }

      const savedProfile = getProfile(await response.json())
      if (!savedProfile) {
        setProfileError('The profile service returned an invalid response.')
        return
      }
      setProfile(savedProfile)
      setProfileDialogOpen(false)
    } catch {
      setProfileError('Unable to save your profile.')
    } finally {
      setProfileBusy(false)
    }
  }

  async function sendLoginCode(email: string) {
    setLoginError('')
    setLoginNotice('')
    setAuthBusy(true)
    try {
      const response = await fetch('/api/auth/request-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      if (!response.ok) {
        setLoginError(await getApiError(response, 'Unable to send a sign-in code.'))
        return
      }

      setCodeSent(true)
      setLoginNotice('If this is an active employee mailbox, your code is in MakeLifeEasy Mail. Check your Inbox.')
    } catch {
      setLoginError('The account service could not be reached.')
    } finally {
      setAuthBusy(false)
    }
  }

  async function requestLoginCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await sendLoginCode(loginEmail.trim())
  }

  async function verifyLoginCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginError('')
    setLoginNotice('')
    setAuthBusy(true)
    try {
      const response = await fetch('/api/auth/verify-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: loginEmail.trim(), code: loginCode.trim() }),
      })
      if (!response.ok) {
        setLoginError(await getApiError(response, 'Unable to verify that code.'))
        return
      }

      const signedInUser = getUser(await response.json())
      if (!signedInUser) {
        setLoginError('The account service returned an invalid response.')
        return
      }
      setUser(signedInUser)
    } catch {
      setLoginError('The account service could not be reached.')
    } finally {
      setAuthBusy(false)
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
    if (selectedConversationId) {
      if (!user || !deviceKeys || !text) return
      setDirectError('')
      try {
        const devicesResponse = await fetch(
          `/api/conversations/${selectedConversationId}/devices`,
          { credentials: 'same-origin' },
        )
        if (!devicesResponse.ok) {
          setDirectError(await getApiError(devicesResponse, 'Unable to load encryption keys.'))
          return
        }
        const recipients = getConversationDevices(await devicesResponse.json())
          .filter((device) => device.revoked_at === null)
        const clientMessageId = crypto.randomUUID()
        const encrypted = await encryptDirectMessage(
          deviceKeys,
          selectedConversationId,
          user.id,
          clientMessageId,
          text,
          recipients,
        )
        const response = await fetch(
          `/api/conversations/${selectedConversationId}/messages`,
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              senderDeviceId: deviceKeys.deviceId,
              clientMessageId,
              ...encrypted,
            }),
          },
        )
        if (!response.ok) {
          setDirectError(await getApiError(response, 'Unable to send the encrypted message.'))
          return
        }
        setDraft('')
        setDirectMessages(await loadDecryptedMessages(selectedConversationId, deviceKeys))
        setLoadedDirectConversationId(selectedConversationId)
      } catch (error) {
        setDirectError(error instanceof Error ? error.message : 'Unable to send the encrypted message.')
      }
      return
    }

    const socket = socketRef.current
    if (
      !text ||
      Array.from(text).length > 2000 ||
      !socket ||
      socket.readyState !== WebSocket.OPEN
    ) {
      return
    }

    socket.send(JSON.stringify({ type: 'message', text }))
    setDraft('')
    setChatError('')
  }

  if (!authReady) {
    return (
      <main className="login-page">
        <section className="login-panel">
          <p className="login-description">Checking your account…</p>
        </section>
      </main>
    )
  }

  if (user && cryptoSetupState !== 'ready') {
    return (
      <main className="crypto-setup-page">
        <section className="crypto-setup-card">
          <a className="brand crypto-setup-brand" href="#home">
            <span className="brand-mark"><Icon name="chat" size={22} /></span>
            howdy
          </a>
          {cryptoSetupState === 'loading' && (
            <>
              <h1>Preparing your chats…</h1>
              <p>Checking this browser’s private device keys.</p>
            </>
          )}
          {cryptoSetupState === 'legacy' && remoteKeyBackup && (
            <>
              <span className="eyebrow">ONE-TIME ENCRYPTION RESET</span>
              <h1>Continue without a recovery phrase</h1>
              <p>
                This account still has an older key that can only be opened with its recovery
                phrase. Email sign-in is enough for the new automatic recovery, but it cannot
                unlock that old key.
              </p>
              <p className="crypto-warning">
                Resetting makes existing direct messages unreadable and signs out other registered
                devices from encrypted chat. Team chat is not affected. This cannot be undone.
              </p>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={resetAcknowledged}
                  onChange={(event) => setResetAcknowledged(event.target.checked)}
                  disabled={cryptoBusy}
                />
                <span>I understand that old direct messages will no longer be readable.</span>
              </label>
              {cryptoError && <p className="form-error" role="alert">{cryptoError}</p>}
              <button
                className="primary-button"
                type="button"
                onClick={() => void resetEncryptionKeys()}
                disabled={cryptoBusy || !resetAcknowledged}
              >
                {cryptoBusy ? 'Resetting…' : 'Reset and continue'}
                <Icon name="arrow" size={18} />
              </button>
            </>
          )}
          {cryptoSetupState === 'error' && (
            <>
              <h1>Chats could not start</h1>
              <p className="form-error" role="alert">
                {cryptoError || 'The browser could not initialize private device keys.'}
              </p>
              <button
                className="primary-button"
                type="button"
                onClick={() => window.location.reload()}
              >
                Retry
                <Icon name="arrow" size={18} />
              </button>
            </>
          )}
          <a className="back-link crypto-signout" href="/api/logout">Sign out</a>
        </section>
      </main>
    )
  }

  if (user) {
    const activeConversation = conversations.find(
      (conversation) => conversation.id === selectedConversationId,
    )
    const activeConversationTitle =
      activeConversation?.peerName ??
      activeConversation?.peerEmail ??
      (selectedConversationId ? 'Direct chat' : 'Company team')
    const activeConversationIsDirect = selectedConversationId !== null
    const directConversations = conversations.filter(
      (conversation) => conversation.kind === 'direct',
    )
    const directMessagesLoading =
      selectedConversationId !== null && loadedDirectConversationId !== selectedConversationId

    return (
      <main className={`messenger${mobileListOpen ? ' mobile-list-open' : ''}`}>
        <aside className="sidebar">
          <header className="sidebar-header">
            <a className="brand" href="#home">
              <span className="brand-mark"><Icon name="chat" size={22} /></span>
              howdy
            </a>
            <button
              className="icon-button profile-button"
              type="button"
              aria-label="Edit your profile"
              onClick={openProfileEditor}
            >
              <span className="profile-initials">
                {initials(profile?.displayName ?? user.email.split('@')[0])}
              </span>
              <span>Profile</span>
            </button>
            <button className="icon-button signout-button" type="button" onClick={signOut}>
              <Icon name="logout" size={17} />
              <span>Sign out</span>
            </button>
          </header>
          <div className="sidebar-title-row">
            <div>
              <span className="eyebrow">{profile?.displayName ?? user.email}</span>
              <h1>Messages</h1>
            </div>
          </div>
          <div className="conversation-list">
            {!profile && (
              <button className="profile-setup-hint" type="button" onClick={openProfileEditor}>
                Set up your profile <span>→</span>
              </button>
            )}
            <div className="list-heading">TEAM</div>
            <button
              className={`conversation-row${selectedConversationId === null ? ' selected' : ''}`}
              type="button"
              onClick={() => {
                setSelectedConversationId(null)
                setMobileListOpen(false)
              }}
            >
              <span className="avatar avatar-mint">HQ</span>
              <span className="conversation-copy">
                <span className="conversation-name">Company team</span>
                <span className="conversation-preview">
                  {teamActivePeopleCount === null ? '— active' : `${teamActivePeopleCount} active`}
                </span>
              </span>
            </button>
            <div className="direct-conversations">
              <div className="list-heading">
                DIRECT CHATS
                <span className="direct-chat-counts">
                  {Object.values(unreadCounts).reduce((total, count) => total + count, 0) > 0 && (
                    <b className="unread-badge unread-badge-total">
                      {Math.min(99, Object.values(unreadCounts).reduce((total, count) => total + count, 0))}
                    </b>
                  )}
                  {directConversations.length}
                </span>
              </div>
              {directConversations.length === 0 ? (
                <p className="directory-empty">Choose someone below to start a private chat.</p>
              ) : directConversations.map((conversation) => {
                  const name = conversation.peerName ?? conversation.peerEmail ?? 'Direct chat'
                  return (
                    <button
                      className={`person-row${selectedConversationId === conversation.id ? ' selected' : ''}`}
                      key={conversation.id}
                      type="button"
                      onClick={() => {
                        setDirectMessages([])
                        setLoadedDirectConversationId(null)
                        setDirectError('')
                        setSelectedConversationId(conversation.id)
                        setMobileListOpen(false)
                      }}
                    >
                      <span className="avatar avatar-violet">{initials(name)}</span>
                      <span className="conversation-copy">
                        <span className="conversation-name">{name}</span>
                        <span className={`conversation-preview${conversation.peerIsOnline ? ' presence-online' : ''}`}>
                          {conversation.peerIsOnline ? 'Online' : formatLastSeen(conversation.peerLastSeenAt)}
                        </span>
                      </span>
                      {(unreadCounts[conversation.id] ?? 0) > 0 && (
                        <span className="unread-badge" aria-label={`${unreadCounts[conversation.id]} unread messages`}>
                          {Math.min(99, unreadCounts[conversation.id])}
                        </span>
                      )}
                    </button>
                  )
                })}
            </div>
            <div className="people-directory">
              <div className="list-heading">PEOPLE <span>{directory.length}</span></div>
              <input
                className="people-search"
                aria-label="Search people"
                placeholder="Find a coworker"
                value={peopleSearch}
                onChange={(event) => {
                  setDirectoryError('')
                  setPeopleSearch(event.target.value)
                }}
                maxLength={80}
              />
              {directoryError && <p className="directory-error" role="alert">{directoryError}</p>}
              {directoryLoading && <p className="directory-empty">Loading people…</p>}
              {!directoryLoading && !directoryError && directory.length === 0 && (
                <p className="directory-empty">
                  {peopleSearch ? 'No people match that search.' : 'No other profiles yet.'}
                </p>
              )}
              {directory.map((person) => (
                <button
                  className="person-row"
                  key={person.userId}
                  type="button"
                  onClick={() => {
                    setProfileError('')
                    setSelectedProfile(person)
                  }}
                >
                  <span className="avatar avatar-mint">{initials(person.displayName)}</span>
                  <span className="conversation-copy">
                    <span className="conversation-name">{person.displayName}</span>
                    <span className="conversation-preview">
                      {!person.isRegistered
                        ? 'Not on Howdy yet'
                        : !person.hasDevice
                          ? 'Account setup needed'
                        : person.about || person.email}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <footer className="sidebar-footer">
            <div className="encryption-icon">✳</div>
            <span>
              <strong>Stay connected.</strong><br />
              Keep up with your team and conversations.
            </span>
          </footer>
        </aside>
        <section className="chat-panel">
          <header className="chat-header">
            <button
              className="mobile-back"
              type="button"
              aria-label="Open people and chats"
              onClick={() => setMobileListOpen(true)}
            >
              ‹
            </button>
            <div className="chat-person">
              <span className={`avatar${activeConversationIsDirect ? ' avatar-violet' : ' avatar-mint'}`}>
                {activeConversationIsDirect ? initials(activeConversationTitle) : 'HQ'}
              </span>
              <div>
                <h2>{activeConversationTitle}</h2>
                <p className={
                  activeConversationIsDirect
                    ? activeConversation?.peerIsOnline ? 'presence-online' : 'presence-offline'
                    : 'team-presence'
                }>
                  {activeConversationIsDirect
                    ? activeConversation?.peerIsOnline
                      ? 'Online'
                      : formatLastSeen(activeConversation?.peerLastSeenAt ?? null)
                    : teamActivePeopleCount === null ? '— active' : `${teamActivePeopleCount} active`}
                </p>
              </div>
            </div>
          </header>
          <div className="message-scroll">
            {selectedConversationId
              ? directError && <p className="form-error" role="alert">{directError}</p>
              : chatError && <p className="form-error" role="alert">{chatError}</p>}
            <div className="messages" aria-live="polite">
              {selectedConversationId ? (
                directMessages.length === 0 ? (
                  <p className="empty-search">
                    {directMessagesLoading ? 'Loading messages…' : 'No messages yet. Start a conversation.'}
                  </p>
                ) : directMessages.map((message, index) => {
                  const ownMessage = message.senderId === user.id
                  const showDate =
                    index === 0 ||
                    localDateKey(directMessages[index - 1].createdAt) !== localDateKey(message.createdAt)
                  return (
                    <Fragment key={message.id}>
                      {showDate && <div className="date-divider">{formatMessageDate(message.createdAt)}</div>}
                      <div className={`message-row${ownMessage ? ' message-own' : ''}`}>
                        <div className="message-content">
                          <span className="message-author">
                            {ownMessage ? 'You' : activeConversationTitle}
                          </span>
                          <div className="message-bubble">{message.text}</div>
                          <span className="message-time">{formatTime(message.createdAt)}</span>
                        </div>
                      </div>
                    </Fragment>
                  )
                })
              ) : messages.length === 0 ? (
                <p className="empty-search">No messages yet. Say hello to your team.</p>
              ) : messages.map((message, index) => {
                const ownMessage = message.userId === user.id
                const showDate =
                  index === 0 ||
                  localDateKey(messages[index - 1].createdAt) !== localDateKey(message.createdAt)
                return (
                  <Fragment key={message.id}>
                    {showDate && <div className="date-divider">{formatMessageDate(message.createdAt)}</div>}
                    <div className={`message-row${ownMessage ? ' message-own' : ''}`}>
                      <div className="message-content">
                        <span className="message-author">{message.email}</span>
                        <div className="message-bubble">{message.text}</div>
                        <span className="message-time">{formatTime(message.createdAt)}</span>
                      </div>
                    </div>
                  </Fragment>
                )
              })}
              <div ref={messagesEndRef} />
            </div>
          </div>
          <form className="composer" onSubmit={sendMessage}>
            <div className="composer-input">
              <input
                aria-label={selectedConversationId ? 'Send a direct message' : 'Message the team'}
                autoComplete="off"
                maxLength={2000}
                placeholder={
                  selectedConversationId
                    ? 'Write a message…'
                    : socketState === 'connected'
                      ? 'Write a message…'
                      : 'Connecting to team chat…'
                }
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                disabled={
                  selectedConversationId
                    ? !deviceKeys
                    : socketState !== 'connected'
                }
              />
            </div>
            <button
              className="send-button"
              type="submit"
              aria-label="Send message"
              disabled={
                !draft.trim() ||
                (selectedConversationId ? !deviceKeys : socketState !== 'connected')
              }
            >
              <Icon name="arrow" size={18} />
            </button>
          </form>
          <p className="composer-hint">
            {selectedConversationId
              ? 'Direct conversation'
              : 'Company team chat'}
          </p>
        </section>
        {profileDialogOpen && (
          <div className="modal-backdrop" role="presentation">
            <section className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title">
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Close profile editor"
                onClick={() => setProfileDialogOpen(false)}
              >
                ×
              </button>
              <span className="avatar avatar-mint profile-modal-avatar">
                {initials(profile?.displayName ?? user.email)}
              </span>
              <h2 id="profile-title">{profile ? 'Edit your profile' : 'Set up your profile'}</h2>
              <p>Your profile is visible to signed-in Howdy employees.</p>
              {profileError && <p className="form-error" role="alert">{profileError}</p>}
              <form className="profile-form" onSubmit={saveProfile}>
                <label htmlFor="profile-name">Display name</label>
                <input
                  id="profile-name"
                  value={profileDraftName}
                  onChange={(event) => setProfileDraftName(event.target.value)}
                  minLength={1}
                  maxLength={50}
                  required
                  disabled={profileBusy}
                />
                <label htmlFor="profile-about">About</label>
                <textarea
                  id="profile-about"
                  value={profileDraftAbout}
                  onChange={(event) => setProfileDraftAbout(event.target.value)}
                  maxLength={160}
                  rows={3}
                  placeholder="A short introduction"
                  disabled={profileBusy}
                />
                <span className="profile-character-count">{profileDraftAbout.length}/160</span>
                <button className="primary-button" type="submit" disabled={profileBusy}>
                  {profileBusy ? 'Saving…' : 'Save profile'}
                  <Icon name="arrow" size={18} />
                </button>
              </form>
            </section>
          </div>
        )}
        {selectedProfile && (
          <div className="modal-backdrop" role="presentation" onClick={() => setSelectedProfile(null)}>
            <section
              className="profile-modal profile-view"
              role="dialog"
              aria-modal="true"
              aria-labelledby="person-profile-title"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Close profile"
                onClick={() => setSelectedProfile(null)}
              >
                ×
              </button>
              <span className="avatar avatar-mint profile-modal-avatar">
                {initials(selectedProfile.displayName)}
              </span>
              <h2 id="person-profile-title">{selectedProfile.displayName}</h2>
              <p className="profile-email">{selectedProfile.email}</p>
              {selectedProfile.isRegistered ? (
                <p className="profile-about">
                  {selectedProfile.about || 'This person has not added an introduction yet.'}
                </p>
              ) : (
                <p className="profile-about">This employee has not signed in to Howdy yet.</p>
              )}
              {selectedProfile.isRegistered && !selectedProfile.hasProfile && (
                <span className="profile-pending">Profile not set up yet</span>
              )}
              {selectedProfile.isRegistered && !selectedProfile.hasDevice && (
                <span className="profile-pending">Sign in and finish account setup first</span>
              )}
              {profileError && <p className="form-error" role="alert">{profileError}</p>}
              <button
                className="primary-button profile-message-button"
                type="button"
                disabled={!selectedProfile.hasDevice}
                onClick={() => void startDirectConversation(selectedProfile)}
              >
                {!selectedProfile.isRegistered
                  ? 'Not on Howdy yet'
                  : selectedProfile.hasDevice
                    ? 'Start direct chat'
                    : 'Account setup needed'}
                {selectedProfile.hasDevice && <Icon name="arrow" size={18} />}
              </button>
            </section>
          </div>
        )}
      </main>
    )
  }

  return (
    <main className="login-page">
      <div className="login-visual">
        <div className="login-brand">
          <span className="brand-mark"><Icon name="chat" size={23} /></span>
          howdy
        </div>
        <div className="visual-copy">
          <span className="eyebrow">A little closer, every day</span>
          <h1>Good conversations<br />start with <em>hello.</em></h1>
          <p>Messages, calls, and all the little moments in between — together in one place.</p>
          <div className="visual-people"><span>Made for your people</span></div>
        </div>
        <div className="visual-note">Your people are just a hello away.</div>
      </div>
      <section className="login-panel">
        <div className="mobile-brand">
          <span className="brand-mark"><Icon name="chat" size={22} /></span>
          howdy
        </div>
        <div className="login-card">
          <div className="step-count">EMAIL SIGN-IN <span>ONE-TIME CODE</span></div>
          <div className="progress-track"><div className="progress-fill progress-complete" /></div>
          <h2>Let’s get you<br />connected.</h2>
          <p className="login-description">Sign in with your @makelifeeasy.co.in employee email.</p>
          {loginError && <p className="form-error" role="alert">{loginError}</p>}
          {loginNotice && <p className="form-notice" role="status">{loginNotice}</p>}
          {codeSent ? (
            <>
              <form onSubmit={verifyLoginCode}>
                <label htmlFor="login-code">Six-digit code</label>
                <input
                  id="login-code"
                  className="code-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={loginCode}
                  onChange={(event) => setLoginCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  disabled={authBusy}
                />
                <button className="primary-button" type="submit" disabled={authBusy || loginCode.length !== 6}>
                  {authBusy ? 'Verifying…' : 'Verify and sign in'}
                  <Icon name="arrow" size={18} />
                </button>
              </form>
              <button
                className="back-link"
                type="button"
                onClick={() => {
                  setCodeSent(false)
                  setLoginCode('')
                  setLoginError('')
                  setLoginNotice('')
                }}
              >
                Use a different email
              </button>
              <button
                className="back-link"
                type="button"
                onClick={() => void sendLoginCode(loginEmail.trim())}
                disabled={authBusy}
              >
                Send another code
              </button>
            </>
          ) : (
            <form onSubmit={requestLoginCode}>
              <label htmlFor="login-email">Company email</label>
              <div className="phone-input">
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  placeholder="you@makelifeeasy.co.in"
                  required
                  value={loginEmail}
                  onChange={(event) => setLoginEmail(event.target.value)}
                  disabled={authBusy}
                />
              </div>
              <button className="primary-button" type="submit" disabled={authBusy}>
                {authBusy ? 'Sending code…' : 'Send login code'}
                <Icon name="arrow" size={18} />
              </button>
            </form>
          )}
          <p className="privacy-note">Codes from info@makelifeeasy.co.in appear in your MakeLifeEasy Mail inbox. Only active employee mailboxes can sign in.</p>
        </div>
        <div className="login-footer">
          <span>© 2026 Howdy</span>
          <span>Email one-time code</span>
        </div>
      </section>
    </main>
  )
}

export default App
