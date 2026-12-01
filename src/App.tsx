import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  getCountries,
  getCountryCallingCode,
  isPossiblePhoneNumber,
  isSupportedCountry,
  parsePhoneNumber,
  type Country,
} from 'react-phone-number-input'
import './App.css'
import 'react-phone-number-input/style.css'

type Message = {
  id: number
  text: string
  time: string
  own: boolean
}

type Conversation = {
  id: number
  name: string
  initials: string
  color: string
  online: boolean
  preview: string
  time: string
  unread: number
  messages: Message[]
}

type CallKind = 'video' | 'group'
type Tab = 'chats' | 'calls' | 'contacts'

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

const initialConversations: Conversation[] = [
  {
    id: 1,
    name: 'Sofia Chen',
    initials: 'SC',
    color: 'coral',
    online: true,
    preview: 'That sounds like a plan ✨',
    time: '10:42',
    unread: 2,
    messages: [
      { id: 1, text: 'Hey! Are we still on for coffee this afternoon?', time: '10:35', own: false },
      { id: 2, text: 'Absolutely. Found a little place near the park that looks lovely.', time: '10:38', own: true },
      { id: 3, text: 'Send me the name and I’ll meet you there ☕', time: '10:40', own: false },
      { id: 4, text: 'Juniper & Co. — 3:30?', time: '10:41', own: true },
      { id: 5, text: 'That sounds like a plan ✨', time: '10:42', own: false },
    ],
  },
  {
    id: 2,
    name: 'Weekend crew',
    initials: 'WC',
    color: 'violet',
    online: false,
    preview: 'Maya: shared 3 photos',
    time: '09:18',
    unread: 0,
    messages: [
      { id: 1, text: 'Maya: shared 3 photos from the hike', time: '09:18', own: false },
      { id: 2, text: 'These views are unreal. Next time I’m coming!', time: '09:20', own: true },
    ],
  },
  {
    id: 3,
    name: 'Marcus Lee',
    initials: 'ML',
    color: 'blue',
    online: true,
    preview: 'Voice message · 0:18',
    time: 'Yesterday',
    unread: 0,
    messages: [
      { id: 1, text: 'I left you a quick voice note about the project.', time: 'Yesterday', own: false },
    ],
  },
  {
    id: 4,
    name: 'Amara Okafor',
    initials: 'AO',
    color: 'gold',
    online: false,
    preview: 'Thank you so much!',
    time: 'Yesterday',
    unread: 0,
    messages: [
      { id: 1, text: 'The recipe worked perfectly. Thank you so much!', time: 'Yesterday', own: false },
      { id: 2, text: 'So glad you liked it! 😊', time: 'Yesterday', own: true },
    ],
  },
  {
    id: 5,
    name: 'Daniel Rivera',
    initials: 'DR',
    color: 'mint',
    online: false,
    preview: 'See you on Saturday',
    time: 'Mon',
    unread: 0,
    messages: [
      { id: 1, text: 'See you on Saturday. Bring your camera!', time: 'Mon', own: false },
    ],
  },
]

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    chat: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.8-3.2A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
    phone: <path d="M5 4h3l2 5-2 1.5a14 14 0 0 0 5.5 5.5L15 14l5 2v3c0 1.1-.9 2-2 2C10 21 3 14 3 6c0-1.1.9-2 2-2Z" />,
    users: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1M16 5.5a3 3 0 0 1 0 5.8M18 14a5 5 0 0 1 3 4.6V20" /></>,
    video: <><rect x="3" y="6" width="13" height="12" rx="3" /><path d="m16 10 5-3v10l-5-3" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    smile: <><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></>,
    paperclip: <path d="m21 11.5-8.5 8.5a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />,
    close: <><path d="m18 6-12 12M6 6l12 12" /></>,
    mic: <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" /></>,
    camera: <><rect x="3" y="6" width="13" height="12" rx="3" /><path d="m16 10 5-3v10l-5-3M8 6l1-2h4l1 2" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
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
      {paths[name] ?? paths.chat}
    </svg>
  )
}

