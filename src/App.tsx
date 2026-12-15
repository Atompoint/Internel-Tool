import { useEffect, useMemo, useRef, useState } from 'react'
import { generatePage, LOGO_PLACEHOLDER } from './gemini'
import { commitPage, existingSha, pageUrl, siteHost, slugify, validSlug, waitForDeploy, type Repo } from './github'
import { Icon } from './icons'

interface Settings {
  geminiKey: string
  githubToken: string
}

type Logo = { dataUrl: string; mimeType: string; name: string }

type Deploy =
  | { state: 'idle' }
  | { state: 'working'; step: 0 | 1; message: string }
  | { state: 'live'; url: string }
  | { state: 'error'; message: string }

const SETTINGS_KEY = 'lpg-settings'
const DEPLOY_STEPS = ['Commit', 'Publish', 'Live'] as const
const EXAMPLES = [
  { label: 'Dental clinic booking', text: 'A SaaS that lets dental clinics take appointments online. Clean, trustworthy, light theme, with a pricing section.' },
  { label: 'Coffee subscription', text: 'A specialty coffee roaster selling monthly bean subscriptions. Warm, minimal, earthy tones, big product hero.' },
  { label: 'Fitness coaching app', text: 'A personal fitness coaching app. Bold dark theme, energetic copy, feature grid and app store buttons.' },
  { label: 'Urdu tutoring academy', text: 'An online tutoring academy for O and A level students, written in Urdu.' },
]

// Pages are committed to this repo; Vercel deploys it.
const REPO = { owner: 'Atompoint', name: 'Internel-Tool' }

type SlugCheck = 'idle' | 'checking' | 'free' | 'taken' | 'mine' | 'invalid' | 'error'

// Links in a srcdoc iframe resolve against this tool's URL, so clicking "#about" would load the
// tool inside the preview. This script, added to the preview only, keeps clicks inside the page.
const PREVIEW_LINK_GUARD = `<script>
document.addEventListener('click', function (e) {
  var a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  e.preventDefault();
  var h = a.getAttribute('href');
  if (h.length > 1 && h.charAt(0) === '#') {
    var el = document.getElementById(decodeURIComponent(h.slice(1)));
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY, behavior: 'smooth' });
  } else if (h === '#') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}, true);
document.addEventListener('submit', function (e) { e.preventDefault(); }, true);
</script>`

function withLinkGuard(page: string): string {
  return /<head[^>]*>/i.test(page) ? page.replace(/<head[^>]*>/i, (m) => m + PREVIEW_LINK_GUARD) : PREVIEW_LINK_GUARD + page
}

// Cuts at a word (dash) boundary so suggestions don't end mid-word.
function shorten(slug: string, max: number): string {
  if (slug.length <= max) return slug
  const cut = slug.slice(0, max)
  return cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : cut
}

// Suggests the title's slug, or slug-2, slug-3… if that is already used.
async function firstFreeSlug(base: string, repo: Repo): Promise<string> {
  for (let i = 1; i <= 20; i++) {
    const candidate = i === 1 ? base : `${shorten(base, 36)}-${i}`
    if (validSlug(candidate)) continue
    try {
      if (!(await existingSha(repo, candidate))) return candidate
    } catch {
      return base // can't check now; the live check under the field will show the result
    }
  }
  return `${base.slice(0, 30)}-${Date.now().toString(36)}`
}

