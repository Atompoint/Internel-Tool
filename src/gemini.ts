export const LOGO_PLACEHOLDER = '__LOGO_SRC__'

const SYSTEM_PROMPT = `You build one-page marketing landing pages.

Output rules:
- Reply with ONE complete HTML document and nothing else: start with <!DOCTYPE html>, end with </html>. No markdown fences, no commentary.
- Style with Tailwind from the CDN: <script src="https://cdn.tailwindcss.com"></script>. Load no other external scripts, stylesheets or fonts. Small inline <script> for things like a mobile menu toggle is fine.
- Structure: a header, a hero, a few content sections, a clear call to action, and a footer.
- Fully responsive (mobile first).
- Images: placeholders only, from https://placehold.co (e.g. https://placehold.co/800x500) or https://picsum.photos/seed/<word>/800/500.
- Copy: realistic but clearly fictional. No real people, no testimonials attributed to real people or companies, no real client logos.
- Links and buttons point to "#" or to anchors on the page.
- If brand colours are given, use them (Tailwind arbitrary values like bg-[#0F766E] are fine).
- If a logo is provided, use it in the header (and footer if it fits) as <img src="${LOGO_PLACEHOLDER}" alt="Logo">, with exactly that src. Otherwise use a simple text wordmark.
- If the description asks for Arabic or Urdu, write the copy in that language and set <html lang="ar"|"ur" dir="rtl">; lay out for right-to-left.
- No SEO: this is an internal prototype that must not appear in search engines. Do not add a meta description, keywords, Open Graph or Twitter tags, a canonical link, or structured data (JSON-LD). Keep only charset, viewport and a <title>.`

const MODEL = 'gemini-3.5-flash-lite'

export interface GenerateInput {
  apiKey: string
  description: string
  colours: string
  logo: { mimeType: string; base64: string } | null
}

export async function generatePage(input: GenerateInput): Promise<string> {
  let brief = `Description:\n${input.description.trim()}`
  if (input.colours.trim()) brief += `\n\nBrand colours: ${input.colours.trim()}`
  brief += input.logo
    ? `\n\nA logo is attached; use src="${LOGO_PLACEHOLDER}" for it.`
    : `\n\nNo logo; use a text wordmark.`

  const parts: object[] = [{ text: brief }]
  if (input.logo) parts.push({ inline_data: { mime_type: input.logo.mimeType, data: input.logo.base64 } })

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': input.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts }],
      }),
    },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Gemini: ${data?.error?.message ?? res.statusText}`)

  const text: string = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? '')
    .join('')
  const start = text.search(/<!DOCTYPE html|<html/i)
  const end = text.toLowerCase().lastIndexOf('</html>')
  if (start === -1 || end === -1) {
    const reason = data.candidates?.[0]?.finishReason
    throw new Error(`Gemini did not return a full HTML page${reason ? ` (finish reason: ${reason})` : ''}. Try again.`)
  }
  return withoutSeo(text.slice(start, end + '</html>'.length))
}

// Removes SEO markup the model may add anyway, and tells search engines not to index the page.
// (Vercel also sends an X-Robots-Tag: noindex header for every page; see vercel.json.)
const SEO_PATTERNS = [
  /<meta\s[^>]*name=["']?(description|keywords|robots|googlebot|twitter:[^"'\s>]*)["']?[^>]*>\s*/gi,
  /<meta\s[^>]*property=["']?(og|article|fb):[^>]*>\s*/gi,
  /<link\s[^>]*rel=["']?(canonical|alternate)["']?[^>]*>\s*/gi,
  /<script\s[^>]*type=["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script>\s*/gi,
]
const NOINDEX = '<meta name="robots" content="noindex, nofollow">'

export function withoutSeo(page: string): string {
  const clean = SEO_PATTERNS.reduce((html, re) => html.replace(re, ''), page)
  return /<head[^>]*>/i.test(clean) ? clean.replace(/<head[^>]*>/i, (m) => `${m}\n${NOINDEX}`) : NOINDEX + clean
}
