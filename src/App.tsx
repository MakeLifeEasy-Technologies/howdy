import { useEffect, useMemo, useState } from 'react'
import './App.css'

type User = { id: string; email: string }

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

function App() {
  const [authReady, setAuthReady] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [loginError, setLoginError] = useState('')
  const [search, setSearch] = useState('')
  const normalizedSearch = useMemo(() => search.trim().toLowerCase(), [search])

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

  function signOut() {
    window.location.assign('/api/logout')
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
          <label className="search-box">
            <input
              aria-label="Search conversations"
              placeholder="Search conversations"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="conversation-list">
            <div className="list-heading">CONVERSATIONS <span>0</span></div>
            <p className="empty-search">
              {normalizedSearch ? 'No matching conversations.' : 'No conversations yet.'}
            </p>
          </div>
          <footer className="sidebar-footer">
            <div className="encryption-icon">✳</div>
            <span><strong>Messaging setup incomplete.</strong><br />No sample messages are shown.</span>
          </footer>
        </aside>
        <section className="chat-panel">
          <div className="empty-chat-state">
            <span className="brand-mark"><Icon name="chat" size={24} /></span>
            <h2>Secure messaging is not connected yet</h2>
            <p>Your company account is signed in. Conversations will appear here when the messaging client is ready.</p>
          </div>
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
          <div className="visual-people"><span>Private conversations, built around you</span></div>
        </div>
        <div className="visual-note">Your people are just a hello away.</div>
      </div>
      <section className="login-panel">
        <div className="mobile-brand">
          <span className="brand-mark"><Icon name="chat" size={22} /></span>
          howdy
        </div>
        <div className="login-card">
          <div className="step-count">COMPANY SIGN-IN</div>
          <div className="progress-track"><div className="progress-fill progress-complete" /></div>
          <h2>Welcome to<br />Howdy.</h2>
          <p className="login-description">Sign in with your @makelifeeasy.co.in company account.</p>
          {loginError && <p className="form-error" role="alert">{loginError}</p>}
          <button
            className="primary-button"
            type="button"
            onClick={() => window.location.assign('/cdn-cgi/access/login')}
          >
            Continue with company SSO
            <Icon name="arrow" size={18} />
          </button>
          <p className="privacy-note">Company access and multi-factor verification are managed by your organization.</p>
        </div>
        <div className="login-footer">
          <span>© 2026 Howdy</span>
          <span>Company email sign-in</span>
        </div>
      </section>
    </main>
  )
}

export default App
