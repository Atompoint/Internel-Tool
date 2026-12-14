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
- If the description asks for Arabic or Urdu, write the copy in that language and set <html lang="ar"|"ur" dir="rtl">; lay out for right-to-left.`

export interface GenerateInput {
  apiKey: string
  model: string
  description: string
  colours: string
  logo: { mimeType: string; base64: string } | null
}

// Tried in order after the chosen model when Gemini is overloaded (503) or rate-limited (429).
const FALLBACK_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash']
const RETRYABLE = new Set([429, 500, 503, 504])
const ATTEMPTS_PER_MODEL = 2

class GeminiError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function generatePage(input: GenerateInput, onStatus?: (s: string) => void): Promise<string> {
  const models = [...new Set([input.model, ...FALLBACK_MODELS])]
  let last: GeminiError | null = null
  for (const model of models) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
      try {
        return await callModel(model, input)
      } catch (e) {
        if (!(e instanceof GeminiError) || !e.retryable) throw e
        last = e
        onStatus?.(`${model} is busy, retrying${attempt === ATTEMPTS_PER_MODEL ? ' with another model' : ''}…`)
        await sleep(2000 * attempt)
      }
    }
  }
  throw new Error(`Gemini is busy right now (tried ${models.join(', ')}). Please try again in a minute. Last error: ${last?.message}`)
}

async function callModel(model: string, input: GenerateInput): Promise<string> {
  let brief = `Description:\n${input.description.trim()}`
  if (input.colours.trim()) brief += `\n\nBrand colours: ${input.colours.trim()}`
  brief += input.logo
    ? `\n\nA logo is attached; use src="${LOGO_PLACEHOLDER}" for it.`
    : `\n\nNo logo; use a text wordmark.`

  const parts: object[] = [{ text: brief }]
  if (input.logo) parts.push({ inline_data: { mime_type: input.logo.mimeType, data: input.logo.base64 } })

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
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
  if (!res.ok) throw new GeminiError(`Gemini: ${data?.error?.message ?? res.statusText}`, RETRYABLE.has(res.status))

  const text: string = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? '')
    .join('')
  const start = text.search(/<!DOCTYPE html|<html/i)
  const end = text.toLowerCase().lastIndexOf('</html>')
  if (start === -1 || end === -1) {
    const reason = data.candidates?.[0]?.finishReason
    throw new Error(`Gemini did not return a full HTML page${reason ? ` (finish reason: ${reason})` : ''}. Try again.`)
  }
  return text.slice(start, end + '</html>'.length)
}
