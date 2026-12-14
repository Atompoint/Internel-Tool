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

const SETTINGS_KEY = 'lpg-settings'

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

const DEPLOY_STEPS = ['Commit', 'Publish', 'Live'] as const
const SUGGESTED_COLOURS = ['#4f46e5', '#f59e0b', '#0f766e', '#111827']

type Deploy =
  | { state: 'idle' }
  | { state: 'working'; step: 0 | 1; message: string }
  | { state: 'live'; url: string }
  | { state: 'error'; message: string }

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(() => !loadSettings().geminiKey)
  const [description, setDescription] = useState('')
  const [colours, setColours] = useState<string[]>([])
  const [logo, setLogo] = useState<{ dataUrl: string; mimeType: string; name: string } | null>(null)
  const [html, setHtml] = useState('')
  const [generating, setGenerating] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [genError, setGenError] = useState('')
  const [slug, setSlug] = useState('')
  const [deploy, setDeploy] = useState<Deploy>({ state: 'idle' })
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [copied, setCopied] = useState(false)

  const ready = Boolean(settings.geminiKey && settings.githubToken)
  const repo = toRepo(settings)
  const deploying = deploy.state === 'working'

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

  async function onLogo(file: File | undefined) {
    if (!file) return
    if (file.size > 1_000_000) return alert('Please use a logo under 1 MB; it is embedded in the page.')
    setLogo({ dataUrl: await readFile(file), mimeType: file.type || 'image/png', name: file.name })
  }

  async function onGenerate() {
    if (!settings.geminiKey) return setSettingsOpen(true)
    setGenerating(true)
    setGenError('')
    setDeploy({ state: 'idle' })
    try {
      const page = await generatePage({
        apiKey: settings.geminiKey,
        model: settings.model,
        description,
        colours: colours.join(', '),
        logo: logo && { mimeType: logo.mimeType, base64: logo.dataUrl.split(',')[1] },
      })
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
      setDeploy({ state: 'working', step: 0, message: 'Checking the slug…' })
      const sha = await existingSha(repo, slug)
      if (sha && !confirm(`"${slug}" already exists. Replace it with this page?`)) {
        return setDeploy({ state: 'idle' })
      }
      setDeploy({ state: 'working', step: 0, message: 'Committing the page…' })
      const commit = await commitPage(repo, slug, html, sha)
      setDeploy({ state: 'working', step: 1, message: 'Waiting for the Actions run to start…' })
      await waitForDeploy(repo, commit, (message) => setDeploy({ state: 'working', step: 1, message }))
      setDeploy({ state: 'live', url: pageUrl(repo, slug) })
    } catch (e) {
      setDeploy({ state: 'error', message: (e as Error).message })
    }
  }

  async function copyLink(url: string) {
    await navigator.clipboard.writeText(url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const currentStep = deploy.state === 'live' ? 3 : deploy.state === 'working' ? deploy.step : -1
  const address = repo && slug ? pageUrl(repo, slug).replace('https://', '') : 'preview'

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Icon.sparkles />
          </span>
          <div>
            <div className="brand-name">Landing page generator</div>
            <div className="brand-sub">Describe it, preview it, ship a link</div>
          </div>
        </div>
        <button className="btn ghost" onClick={() => setSettingsOpen(true)}>
          <span className={`dot ${ready ? 'ok' : 'warn'}`} />
          <Icon.settings /> Settings
        </button>
      </header>

      <main className="layout">
        <aside className="panel">
          <section className="card">
            <div className="card-head">
              <span className="step">1</span>
              <h2>Describe your page</h2>
            </div>
            <textarea
              rows={7}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="A landing page for a neighbourhood coffee roaster that sells monthly bean subscriptions. Warm, minimal, with a big hero and a pricing section…"
            />
            <p className="hint">Mention Arabic or Urdu to get a right-to-left page.</p>
          </section>

          <section className="card">
            <div className="card-head">
              <span className="step">2</span>
              <h2>Brand</h2>
              <span className="badge">Optional</span>
            </div>

            <span className="label">Logo</span>
            {logo ? (
              <div className="file">
                <img src={logo.dataUrl} alt="" />
                <span className="file-name">{logo.name}</span>
                <button className="icon-btn" title="Remove logo" onClick={() => setLogo(null)}>
                  <Icon.x />
                </button>
              </div>
            ) : (
              <label className="dropzone">
                <Icon.upload />
                <span>
                  <strong>Upload a logo</strong>
                  <small>PNG, SVG or JPG, under 1 MB</small>
                </span>
                <input type="file" accept="image/*" hidden onChange={(e) => onLogo(e.target.files?.[0])} />
              </label>
            )}

            <span className="label">Colours</span>
            <div className="swatches">
              {colours.map((c, i) => (
                <div className="swatch" key={i}>
                  <input
                    type="color"
                    value={c}
                    onChange={(e) => setColours(colours.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                  <code>{c.toUpperCase()}</code>
                  <button
                    className="icon-btn"
                    title="Remove colour"
                    onClick={() => setColours(colours.filter((_, j) => j !== i))}
                  >
                    <Icon.x />
                  </button>
                </div>
              ))}
              {colours.length < SUGGESTED_COLOURS.length && (
                <button className="swatch add" onClick={() => setColours([...colours, SUGGESTED_COLOURS[colours.length]])}>
                  <Icon.plus /> Add colour
                </button>
              )}
            </div>
          </section>

          <button className="btn primary lg" onClick={onGenerate} disabled={generating || deploying || !description.trim()}>
            {generating ? (
              <>
                <span className="spinner" /> Generating… {elapsed}s
              </>
            ) : (
              <>
                <Icon.sparkles /> {html ? 'Regenerate' : 'Generate page'}
              </>
            )}
          </button>
          {genError && (
            <div className="alert">
              <Icon.alert /> <span>{genError}</span>
            </div>
          )}

          {html && (
            <section className="card">
              <div className="card-head">
                <span className="step">3</span>
                <h2>Deploy</h2>
              </div>
              <span className="label">Page address</span>
              <div className="addon-input">
                <span className="addon">{repo ? `…/${repo.name}/` : '/'}</span>
                <input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase())}
                  disabled={deploying}
                  spellCheck={false}
                />
              </div>

              <button className="btn primary" onClick={onDeploy} disabled={generating || deploying}>
                {deploying ? (
                  <>
                    <span className="spinner" /> Deploying…
                  </>
                ) : (
                  <>
                    <Icon.rocket /> {deploy.state === 'live' ? 'Deploy again' : 'Deploy'}
                  </>
                )}
              </button>

              {currentStep >= 0 && (
                <ol className="progress">
                  {DEPLOY_STEPS.map((label, i) => {
                    const done = i < currentStep || currentStep === 3
                    return (
                      <li key={label} className={done ? 'done' : i === currentStep ? 'active' : ''}>
                        <span className="progress-dot">{done ? <Icon.check /> : i + 1}</span>
                        {label}
                      </li>
                    )
                  })}
                </ol>
              )}
              {deploy.state === 'working' && <p className="hint">{deploy.message}</p>}
              {deploy.state === 'error' && (
                <div className="alert">
                  <Icon.alert /> <span>{deploy.message}</span>
                </div>
              )}
              {deploy.state === 'live' && (
                <div className="live">
                  <div className="live-title">
                    <Icon.check /> Your page is live
                  </div>
                  <a href={deploy.url} target="_blank" rel="noreferrer">
                    {deploy.url}
                  </a>
                  <div className="live-actions">
                    <a className="btn small" href={deploy.url} target="_blank" rel="noreferrer">
                      <Icon.external /> Open
                    </a>
                    <button className="btn small ghost" onClick={() => copyLink(deploy.url)}>
                      <Icon.copy /> {copied ? 'Copied' : 'Copy link'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </aside>

        <section className="stage">
          <div className="stage-bar">
            <span className="stage-title">Preview</span>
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
                <Icon.lock /> {address}
              </span>
            </div>
            <div className="browser-body">
              {html && <iframe title="Preview" sandbox="allow-scripts" srcDoc={html} className={generating ? 'dim' : ''} />}
              {generating && !html && (
                <div className="skeleton">
                  <div className="sk sk-nav" />
                  <div className="sk sk-hero" />
                  <div className="sk-row">
                    <div className="sk" />
                    <div className="sk" />
                    <div className="sk" />
                  </div>
                  <p>Gemini is writing your page… usually 20–60 seconds.</p>
                </div>
              )}
              {generating && html && (
                <div className="overlay">
                  <span className="spinner dark" /> Regenerating…
                </div>
              )}
              {!generating && !html && (
                <div className="empty">
                  <span className="empty-icon">
                    <Icon.layout />
                  </span>
                  <h3>Your page will appear here</h3>
                  <p>Describe what you need on the left and hit Generate.</p>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      {settingsOpen && <SettingsDialog initial={settings} onSave={saveSettings} onClose={() => setSettingsOpen(false)} />}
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
          <h2>Settings</h2>
          <button type="button" className="icon-btn" onClick={onClose} title="Close">
            <Icon.x />
          </button>
        </div>
        <p className="hint">
          <Icon.lock /> Your keys are kept in this browser's local storage and only sent to Gemini and GitHub.
        </p>

        <label className="field">
          <span className="label">
            Gemini API key
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Get one
            </a>
          </span>
          <input type="password" value={s.geminiKey} onChange={set('geminiKey')} autoComplete="off" autoFocus />
        </label>

        <label className="field">
          <span className="label">
            GitHub token
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
              Create one
            </a>
          </span>
          <input type="password" value={s.githubToken} onChange={set('githubToken')} autoComplete="off" />
          <small className="hint">Fine-grained, this repo only: Contents read & write, Actions read.</small>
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
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </div>
      </form>
    </dialog>
  )
}