function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')
    return { geminiKey: s.geminiKey ?? '', githubToken: s.githubToken ?? '' }
  } catch {
    return { geminiKey: '', githubToken: '' }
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

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [description, setDescription] = useState('')
  const [colours, setColours] = useState<string[]>([])
  const [logo, setLogo] = useState<Logo | null>(null)
  const [html, setHtml] = useState('')
  const [generating, setGenerating] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [genError, setGenError] = useState('')
  const [slug, setSlug] = useState('')
  const [slugCheck, setSlugCheck] = useState<{ state: SlugCheck; message?: string }>({ state: 'idle' })
  // Slugs published from this tab: publishing one of these again updates that page.
  const [mySlugs, setMySlugs] = useState<Set<string>>(() => new Set())
  const [deploy, setDeploy] = useState<Deploy>({ state: 'idle' })
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [copied, setCopied] = useState(false)

  const ready = Boolean(settings.geminiKey && settings.githubToken)
  const repo: Repo = { ...REPO, token: settings.githubToken }
  const previewHtml = useMemo(() => (html ? withLinkGuard(html) : ''), [html])
  const deploying = deploy.state === 'working'
  const inWorkspace = generating || Boolean(html)

  // Check the address as it is typed: is it valid, and is it already used by another page?
  useEffect(() => {
    if (!html || deploying) return
    const invalid = validSlug(slug)
    if (invalid) return setSlugCheck({ state: 'invalid', message: invalid })
    if (mySlugs.has(slug)) return setSlugCheck({ state: 'mine' })
    setSlugCheck({ state: 'checking' })
    let stale = false
    const t = setTimeout(async () => {
      try {
        const sha = await existingSha({ ...REPO, token: settings.githubToken }, slug)
        if (!stale) setSlugCheck({ state: sha ? 'taken' : 'free' })
      } catch (e) {
        if (!stale) setSlugCheck({ state: 'error', message: (e as Error).message })
      }
    }, 450)
    return () => {
      stale = true
      clearTimeout(t)
    }
  }, [slug, html, mySlugs, settings.githubToken, deploying])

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
    setGenError('')
    setDeploy({ state: 'idle' })
    try {
      const page = await generatePage({
        apiKey: settings.geminiKey,
        description,
        colours: colours.join(', '),
        logo: logo && { mimeType: logo.mimeType, base64: logo.dataUrl.split(',')[1] },
      })
      setHtml(logo ? page.split(LOGO_PLACEHOLDER).join(logo.dataUrl) : page)
      if (!slug) {
        const title = page.match(/<title>([^<]*)<\/title>/i)?.[1] ?? ''
        setSlug(await firstFreeSlug(slugify(title) || 'page', { ...REPO, token: settings.githubToken }))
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
    if (!settings.githubToken) return setSettingsOpen(true)

    try {
      setDeploy({ state: 'working', step: 0, message: 'Checking the address…' })
      // Checked again here: someone else may have taken it since the live check.
      const sha = await existingSha(repo, slug)
      if (sha && !mySlugs.has(slug)) {
        setSlugCheck({ state: 'taken' })
        return setDeploy({ state: 'error', message: `"${slug}" is already used by another page. Choose a different address.` })
      }
      setDeploy({ state: 'working', step: 0, message: 'Committing the page…' })
      const commit = await commitPage(repo, slug, html, sha)
      setMySlugs((s) => new Set(s).add(slug))
      setDeploy({ state: 'working', step: 1, message: 'Waiting for Vercel to start…' })
      await waitForDeploy(repo, commit, slug, (message) => setDeploy({ state: 'working', step: 1, message }))
      setDeploy({ state: 'live', url: pageUrl(slug) })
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
                    <p>Choose its address, then publish.</p>
                  </div>
                </div>

                <div className="field">
                  <span className="label">Page address</span>
                  <div className={`addon-input slug-${slugCheck.state}`}>
                    <span className="addon">/</span>
                    <input
                      value={slug}
                      onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
                      disabled={deploying}
                      spellCheck={false}
                      aria-label="Page address (slug)"
                    />
                  </div>
                  {slug && <p className="slug-url">{siteHost}/{slug}/</p>}
                  <SlugHint check={slugCheck} />
                </div>

                <button
                  className="btn primary block"
                  onClick={onDeploy}
                  disabled={deploying || !['free', 'mine'].includes(slugCheck.state)}
                >
                  {deploying ? (
                    <>
                      <span className="spinner" /> Publishing…
                    </>
                  ) : (
                    <>
                      <Icon.rocket /> {slugCheck.state === 'mine' ? 'Update page' : 'Publish page'}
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
                  {slug ? pageUrl(slug).replace(/^https?:\/\//, '') : 'your-page'}
                </span>
              </div>
              <div className="browser-body">
                {html && <iframe title="Preview" sandbox="allow-scripts" srcDoc={previewHtml} className={generating ? 'dim' : ''} />}
                {generating && (
                  <div className={`building ${html ? 'over' : ''}`}>
                    <div className="orb">
                      <span />
                      <Icon.sparkles />
                    </div>
                    <h3>{html ? 'Rebuilding your page' : 'Building your page'}</h3>
                    <p>Gemini is writing the layout, copy and styles…</p>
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
  const [picking, setPicking] = useState(false)
  const [draft, setDraft] = useState('')
  const draftValid = /^#[0-9a-f]{6}$/i.test(draft)

  function addColour() {
    if (!draftValid) return
    setColours([...colours, draft.toLowerCase()])
    setPicking(false)
  }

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
            {picking ? (
              <span className="colour-draft">
                <span className="colour" style={{ background: draftValid ? draft : 'transparent' }}>
                  <input
                    type="color"
                    value={draftValid ? draft : '#000000'}
                    onChange={(e) => setDraft(e.target.value)}
                    aria-label="Pick a colour"
                  />
                </span>
                <input
                  className="hex"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value.trim())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') addColour()
                    if (e.key === 'Escape') setPicking(false)
                  }}
                  placeholder="#000000"
                  maxLength={7}
                  spellCheck={false}
                  aria-label="Colour hex code"
                  autoFocus
                />
                <button className="tool" onClick={addColour} disabled={!draftValid}>
                  Add
                </button>
                <button className="tool icon" onClick={() => setPicking(false)} title="Cancel">
                  <Icon.x />
                </button>
              </span>
            ) : (
              <button
                className="tool"
                onClick={() => {
                  setDraft('')
                  setPicking(true)
                }}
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

function SlugHint({ check }: { check: { state: SlugCheck; message?: string } }) {
  switch (check.state) {
    case 'checking':
      return <p className="slug-hint muted">Checking…</p>
    case 'free':
      return (
        <p className="slug-hint ok">
          <Icon.check /> Available
        </p>
      )
    case 'mine':
      return <p className="slug-hint muted">You published this address. Publishing again updates it.</p>
    case 'taken':
      return (
        <p className="slug-hint bad">
          <Icon.x /> Already used by another page. Choose a different address.
        </p>
      )
    case 'invalid':
      return <p className="slug-hint bad">{check.message}</p>
    case 'error':
      return <p className="slug-hint bad">Couldn't check the address: {check.message}</p>
    default:
      return null
  }
}
