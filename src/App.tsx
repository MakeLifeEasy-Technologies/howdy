import { useEffect, useRef, useState, type FormEvent } from 'react'
import './App.css'

type User = { id: string; email: string }
type ChatMessage = {
  id: string
  userId: string
  email: string
  text: string
  createdAt: number
}
type SocketState = 'connecting' | 'connected' | 'disconnected'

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

function App() {
  const [authReady, setAuthReady] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [loginError, setLoginError] = useState('')
  const [loginNotice, setLoginNotice] = useState('')
  const [loginEmail, setLoginEmail] = useState('')
  const [loginCode, setLoginCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [socketState, setSocketState] = useState<SocketState>('connecting')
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
        payload.type === 'error' &&
        'message' in payload &&
        typeof payload.message === 'string'
      ) {
        setChatError(payload.message)
      }
    }
    socket.onclose = () => {
      if (active) setSocketState('disconnected')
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
  }, [messages])

  function signOut() {
    window.location.assign('/api/logout')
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

  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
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

  if (user) {
    return (
      <main className="messenger">
        <aside className="sidebar">
          <header className="sidebar-header">
            <a className="brand" href="#home">
              <span className="brand-mark"><Icon name="chat" size={22} /></span>
              howdy
            </a>
            <button className="icon-button signout-button" type="button" onClick={signOut}>
              <Icon name="logout" size={17} />
              <span>Sign out</span>
            </button>
          </header>
          <div className="sidebar-title-row">
            <div><span className="eyebrow">{user.email}</span><h1>Messages</h1></div>
          </div>
          <div className="conversation-list">
            <div className="list-heading">CHAT ROOM <span>1</span></div>
            <button className="conversation-row selected" type="button">
              <span className="avatar avatar-mint">HQ</span>
              <span className="conversation-copy">
                <span className="conversation-name">Company team</span>
                <span className="conversation-preview">Shared with active employees</span>
              </span>
            </button>
          </div>
          <footer className="sidebar-footer">
            <div className="encryption-icon">✳</div>
            <span><strong>Basic team chat.</strong><br />Messages are stored by Howdy, not end-to-end encrypted.</span>
          </footer>
        </aside>
        <section className="chat-panel">
          <header className="chat-header">
            <div className="chat-person">
              <span className="avatar avatar-mint">HQ</span>
              <div>
                <h2>Company team</h2>
                <p>{socketState === 'connected' ? 'Connected' : socketState === 'connecting' ? 'Connecting…' : 'Disconnected'}</p>
              </div>
            </div>
          </header>
          <div className="message-scroll">
            <div className="date-divider">COMPANY TEAM</div>
            {chatError && <p className="form-error" role="alert">{chatError}</p>}
            <div className="messages" aria-live="polite">
              {messages.length === 0 ? (
                <p className="empty-search">No messages yet. Say hello to your team.</p>
              ) : messages.map((message) => {
                const ownMessage = message.userId === user.id
                return (
                  <div className={`message-row${ownMessage ? ' message-own' : ''}`} key={message.id}>
                    <div className="message-content">
                      <span className="message-author">{message.email}</span>
                      <div className="message-bubble">{message.text}</div>
                      <span className="message-time">{formatTime(message.createdAt)}</span>
                    </div>
                  </div>
                )
              })}
              <div ref={messagesEndRef} />
            </div>
          </div>
          <form className="composer" onSubmit={sendMessage}>
            <div className="composer-input">
              <input
                aria-label="Message the team"
                autoComplete="off"
                maxLength={2000}
                placeholder={socketState === 'connected' ? 'Write a message…' : 'Connecting to team chat…'}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                disabled={socketState !== 'connected'}
              />
            </div>
            <button
              className="send-button"
              type="submit"
              aria-label="Send message"
              disabled={!draft.trim() || socketState !== 'connected'}
            >
              <Icon name="arrow" size={18} />
            </button>
          </form>
          <p className="composer-hint">Shared team room <span>·</span> Not end-to-end encrypted</p>
        </section>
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