function Avatar({ person, small = false }: { person: Pick<Conversation, 'initials' | 'color'>; small?: boolean }) {
  return <div className={`avatar avatar-${person.color}${small ? ' avatar-small' : ''}`}>{person.initials}</div>
}

function getFlagEmoji(country: Country) {
  return String.fromCodePoint(...country.split('').map((letter) => 127397 + letter.charCodeAt(0)))
}

function App() {
  const [verified, setVerified] = useState(false)
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState<Country>('IN')
  const [code, setCode] = useState('')
  const [loginError, setLoginError] = useState('')
  const [activeTab, setActiveTab] = useState<Tab>('chats')
  const [showMobileSidebar, setShowMobileSidebar] = useState(false)
  const [conversations, setConversations] = useState(initialConversations)
  const [selectedId, setSelectedId] = useState(1)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState('')
  const [callKind, setCallKind] = useState<CallKind | null>(null)
  const [callActive, setCallActive] = useState(false)
  const [micOn, setMicOn] = useState(true)
  const [cameraOn, setCameraOn] = useState(true)

  const selectedConversation = conversations.find((conversation) => conversation.id === selectedId) ?? conversations[0]
  const visibleConversations = useMemo(() => {
    const term = search.trim().toLowerCase()
    return conversations.filter((conversation) => conversation.name.toLowerCase().includes(term))
  }, [conversations, search])

  const internationalPhone = phone
    ? `+${getCountryCallingCode(country)}${phone.replace(/\D/g, '')}`
    : ''

  function continueToCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isPossiblePhoneNumber(internationalPhone)) {
      setLoginError('Enter a valid phone number to continue.')
      return
    }
    setLoginError('')
    setStep('code')
  }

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

  function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (code.replace(/\D/g, '') !== '123456') {
      setLoginError('Enter the demo code 123456 to continue.')
      return
    }
    setLoginError('')
    setVerified(true)
  }

  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return

    const now = new Date()
    const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    setConversations((items) =>
      items.map((conversation) =>
        conversation.id === selectedId
          ? {
              ...conversation,
              preview: text,
              time,
              messages: [...conversation.messages, { id: Date.now(), text, time, own: true }],
            }
          : conversation,
      ),
    )
    setDraft('')
  }

  function startCall(kind: CallKind) {
    setCallKind(kind)
    setCallActive(false)
    setMicOn(true)
    setCameraOn(true)
  }

  function signOut() {
    setVerified(false)
    setStep('phone')
    setCode('')
    setPhone('')
    setCountry('IN')
  }

  if (!verified) {
    return (
      <main className="login-page">
        <div className="login-visual">
          <div className="login-brand"><span className="brand-mark"><Icon name="chat" size={23} /></span>howdy</div>
          <div className="visual-copy">
            <span className="eyebrow">A little closer, every day</span>
            <h1>Good conversations<br />start with <em>hello.</em></h1>
            <p>Messages, calls, and all the little moments in between — together in one place.</p>
            <div className="visual-people">
              {initialConversations.slice(0, 4).map((person) => <Avatar key={person.id} person={person} small />)}
              <span>Made for your people</span>
            </div>
          </div>
          <div className="visual-note">Your people are just a hello away.</div>
        </div>
        <section className="login-panel">
          <div className="mobile-brand"><span className="brand-mark"><Icon name="chat" size={22} /></span>howdy</div>
          <div className="login-card">
            <div className="step-count">GETTING STARTED <span>0{step === 'phone' ? '1' : '2'} / 02</span></div>
            <div className="progress-track"><div className={step === 'code' ? 'progress-fill progress-complete' : 'progress-fill'} /></div>
            {step === 'phone' ? (
              <>
                <h2>Let’s get you<br />connected.</h2>
                <p className="login-description">Enter a phone number to preview the demo. No SMS is sent and no account is created.</p>
                <form onSubmit={continueToCode}>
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
                          const selectedCountry = event.target.value
                          if (isSupportedCountry(selectedCountry)) setCountry(selectedCountry)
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
                    />
                  </div>
                  {loginError && <p className="form-error" role="alert">{loginError}</p>}
                  <button className="primary-button" type="submit">Continue <Icon name="arrow" size={18} /></button>
                </form>
                <p className="privacy-note">By continuing, you agree to our <a href="#terms">Terms</a> and <a href="#privacy">Privacy Policy</a>.</p>
              </>
            ) : (
              <>
                <button className="back-link" type="button" onClick={() => { setStep('phone'); setLoginError('') }}>← Edit phone number</button>
                <h2>Preview your<br />chats.</h2>
                <p className="login-description">No SMS is sent. Enter the demo code <strong>123456</strong> to preview sample conversations for <strong>{internationalPhone}</strong>.</p>
                <form onSubmit={verifyCode}>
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
                  />
                  {loginError && <p className="form-error" role="alert">{loginError}</p>}
                  <button className="primary-button" type="submit">Verify &amp; continue <Icon name="arrow" size={18} /></button>
                </form>
              </>
            )}
          </div>
          <div className="login-footer"><span>© 2025 Howdy</span><button type="button" onClick={() => setStep('phone')}>Need help?</button></div>
        </section>
      </main>
    )
  }

  return (
    <main className={`messenger${showMobileSidebar ? ' mobile-list-open' : ''}`}>
      <aside className="sidebar">
        <header className="sidebar-header">
          <a className="brand" href="#home"><span className="brand-mark"><Icon name="chat" size={22} /></span>howdy</a>
          <button className="icon-button profile-menu" type="button" aria-label="Sign out" onClick={signOut}><Avatar person={{ initials: 'JD', color: 'mint' }} small /></button>
        </header>
        <div className="sidebar-title-row">
          <div><span className="eyebrow">YOUR SPACE</span><h1>{activeTab === 'calls' ? 'Calls' : activeTab === 'contacts' ? 'People' : 'Messages'}</h1></div>
          <button className="new-chat-button" type="button" aria-label="New conversation" onClick={() => setActiveTab('contacts')}><Icon name="plus" size={19} /></button>
        </div>
        <label className="search-box">
          <Icon name="search" size={18} />
          <input aria-label="Search conversations" placeholder="Search conversations" value={search} onChange={(event) => setSearch(event.target.value)} />
          <kbd>⌘ K</kbd>
        </label>
        <nav className="sidebar-tabs" aria-label="Main navigation">
          {(['chats', 'calls', 'contacts'] as const).map((tab) => (
            <button key={tab} type="button" className={activeTab === tab ? 'tab-button active' : 'tab-button'} onClick={() => setActiveTab(tab)}>
              <Icon name={tab === 'chats' ? 'chat' : tab === 'calls' ? 'phone' : 'users'} size={17} />
              {tab[0].toUpperCase() + tab.slice(1)}
              {tab === 'chats' && <span className="tab-count">2</span>}
            </button>
          ))}
        </nav>
        <div className="conversation-list">
          <div className="list-heading">{activeTab === 'calls' ? 'RECENT CALLS' : activeTab === 'contacts' ? 'YOUR PEOPLE' : 'RECENT CHATS'} <span>{visibleConversations.length}</span></div>
          {visibleConversations.map((person, index) => (
            <button
              className={`conversation-row${person.id === selectedId ? ' selected' : ''}`}
              key={person.id}
              type="button"
              onClick={() => { setSelectedId(person.id); setActiveTab('chats'); setShowMobileSidebar(false) }}
            >
              <div className="avatar-wrap"><Avatar person={person} />{person.online && <span className="online-dot" />}</div>
              <span className="conversation-copy">
                <span className="conversation-name">{activeTab === 'calls' && index === 0 ? '↗ ' : ''}{person.name}</span>
                <span className="conversation-preview">{activeTab === 'calls' ? (index % 2 ? 'Video call · Yesterday' : 'Voice call · 10:12') : person.preview}</span>
              </span>
              <span className="conversation-meta"><span>{person.time}</span>{person.unread > 0 && activeTab === 'chats' && <b>{person.unread}</b>}</span>
            </button>
          ))}
          {visibleConversations.length === 0 && <p className="empty-search">No conversations found.</p>}
        </div>
        <footer className="sidebar-footer">
          <div className="encryption-icon">✳</div>
          <span><strong>Demo only — not encrypted yet.</strong><br />Messages are sample data in this browser.</span>
        </footer>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <button className="mobile-back" type="button" aria-label="Back to conversations" onClick={() => setShowMobileSidebar(true)}>‹</button>
          <div className="chat-person">
            <div className="avatar-wrap"><Avatar person={selectedConversation} />{selectedConversation.online && <span className="online-dot" />}</div>
            <div><h2>{selectedConversation.name}</h2><p>{selectedConversation.online ? 'Online now' : 'Last seen recently'}</p></div>
          </div>
          <div className="chat-actions">
            <button className="action-button" type="button" onClick={() => startCall('video')}><Icon name="video" size={18} /><span>Video call</span></button>
            <button className="icon-button group-call-button" type="button" aria-label="Start group video call" title="Start a group video call" onClick={() => startCall('group')}><Icon name="users" size={19} /></button>
            <span className="action-divider" />
            <button className="icon-button" type="button" aria-label="More conversation options"><Icon name="more" size={21} /></button>
          </div>
        </header>
        <div className="message-scroll">
          <div className="date-divider"><span>TODAY</span></div>
          <div className="messages">
            {selectedConversation.messages.map((message) => (
              <div className={`message-row${message.own ? ' message-own' : ''}`} key={message.id}>
                {!message.own && <Avatar person={selectedConversation} small />}
                <div className="message-content">
                  <div className="message-bubble">{message.text}</div>
                  <div className="message-time">{message.time}{message.own && <span className="read-check"><Icon name="check" size={13} /></span>}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <form className="composer" onSubmit={sendMessage}>
          <button className="icon-button composer-attach" type="button" aria-label="Attach a file"><Icon name="paperclip" size={20} /></button>
          <div className="composer-input"><input aria-label="Type a message" placeholder="Write a message..." value={draft} onChange={(event) => setDraft(event.target.value)} /><button type="button" className="emoji-button" aria-label="Add emoji" onClick={() => setDraft((value) => `${value}😊`)}><Icon name="smile" size={20} /></button></div>
          <button className="send-button" type="submit" aria-label="Send message" disabled={!draft.trim()}><Icon name="send" size={18} /></button>
        </form>
        <div className="composer-hint">Press <kbd>↵</kbd> to send <span>•</span> Keep it kind, keep it howdy</div>
      </section>

      {callKind && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCallKind(null) }}>
          <section className="call-modal" role="dialog" aria-modal="true" aria-labelledby="call-title">
            <button className="icon-button modal-close" type="button" aria-label="Close call window" onClick={() => setCallKind(null)}><Icon name="close" size={20} /></button>
            <div className="call-avatar-stack">
              {callKind === 'group'
                ? conversations.slice(0, 3).map((person) => <Avatar key={person.id} person={person} />)
                : <Avatar person={selectedConversation} />}
            </div>
            <span className="eyebrow">{callKind === 'group' ? 'GROUP VIDEO' : 'VIDEO CALL'}</span>
            <h2 id="call-title">{callKind === 'group' ? 'Weekend crew' : selectedConversation.name}</h2>
            <p>{callActive ? 'Connecting your call…' : 'Your call is ready to start.'}</p>
            <div className="call-note">Calling and live video are UI-only in this starter. Connect a calling service to enable media.</div>
            <div className="call-controls">
              <button className={`call-control${micOn ? '' : ' control-off'}`} type="button" aria-label={micOn ? 'Mute microphone' : 'Turn microphone on'} onClick={() => setMicOn((value) => !value)}><Icon name="mic" size={20} /></button>
              <button className={`call-control${cameraOn ? '' : ' control-off'}`} type="button" aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'} onClick={() => setCameraOn((value) => !value)}><Icon name="camera" size={20} /></button>
              <button className="call-start" type="button" onClick={() => callActive ? setCallKind(null) : setCallActive(true)}>{callActive ? 'End call' : 'Start call'}</button>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}

export default App
