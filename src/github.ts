// Generated pages live in public/<slug>/index.html. Vite copies public/ into the
// build, and Vercel deploys every push to main, so each page is served at
// <site>/<slug>/ on the same domain as this tool.
const BRANCH = 'main'
const PAGES_DIR = 'public'
const RESERVED = new Set(['assets', 'src', 'public', 'api'])
// Used when the tool runs locally (npm run dev); on Vercel the tool's own origin is used.
const FALLBACK_SITE = 'https://atompoint-prototypes.vercel.app'
const SITE = /^(localhost|127\.)/.test(location.hostname) ? FALLBACK_SITE : location.origin

export interface Repo {
  token: string
  owner: string
  name: string
}

async function gh(repo: Repo, path: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.github.com/repos/${repo.owner}/${repo.name}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      // The repo is public, so reads (like the slug check) also work before a token is saved.
      ...(repo.token ? { Authorization: `Bearer ${repo.token}` } : {}),
      'X-GitHub-Api-Version': '2022-11-28',
      ...init.headers,
    },
  })
  return res
}

async function fail(res: Response, what: string): Promise<never> {
  const data = await res.json().catch(() => ({}))
  throw new Error(`GitHub (${what}): ${res.status} ${data?.message ?? res.statusText}`)
}

export function slugify(s: string): string {
  const words = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
  // Up to 40 characters, cut between words rather than inside one.
  let out = words[0].slice(0, 40)
  for (const word of words.slice(1)) {
    if (out.length + 1 + word.length > 40) break
    out += `-${word}`
  }
  return out
}

export function validSlug(slug: string): string | null {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return 'Use lowercase letters, numbers and dashes.'
  if (RESERVED.has(slug)) return `"${slug}" is reserved.`
  return null
}

export function pageUrl(slug: string): string {
  return `${SITE}/${slug}/`
}

export const siteHost = SITE.replace(/^https?:\/\//, '')

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** Returns the SHA of the existing file, or null if the slug is free. */
export async function existingSha(repo: Repo, slug: string): Promise<string | null> {
  const res = await gh(repo, `/contents/${PAGES_DIR}/${slug}/index.html?ref=${BRANCH}`)
  if (res.status === 404) return null
  if (!res.ok) return fail(res, 'check slug')
  return (await res.json()).sha
}

/** Commits the page and returns the commit SHA. */
export async function commitPage(repo: Repo, slug: string, html: string, sha: string | null): Promise<string> {
  const res = await gh(repo, `/contents/${PAGES_DIR}/${slug}/index.html`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `${sha ? 'Update' : 'Add'} landing page: ${slug}`,
      content: toBase64(html),
      branch: BRANCH,
      ...(sha ? { sha } : {}),
    }),
  })
  if (!res.ok) return fail(res, 'commit')
  return (await res.json()).commit.sha
}

interface CommitStatus {
  context: string
  state: 'pending' | 'success' | 'failure' | 'error'
  description: string | null
  target_url: string | null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Waits for Vercel to deploy this commit. Vercel reports each deployment back to
 * GitHub as a commit status named "Vercel" (pending → success / failure). If the
 * deployment was cancelled because a newer push superseded it, follows the newest
 * commit on the branch instead (it contains this page too). Then waits until the
 * page itself answers, so the link works the moment it is shown.
 */
export async function waitForDeploy(repo: Repo, commitSha: string, slug: string, onStatus: (s: string) => void): Promise<void> {
  let sha = commitSha
  const deadline = Date.now() + 15 * 60_000
  while (Date.now() < deadline) {
    await sleep(4000)
    const res = await gh(repo, `/commits/${sha}/status`)
    if (!res.ok) return fail(res, 'check deployment')
    const status: CommitStatus | undefined = (await res.json()).statuses?.find((s: CommitStatus) =>
      s.context.startsWith('Vercel'),
    )
    if (!status) {
      onStatus('Waiting for Vercel to start…')
      continue
    }
    if (status.state === 'pending') {
      onStatus('Vercel is building the site…')
      continue
    }
    if (status.state === 'success') break
    if (/cancel/i.test(status.description ?? '') && sha === commitSha) {
      onStatus('Superseded by a newer publish, following that one…')
      const head = await gh(repo, `/commits/${BRANCH}`)
      if (!head.ok) return fail(head, 'check deployment')
      sha = (await head.json()).sha
      continue
    }
    throw new Error(`Vercel deployment failed: ${status.description ?? status.state}`)
  }
  if (Date.now() >= deadline) throw new Error('Timed out after 15 minutes waiting for Vercel.')

  // The page is on this tool's own domain, so it can be checked directly.
  if (location.origin !== SITE) return
  onStatus('Going live…')
  while (Date.now() < deadline) {
    const page = await fetch(`/${slug}/`, { cache: 'no-store' }).catch(() => null)
    if (page?.ok) return
    await sleep(3000)
  }
  throw new Error('Vercel finished, but the page is not answering yet. Try the link in a minute.')
}
