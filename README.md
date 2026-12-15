# Internal Tool: landing page generator

Type a description, Gemini generates one landing page, preview it, publish it to its own link. Runs entirely in the browser; no backend.

- Hosting: Vercel project `atompoint-prototypes` (Atompoint team), connected to this repo. Every push to `main` deploys.
- Tool: served at the site root, e.g. `https://atompoint-prototypes.vercel.app/`
- Generated pages: committed to `public/<slug>/index.html`, served at `<site>/<slug>/` (Vite copies `public/` into the build).
- Pages are not meant for search engines: SEO tags are stripped, each page carries `noindex`, and `vercel.json` sends `X-Robots-Tag: noindex` for everything.

## Using it

Open **Settings** in the tool and paste:

- **Gemini API key** (from Google AI Studio)
- **GitHub token** that can write to this repo: a fine-grained token with resource owner **Atompoint**, repository **Internel-Tool**, permission **Contents: Read and write** (may need org approval); or a classic token with the **public_repo** scope.

Both are kept in your browser's local storage only.

## Custom domain

Add the domain in Vercel (project → Settings → Domains) and create the DNS record Vercel shows. Links follow whatever domain the tool is opened on, so pages become `<domain>/<slug>/` with no code change.

## Local dev

```
npm install
npm run dev
```
