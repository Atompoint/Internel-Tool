# Internel Tool: landing page generator

Type a description, Gemini generates one landing page, preview it, deploy it to GitHub Pages. Runs entirely in the browser.

- Tool: `https://atompoint.github.io/Internel-Tool/`
- Generated pages: committed to `public/<slug>/index.html`, served at `https://atompoint.github.io/Internel-Tool/<slug>/`

## One-time repo setup

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. Push to `main`. `.github/workflows/deploy.yml` builds the tool and publishes it, along with every page in `public/`.

## Using it

Open **Settings** in the tool and paste:

- **Gemini API key** (from Google AI Studio)
- **GitHub fine-grained token**: repository access limited to this repo, with **Contents: Read and write** and **Actions: Read** permissions

Both are kept in your browser's local storage only.

## Local dev

```
npm install
npm run dev
```
