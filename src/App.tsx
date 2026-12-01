import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  getCountries,
  getCountryCallingCode,
  isPossiblePhoneNumber,
  isSupportedCountry,
  parsePhoneNumber,
  type Country,
} from 'react-phone-number-input'
import './App.css'

type LoginStep = 'phone' | 'code'
type User = { id: string }

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' })
const countryOptions = getCountries()
  .map((country) => ({
    country,
    name: countryNames.of(country) ?? country,
    callingCode: getCountryCallingCode(country),
  }))
  .sort((first, second) => {
    if (first.country === 'IN') return -1
    if (second.country === 'IN') return 1
    return first.name.localeCompare(second.name)
  })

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

function getFlagEmoji(country: Country): string {
  return String.fromCodePoint(...country.split('').map((letter) => 127397 + letter.charCodeAt(0)))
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
    typeof body.user.id !== 'string'
  ) {
    return null
  }
  return { id: body.user.id }
}

function App() {
  const [authReady, setAuthReady] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [step, setStep] = useState<LoginStep>('phone')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState<Country>('IN')
  const [code, setCode] = useState('')
  const [loginError, setLoginError] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [search, setSearch] = useState('')

  const internationalPhone = phone
    ? `+${getCountryCallingCode(country)}${phone.replace(/\D/g, '')}`
    : ''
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

  function handlePhoneChange(value: string) {
    if (value.trimStart().startsWith('+')) {
      const parsedPhone = parsePhoneNumber(value)
      if (parsedPhone) {
        if (parsedPhone.country && isSupportedCountry(parsedPhone.country)) setCountry(parsedPhone.country)
        setPhone(parsedPhone.nationalNumber)
        return
      }
    }

    setPhone(value.replace(/\D/g, ''))
  }

  async function continueToCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginError('')
    if (!isPossiblePhoneNumber(internationalPhone)) {
      setLoginError('Enter a valid phone number to continue.')
      return
    }

    setIsBusy(true)
    try {
      const response = await fetch('/api/auth/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: internationalPhone }),
      })
      if (!response.ok) {
        setLoginError(await getApiError(response, 'Unable to send a verification code.'))
        return
      }
      setStep('code')
    } catch {
      setLoginError('The account service could not be reached.')
    } finally {
      setIsBusy(false)
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginError('')
    if (!/^\d{6}$/.test(code)) {
      setLoginError('Enter the 6-digit code you received.')
      return
    }

    setIsBusy(true)
    try {
      const response = await fetch('/api/auth/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: internationalPhone, code }),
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
      setIsBusy(false)
    }
  }

  async function signOut() {
    setLoginError('')
    setIsBusy(true)
    try {
      const response = await fetch('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
      })
      if (!response.ok) {
        setLoginError(await getApiError(response, 'Unable to sign out right now.'))
        return
      }
      setUser(null)
      setStep('phone')
      setPhone('')
      setCountry('IN')
      setCode('')
    } catch {
      setLoginError('The account service could not be reached.')
    } finally {
      setIsBusy(false)
    }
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
            <button className="icon-button signout-button" type="button" onClick={() => void signOut()} disabled={isBusy}>
              <Icon name="logout" size={17} />
              <span>Sign out</span>
            </button>
          </header>
          <div className="sidebar-title-row">
            <div><span className="eyebrow">YOUR SPACE</span><h1>Messages</h1></div>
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
            <p>Your account is verified. Conversations will appear here when the messaging service is ready.</p>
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
          <div className="step-count">PHONE SIGN-IN <span>0{step === 'phone' ? '1' : '2'} / 02</span></div>
          <div className="progress-track"><div className={step === 'code' ? 'progress-fill progress-complete' : 'progress-fill'} /></div>
          {step === 'phone' ? (
            <>
              <h2>Let’s get you<br />connected.</h2>
              <p className="login-description">Enter your phone number. We’ll send a verification code by SMS.</p>
              <form onSubmit={(event) => void continueToCode(event)}>
                <label htmlFor="phone">Phone number</label>
                <div className="phone-input">
                  <label className="country-select">
                    <span className="country-flag" aria-hidden="true">{getFlagEmoji(country)}</span>
                    <span className="country-dial-code">+{getCountryCallingCode(country)}</span>
                    <span className="country-chevron" aria-hidden="true" />
                    <select
                      aria-label="Country calling code"
                      value={country}
                      onChange={(event) => {
                        if (isSupportedCountry(event.target.value)) setCountry(event.target.value)
                      }}
                    >
                      {countryOptions.map((option) => (
                        <option key={option.country} value={option.country}>
                          {option.name} (+{option.callingCode})
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="input-divider" />
                  <input
                    id="phone"
                    autoComplete="tel"
                    inputMode="tel"
                    placeholder="98765 43210"
                    value={phone}
                    onChange={(event) => handlePhoneChange(event.target.value)}
                    disabled={isBusy}
                  />
                </div>
                {loginError && <p className="form-error" role="alert">{loginError}</p>}
                <button className="primary-button" type="submit" disabled={isBusy}>
                  {isBusy ? 'Sending code…' : 'Send verification code'}
                  {!isBusy && <Icon name="arrow" size={18} />}
                </button>
              </form>
              <p className="privacy-note">SMS verification is provided by our authentication service. Message rates may apply.</p>
            </>
          ) : (
            <>
              <button
                className="back-link"
                type="button"
                onClick={() => { setStep('phone'); setLoginError('') }}
                disabled={isBusy}
              >
                ← Edit phone number
              </button>
              <h2>Verify your<br />number.</h2>
              <p className="login-description">Enter the 6-digit code sent to <strong>{internationalPhone}</strong>.</p>
              <form onSubmit={(event) => void verifyCode(event)}>
                <label htmlFor="code">Verification code</label>
                <input
                  className="code-input"
                  id="code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                  disabled={isBusy}
                />
                {loginError && <p className="form-error" role="alert">{loginError}</p>}
                <button className="primary-button" type="submit" disabled={isBusy}>
                  {isBusy ? 'Verifying…' : 'Verify & continue'}
                  {!isBusy && <Icon name="arrow" size={18} />}
                </button>
              </form>
              <p className="privacy-note">If the code doesn’t arrive, wait before requesting another one.</p>
            </>
          )}
        </div>
        <div className="login-footer">
          <span>© 2026 Howdy</span>
          <span>Secure phone sign-in</span>
        </div>
      </section>
    </main>
  )
}

export default App
