// Generated pages live in public/<slug>/index.html. Vite copies public/ into the
// build, so each one is served at https://<owner>.github.io/<repo>/<slug>/.
const BRANCH = 'main'
const PAGES_DIR = 'public'
const RESERVED = new Set(['assets', 'src', 'public'])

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
      Authorization: `Bearer ${repo.token}`,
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
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function validSlug(slug: string): string | null {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return 'Use lowercase letters, numbers and dashes.'
  if (RESERVED.has(slug)) return `"${slug}" is reserved.`
  return null
}

export function pageUrl(repo: Repo, slug: string): string {
  return `https://${repo.owner.toLowerCase()}.github.io/${repo.name}/${slug}/`
}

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

interface Run {
  id: number
  status: string
  conclusion: string | null
  html_url: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Waits for the Pages workflow run for this commit. If that run is cancelled
 * because a newer deploy superseded it, follows the newest run on the branch
 * instead (it contains this commit too). Resolves on success, throws on failure.
 */
export async function waitForDeploy(repo: Repo, commitSha: string, onStatus: (s: string) => void): Promise<void> {
  let query = `/actions/runs?head_sha=${commitSha}&per_page=1`
  const deadline = Date.now() + 15 * 60_000
  while (Date.now() < deadline) {
    await sleep(5000)
    const res = await gh(repo, query)
    if (!res.ok) return fail(res, 'check Actions run')
    const run: Run | undefined = (await res.json()).workflow_runs?.[0]
    if (!run) {
      onStatus('Waiting for the Actions run to start…')
      continue
    }
    if (run.status !== 'completed') {
      onStatus(`Publishing (Actions run ${run.status.replace('_', ' ')})…`)
      continue
    }
    if (run.conclusion === 'success') return
    if (run.conclusion === 'cancelled' && query.includes('head_sha')) {
      onStatus('Superseded by a newer deploy, following that one…')
      query = `/actions/runs?branch=${BRANCH}&event=push&per_page=1`
      continue
    }
    throw new Error(`The Actions run ended with "${run.conclusion}". Details: ${run.html_url}`)
  }
  throw new Error('Timed out after 15 minutes waiting for the Actions run.')
}
