import { DurableObject } from 'cloudflare:workers'

export class ConversationRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'GET') {
      return new Response('Method not allowed.', { status: 405 })
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required.', { status: 426 })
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

  webSocketMessage(socket: WebSocket): void {
    socket.close(1008, 'Send messages through the authenticated API.')
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      socket.close(code, reason)
    } else {
      socket.close()
    }
  }

  webSocketError(socket: WebSocket): void {
    socket.close(1011, 'WebSocket error.')
  }
}
