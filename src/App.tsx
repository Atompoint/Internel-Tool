import { useEffect, useRef, useState } from 'react'
import { generatePage, LOGO_PLACEHOLDER } from './gemini'
import { commitPage, existingSha, pageUrl, slugify, validSlug, waitForDeploy, type Repo } from './github'
import { Icon } from './icons'

interface Settings {
  geminiKey: string
  githubToken: string
  repo: string // owner/name
  model: string
}

type Logo = { dataUrl: string; mimeType: string; name: string }

type Deploy =
  | { state: 'idle' }
  | { state: 'working'; step: 0 | 1; message: string }
  | { state: 'live'; url: string }
  | { state: 'error'; message: string }

const SETTINGS_KEY = 'lpg-settings'
const DEPLOY_STEPS = ['Commit', 'Publish', 'Live'] as const
const SUGGESTED_COLOURS = ['#7c3aed', '#f59e0b', '#0ea5e9', '#111827']
const EXAMPLES = [
  { label: 'Dental clinic booking', text: 'A SaaS that lets dental clinics take appointments online. Clean, trustworthy, light theme, with a pricing section.' },
  { label: 'Coffee subscription', text: 'A specialty coffee roaster selling monthly bean subscriptions. Warm, minimal, earthy tones, big product hero.' },
  { label: 'Fitness coaching app', text: 'A personal fitness coaching app. Bold dark theme, energetic copy, feature grid and app store buttons.' },
  { label: 'Urdu tutoring academy', text: 'An online tutoring academy for O and A level students, written in Urdu.' },
]

function defaultRepo(): string {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/)
  const name = location.pathname.split('/')[1]
  return m && name ? `${m[1]}/${name}` : 'Atompoint/Internel-Tool'
}

function loadSettings(): Settings {
  const defaults = { geminiKey: '', githubToken: '', repo: defaultRepo(), model: 'gemini-3.5-flash' }
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }
  } catch {
    return defaults
  }
}

