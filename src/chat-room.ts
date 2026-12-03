import { DurableObject } from 'cloudflare:workers'

interface TeamChatIdentity {
  userId: string
  email: string
  lastSentAt?: number
}

interface TeamChatMessage {
  id: string
  userId: string
  email: string
  text: string
  createdAt: number
}

const TEAM_CHAT_PATH = '/api/chat/socket'
const MAX_CHAT_MESSAGE_LENGTH = 2000

function isTeamChatIdentity(value: unknown): value is TeamChatIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'userId' in value &&
    typeof value.userId === 'string' &&
    'email' in value &&
    typeof value.email === 'string' &&
    (!('lastSentAt' in value) || typeof value.lastSentAt === 'number')
  )
}

export class ConversationRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'GET') {
      return new Response('Method not allowed.', { status: 405 })
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required.', { status: 426 })
    }

    if (new URL(request.url).pathname === TEAM_CHAT_PATH) {
      const userId = request.headers.get('x-howdy-user-id')
      const email = request.headers.get('x-howdy-user-email')
      if (!userId || !email) return new Response('Sign-in required.', { status: 401 })

      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      this.ctx.acceptWebSocket(server)
      server.serializeAttachment({ userId, email })
      this.broadcastTeamPresence()
      return new Response(null, { status: 101, webSocket: client })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.ctx.acceptWebSocket(server)

    return new Response(null, { status: 101, webSocket: client })
  }

  async publishMessageAvailable(conversationId: string, messageId: string): Promise<void> {
    const payload = JSON.stringify({ type: 'message-available', conversationId, messageId })
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue
      try {
        socket.send(payload)
      } catch (error) {
        console.error('Realtime message notification failed for a conversation socket.', error)
        socket.close(1011, 'Unable to send notification.')
      }
    }
  }

  private broadcastTeamPresence(): void {
    const sockets = this.ctx.getWebSockets().filter((socket) => {
      if (socket.readyState !== WebSocket.OPEN) return false
      try {
        return isTeamChatIdentity(socket.deserializeAttachment())
      } catch {
        return false
      }
    })
    const activePeopleCount = new Set(
      sockets.flatMap((socket) => {
        const attachment: unknown = socket.deserializeAttachment()
        return isTeamChatIdentity(attachment) ? [attachment.userId] : []
      }),
    ).size
    const payload = JSON.stringify({ type: 'presence', activePeopleCount })
    for (const socket of sockets) {
      try {
        socket.send(payload)
      } catch {
        socket.close(1011, 'Unable to update team presence.')
      }
    }
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment: unknown = socket.deserializeAttachment()
    if (!isTeamChatIdentity(attachment)) {
      socket.close(1008, 'Send messages through the authenticated API.')
      return
    }
    if (typeof message !== 'string') {
      socket.close(1003, 'Text messages are required.')
      return
    }
    if (new TextEncoder().encode(message).byteLength > 4096) {
      socket.close(1009, 'Message is too large.')
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(message)
    } catch {
      socket.send(JSON.stringify({ type: 'error', message: 'Invalid message format.' }))
      return
    }

    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('type' in payload) ||
      payload.type !== 'message' ||
      !('text' in payload) ||
      typeof payload.text !== 'string'
    ) {
      socket.send(JSON.stringify({ type: 'error', message: 'Invalid message format.' }))
      return
    }

    const text = payload.text.trim()
    if (!text || Array.from(text).length > MAX_CHAT_MESSAGE_LENGTH) {
      socket.send(JSON.stringify({ type: 'error', message: 'Messages must be 1-2000 characters.' }))
      return
    }

    const now = Math.floor(Date.now() / 1000)
    if (attachment.lastSentAt !== undefined && now - attachment.lastSentAt < 1) {
      socket.send(JSON.stringify({ type: 'error', message: 'Please wait before sending another message.' }))
      return
    }

    const activeMailbox = await this.env.MAIL_DB.prepare(
      `SELECT 1 FROM company_mailboxes
       JOIN users ON users.id = company_mailboxes.user_id
       WHERE lower(company_mailboxes.address) = ?
         AND users.is_active = 1
         AND users.email_verified_at IS NOT NULL
       LIMIT 1`,
    )
      .bind(attachment.email)
      .first()
    if (!activeMailbox) {
      socket.close(1008, 'An active company mailbox is required.')
      return
    }

    const chatMessage: TeamChatMessage = {
      id: crypto.randomUUID(),
      userId: attachment.userId,
      email: attachment.email,
      text,
      createdAt: now,
    }
    try {
      await this.env.DB.prepare(
        'INSERT INTO team_chat_messages (id, user_id, body, created_at) VALUES (?, ?, ?, ?)',
      )
        .bind(chatMessage.id, chatMessage.userId, chatMessage.text, chatMessage.createdAt)
        .run()
    } catch (error) {
      console.error('Team chat message could not be persisted.', {
        reason: error instanceof Error ? error.name : 'unknown',
      })
      socket.send(JSON.stringify({ type: 'error', message: 'Unable to save message.' }))
      return
    }

    socket.serializeAttachment({ ...attachment, lastSentAt: now })
    const serialized = JSON.stringify({ type: 'message', message: chatMessage })
    for (const recipient of this.ctx.getWebSockets()) {
      if (recipient.readyState !== WebSocket.OPEN) continue
      try {
        recipient.send(serialized)
      } catch (error) {
        console.error('Team chat broadcast failed.', {
          reason: error instanceof Error ? error.name : 'unknown',
        })
        recipient.close(1011, 'Unable to send message.')
      }
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    const isTeamSocket = isTeamChatIdentity(socket.deserializeAttachment())
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      socket.close(code, reason)
    } else {
      socket.close()
    }
    if (isTeamSocket) this.broadcastTeamPresence()
  }

  webSocketError(socket: WebSocket): void {
    const isTeamSocket = isTeamChatIdentity(socket.deserializeAttachment())
    socket.close(1011, 'WebSocket error.')
    if (isTeamSocket) this.broadcastTeamPresence()
  }
}
