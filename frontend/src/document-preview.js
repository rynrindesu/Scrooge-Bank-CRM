// Which chosen identity documents the browser can show inline. PDFs (and anything
// else) get an "open it in a new tab" link instead.
const PREVIEWABLE_TYPES = new Set(['image/jpeg', 'image/png'])

export function isPreviewableImage(type) {
  return PREVIEWABLE_TYPES.has(String(type || '').toLowerCase())
}
