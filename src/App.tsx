import { useState } from 'react'
import { generatePage, LOGO_PLACEHOLDER } from './gemini'
import { commitPage, existingSha, pageUrl, slugify, validSlug, waitForDeploy, type Repo } from './github'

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

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

type Deploy =
  | { state: 'idle' }
  | { state: 'working'; message: string }
  | { state: 'live'; url: string }
  | { state: 'error'; message: string }

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [showSettings, setShowSettings] = useState(() => !loadSettings().geminiKey)
  const [description, setDescription] = useState('')
  const [colours, setColours] = useState('')
  const [logo, setLogo] = useState<{ dataUrl: string; mimeType: string } | null>(null)
  const [html, setHtml] = useState('')
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState('')
  const [slug, setSlug] = useState('')
  const [deploy, setDeploy] = useState<Deploy>({ state: 'idle' })

  function saveSettings(next: Settings) {
    setSettings(next)
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  }

  async function onLogo(file: File | undefined) {
    if (!file) return setLogo(null)
    if (file.size > 1_000_000) {
      alert('Please use a logo under 1 MB; it is embedded in the page.')
      return
    }
    setLogo({ dataUrl: await readFile(file), mimeType: file.type || 'image/png' })
  }

  async function onGenerate() {
    if (!settings.geminiKey) return setShowSettings(true)
    setGenerating(true)
    setGenError('')
    setDeploy({ state: 'idle' })
    try {
      const page = await generatePage({
        apiKey: settings.geminiKey,
        model: settings.model,
        description,
        colours,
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
    const [owner, name] = settings.repo.split('/')
    if (!settings.githubToken || !owner || !name) return setShowSettings(true)
    const repo: Repo = { token: settings.githubToken, owner, name }

    try {
      setDeploy({ state: 'working', message: 'Checking the slug…' })
      const sha = await existingSha(repo, slug)
      if (sha && !confirm(`"${slug}" already exists. Replace it with this page?`)) {
        return setDeploy({ state: 'idle' })
      }
      setDeploy({ state: 'working', message: 'Committing…' })
      const commit = await commitPage(repo, slug, html, sha)
      setDeploy({ state: 'working', message: 'Waiting for the Actions run to start…' })
      await waitForDeploy(repo, commit, (message) => setDeploy({ state: 'working', message }))
      setDeploy({ state: 'live', url: pageUrl(repo, slug) })
    } catch (e) {
      setDeploy({ state: 'error', message: (e as Error).message })
    }
  }

  const deploying = deploy.state === 'working'

  return (
    <div className="app">
      <header>
        <h1>Landing page generator</h1>
        <button className="link" onClick={() => setShowSettings((s) => !s)}>
          {showSettings ? 'Hide settings' : 'Settings'}
        </button>
      </header>

      {showSettings && (
        <SettingsForm
          initial={settings}
          onSave={(s) => {
            saveSettings(s)
            setShowSettings(false)
          }}
        />
      )}

      <main>
        <section className="form">
          <label>
            Description
            <textarea
              rows={8}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="A landing page for a neighbourhood coffee roaster that sells subscriptions…"
            />
          </label>
          <label>
            Logo <span className="hint">(optional)</span>
            <input type="file" accept="image/*" onChange={(e) => onLogo(e.target.files?.[0])} />
          </label>
          {logo && <img className="logo-preview" src={logo.dataUrl} alt="Logo preview" />}
          <label>
            Brand colours <span className="hint">(optional)</span>
            <input
              value={colours}
              onChange={(e) => setColours(e.target.value)}
              placeholder="#0F766E, #F59E0B"
            />
          </label>
          <button onClick={onGenerate} disabled={generating || deploying || !description.trim()}>
            {generating ? 'Generating…' : html ? 'Regenerate' : 'Generate'}
          </button>
          {genError && <p className="error">{genError}</p>}

          {html && (
            <div className="deploy">
              <label>
                Slug
                <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} disabled={deploying} />
              </label>
              <button onClick={onDeploy} disabled={generating || deploying}>
                {deploying ? 'Deploying…' : 'Deploy'}
              </button>
              {deploy.state === 'working' && <p className="hint">{deploy.message}</p>}
              {deploy.state === 'error' && <p className="error">{deploy.message}</p>}
              {deploy.state === 'live' && (
                <p className="live">
                  Live:{' '}
                  <a href={deploy.url} target="_blank" rel="noreferrer">
                    {deploy.url}
                  </a>
                </p>
              )}
            </div>
          )}
        </section>

        <section className="preview">
          {html ? (
            <iframe title="Preview" sandbox="allow-scripts" srcDoc={html} />
          ) : (
            <div className="empty">{generating ? 'Generating…' : 'The preview shows up here.'}</div>
          )}
        </section>
      </main>
    </div>
  )
}

function SettingsForm({ initial, onSave }: { initial: Settings; onSave: (s: Settings) => void }) {
  const [s, setS] = useState(initial)
  const field = (key: keyof Settings, label: string, type = 'text', hint?: string) => (
    <label>
      {label} {hint && <span className="hint">{hint}</span>}
      <input type={type} value={s[key]} onChange={(e) => setS({ ...s, [key]: e.target.value.trim() })} />
    </label>
  )
  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(s)
      }}
    >
      {field('geminiKey', 'Gemini API key', 'password')}
      {field('githubToken', 'GitHub token', 'password', '(fine-grained, this repo only: Contents read/write, Actions read)')}
      {field('repo', 'Repo', 'text', '(owner/name)')}
      {field('model', 'Gemini model')}
      <p className="hint">Stored in this browser's local storage only.</p>
      <button type="submit">Save</button>
    </form>
  )
}