function toRepo(s: Settings): Repo | null {
  const [owner, name] = s.repo.split('/')
  return owner && name ? { token: s.githubToken, owner, name } : null
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [description, setDescription] = useState('')
  const [colours, setColours] = useState<string[]>([])
  const [logo, setLogo] = useState<Logo | null>(null)
  const [html, setHtml] = useState('')
  const [generating, setGenerating] = useState(false)
  const [genStatus, setGenStatus] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [genError, setGenError] = useState('')
  const [slug, setSlug] = useState('')
  const [deploy, setDeploy] = useState<Deploy>({ state: 'idle' })
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [copied, setCopied] = useState(false)

  const ready = Boolean(settings.geminiKey && settings.githubToken)
  const repo = toRepo(settings)
  const deploying = deploy.state === 'working'
  const inWorkspace = generating || Boolean(html)

  useEffect(() => {
    if (!generating) return
    setElapsed(0)
    const t = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [generating])

  function saveSettings(next: Settings) {
    setSettings(next)
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
    setSettingsOpen(false)
  }

  async function onGenerate() {
    if (!description.trim() || generating) return
    if (!settings.geminiKey) return setSettingsOpen(true)
    setGenerating(true)
    setGenStatus('')
    setGenError('')
    setDeploy({ state: 'idle' })
    try {
      const page = await generatePage(
        {
          apiKey: settings.geminiKey,
          model: settings.model,
          description,
          colours: colours.join(', '),
          logo: logo && { mimeType: logo.mimeType, base64: logo.dataUrl.split(',')[1] },
        },
        setGenStatus,
      )
      setHtml(logo ? page.split(LOGO_PLACEHOLDER).join(logo.dataUrl) : page)
      if (!slug) {
        const title = page.match(/<title>([^<]*)<\/title>/i)?.[1] ?? ''
        setSlug(slugify(title) || `page-${Date.now().toString(36)}`)
      }
    } catch (e) {
      setGenError((e as Error).message)
    } finally {
      setGenerating(false)
    }
  }

  async function onDeploy() {
    const slugError = validSlug(slug)
    if (slugError) return setDeploy({ state: 'error', message: slugError })
    if (!settings.githubToken || !repo) return setSettingsOpen(true)

    try {
      setDeploy({ state: 'working', step: 0, message: 'Checking the address…' })
      const sha = await existingSha(repo, slug)
      if (sha && !confirm(`"${slug}" already exists. Replace it with this page?`)) {
        return setDeploy({ state: 'idle' })
      }
      setDeploy({ state: 'working', step: 0, message: 'Committing the page…' })
      const commit = await commitPage(repo, slug, html, sha)
      setDeploy({ state: 'working', step: 1, message: 'Waiting for GitHub Actions to start…' })
      await waitForDeploy(repo, commit, (message) => setDeploy({ state: 'working', step: 1, message }))
      setDeploy({ state: 'live', url: pageUrl(repo, slug) })
    } catch (e) {
      setDeploy({ state: 'error', message: (e as Error).message })
    }
  }

  function startOver() {
    if (deploying) return
    setHtml('')
    setSlug('')
    setGenError('')
    setDeploy({ state: 'idle' })
  }

  async function copyLink(url: string) {
    await navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const composer = (
    <Composer
      big={!inWorkspace}
      description={description}
      setDescription={setDescription}
      logo={logo}
      setLogo={setLogo}
      colours={colours}
      setColours={setColours}
      generating={generating}
      disabled={deploying}
      hasPage={Boolean(html)}
      onGenerate={onGenerate}
    />
  )

  const errorBox = genError && (
    <div className="alert">
      <Icon.alert />
      <span>{genError}</span>
    </div>
  )

  return (
    <div className={`app ${inWorkspace ? 'work' : 'home'}`}>
      <div className="aurora" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="grid-bg" aria-hidden="true" />

      <header className="topbar">
        <button className="brand" onClick={startOver} title="Start over">
          <span className="brand-mark">
            <Icon.sparkles />
          </span>
          <span className="brand-name">
            Prototype<span className="grad">.</span>
          </span>
        </button>
        <div className="topbar-actions">
          {inWorkspace && (
            <button className="btn glass" onClick={startOver} disabled={deploying || generating}>
              <Icon.plus /> New page
            </button>
          )}
          <button className="btn glass" onClick={() => setSettingsOpen(true)}>
            <span className={`dot ${ready ? 'ok' : 'warn'}`} />
            <Icon.settings /> Settings
          </button>
        </div>
      </header>

      {!inWorkspace ? (
        <main className="hero">
          <div className="pill">
            <Icon.sparkles /> Gemini writes it · GitHub Pages hosts it
          </div>
          <h1>
            Turn an idea into a <em className="grad">live landing page</em>
          </h1>
          <p className="lead">Describe it in a sentence. Preview it in seconds. Share a link in a minute.</p>
          {composer}
          {errorBox}
          <div className="examples">
            <span>Try:</span>
            {EXAMPLES.map((ex) => (
              <button key={ex.label} className="chip" onClick={() => setDescription(ex.text)}>
                {ex.label}
                <Icon.arrowUpRight />
              </button>
            ))}
          </div>
          {!ready && (
            <button className="setup-hint" onClick={() => setSettingsOpen(true)}>
              <Icon.key /> Add your Gemini key and GitHub token to get started
              <Icon.arrowRight />
            </button>
          )}
        </main>
      ) : (
        <main className="workspace">
          <aside className="side">
            <div className="side-label">Prompt</div>
            {composer}
            {errorBox}

            {html && !generating && (
              <section className="deploy">
                <div className="deploy-head">
                  <span className="deploy-icon">
                    <Icon.rocket />
                  </span>
                  <div>
                    <h2>Publish</h2>
                    <p>Gets its own link on GitHub Pages.</p>
                  </div>
                </div>

                <div className="addon-input">
                  <span className="addon">{repo ? `/${repo.name}/` : "/"}</span>
                  <input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                    disabled={deploying}
                    spellCheck={false}
                    aria-label="Page address"
                  />
                </div>

                <button className="btn primary block" onClick={onDeploy} disabled={deploying}>
                  {deploying ? (
                    <>
                      <span className="spinner" /> Publishing…
                    </>
                  ) : (
                    <>
                      <Icon.rocket /> {deploy.state === 'live' ? 'Publish again' : 'Publish page'}
                    </>
                  )}
                </button>

                {(deploy.state === 'working' || deploy.state === 'live') && (
                  <ol className="progress">
                    {DEPLOY_STEPS.map((label, i) => {
                      const current = deploy.state === 'live' ? 3 : deploy.step
                      const done = i < current || current === 3
                      return (
                        <li key={label} className={done ? 'done' : i === current ? 'active' : ''}>
                          <span className="progress-dot">{done ? <Icon.check /> : i + 1}</span>
                          {label}
                        </li>
                      )
                    })}
                  </ol>
                )}
                {deploy.state === 'working' && <p className="muted small">{deploy.message}</p>}
                {deploy.state === 'error' && (
                  <div className="alert">
                    <Icon.alert />
                    <span>{deploy.message}</span>
                  </div>
                )}
                {deploy.state === 'live' && (
                  <div className="live">
                    <div className="live-title">
                      <span className="live-pulse" /> Live now
                    </div>
                    <a href={deploy.url} target="_blank" rel="noreferrer" className="live-url">
                      {deploy.url.replace('https://', '')}
                    </a>
                    <div className="live-actions">
                      <a className="btn glass small" href={deploy.url} target="_blank" rel="noreferrer">
                        <Icon.external /> Open
                      </a>
                      <button className="btn glass small" onClick={() => copyLink(deploy.url)}>
                        {copied ? <Icon.check /> : <Icon.copy />} {copied ? 'Copied' : 'Copy link'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </aside>

          <section className="canvas">
            <div className="canvas-bar">
              <div className="segmented">
                <button className={device === 'desktop' ? 'on' : ''} onClick={() => setDevice('desktop')}>
                  <Icon.monitor /> Desktop
                </button>
                <button className={device === 'mobile' ? 'on' : ''} onClick={() => setDevice('mobile')}>
                  <Icon.phone /> Mobile
                </button>
              </div>
            </div>

            <div className={`browser ${device}`}>
              <div className="browser-bar">
                <span className="lights">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="address">
                  <Icon.lock />
                  {repo && slug ? pageUrl(repo, slug).replace('https://', '') : 'your-page'}
                </span>
              </div>
              <div className="browser-body">
                {html && <iframe title="Preview" sandbox="allow-scripts" srcDoc={html} className={generating ? 'dim' : ''} />}
                {generating && (
                  <div className={`building ${html ? 'over' : ''}`}>
                    <div className="orb">
                      <span />
                      <Icon.sparkles />
                    </div>
                    <h3>{html ? 'Rebuilding your page' : 'Building your page'}</h3>
                    <p>{genStatus || 'Gemini is writing the layout, copy and styles…'}</p>
                    <span className="timer">{elapsed}s</span>
                    {!html && (
                      <div className="ghost-page">
                        <i className="g-nav" />
                        <i className="g-hero" />
                        <i className="g-line" />
                        <i className="g-line short" />
                        <div className="g-row">
                          <i />
                          <i />
                          <i />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        </main>
      )}

      {settingsOpen && <SettingsDialog initial={settings} onSave={saveSettings} onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}

function Composer(props: {
  big: boolean
  description: string
  setDescription: (s: string) => void
  logo: Logo | null
  setLogo: (l: Logo | null) => void
  colours: string[]
  setColours: (c: string[]) => void
  generating: boolean
  disabled: boolean
  hasPage: boolean
  onGenerate: () => void
}) {
  const { description, setDescription, logo, setLogo, colours, setColours, generating } = props
  const fileRef = useRef<HTMLInputElement>(null)

  async function onLogo(file: File | undefined) {
    if (!file) return
    if (file.size > 1_000_000) return alert('Please use a logo under 1 MB; it is embedded in the page.')
    setLogo({ dataUrl: await readFile(file), mimeType: file.type || 'image/png', name: file.name })
  }

  return (
    <div className={`composer ${props.big ? 'big' : ''}`}>
      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) props.onGenerate()
        }}
        rows={props.big ? 4 : 7}
        placeholder="Describe the landing page you want: what it's for, who it's for, and the vibe…"
        disabled={generating || props.disabled}
      />
      <div className="composer-bar">
        <div className="composer-tools">
          {logo ? (
            <span className="tool-chip">
              <img src={logo.dataUrl} alt="" />
              <span className="tool-chip-name">{logo.name}</span>
              <button title="Remove logo" onClick={() => setLogo(null)}>
                <Icon.x />
              </button>
            </span>
          ) : (
            <button className="tool" onClick={() => fileRef.current?.click()} title="Add a logo (optional)">
              <Icon.image /> Logo
            </button>
          )}
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onLogo(e.target.files?.[0])} />

          <span className="tool-colours">
            {colours.map((c, i) => (
              <span className="colour" key={i} style={{ background: c }} title={c}>
                <input
                  type="color"
                  value={c}
                  onChange={(e) => setColours(colours.map((x, j) => (j === i ? e.target.value : x)))}
                />
                <button
                  title="Remove colour"
                  onClick={(e) => {
                    e.preventDefault()
                    setColours(colours.filter((_, j) => j !== i))
                  }}
                >
                  <Icon.x />
                </button>
              </span>
            ))}
            {colours.length < SUGGESTED_COLOURS.length && (
              <button
                className="tool"
                onClick={() => setColours([...colours, SUGGESTED_COLOURS[colours.length]])}
                title="Add a brand colour (optional)"
              >
                <Icon.palette /> {colours.length ? '' : 'Colours'}
              </button>
            )}
          </span>
        </div>

        <button
          className="btn primary go"
          onClick={props.onGenerate}
          disabled={generating || props.disabled || !description.trim()}
          title="Ctrl/⌘ + Enter"
        >
          {generating ? <span className="spinner" /> : <Icon.sparkles />}
          {generating ? 'Generating' : props.hasPage ? 'Regenerate' : 'Generate'}
        </button>
      </div>
    </div>
  )
}

function SettingsDialog({
  initial,
  onSave,
  onClose,
}: {
  initial: Settings
  onSave: (s: Settings) => void
  onClose: () => void
}) {
  const [s, setS] = useState(initial)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal()
  }, [])

  const set = (key: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setS({ ...s, [key]: e.target.value.trim() })

  return (
    <dialog ref={ref} className="dialog" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSave(s)
        }}
      >
        <div className="dialog-head">
          <span className="deploy-icon">
            <Icon.key />
          </span>
          <div>
            <h2>Settings</h2>
            <p className="muted small">Kept in this browser only. Sent only to Gemini and GitHub.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close">
            <Icon.x />
          </button>
        </div>

        <label className="field">
          <span className="label">
            Gemini API key
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Get one <Icon.arrowUpRight />
            </a>
          </span>
          <input type="password" value={s.geminiKey} onChange={set('geminiKey')} autoComplete="off" autoFocus />
        </label>

        <label className="field">
          <span className="label">
            GitHub token
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
              Create one <Icon.arrowUpRight />
            </a>
          </span>
          <input type="password" value={s.githubToken} onChange={set('githubToken')} autoComplete="off" />
          <small className="muted small">Fine-grained, this repo only: Contents read &amp; write, Actions read.</small>
        </label>

        <details className="advanced">
          <summary>Advanced</summary>
          <label className="field">
            <span className="label">Repository (owner/name)</span>
            <input value={s.repo} onChange={set('repo')} />
          </label>
          <label className="field">
            <span className="label">Gemini model</span>
            <input value={s.model} onChange={set('model')} />
          </label>
        </details>

        <div className="dialog-actions">
          <button type="button" className="btn glass" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save settings
          </button>
        </div>
      </form>
    </dialog>
  )
}
