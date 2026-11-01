import { useEffect, useState, type ReactNode } from 'react'
import { Field } from './ui'
import { isPreviewableImage } from './document-preview.js'

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'application/pdf']

/**
 * The identity document picker shared by manual entry and automated onboarding.
 * The browser's own control is hidden: the box shows "Choose file", then only the
 * chosen file's name with "Change file". Field is a <label>, so clicking the box opens the
 * picker again to replace a wrong or rejected file. Each form checks on submit that a file was chosen.
 */
export function DocumentFileField({ file, onFile, label = 'Document file *', issue }: {
  file: File | null
  onFile: (file: File) => void
  label?: string
  issue?: string
}) {
  return <div>
    <Field label={label} hint="JPEG, PNG or PDF · up to 5 MB">
      <input type="file" name="document" className="peer sr-only" accept={DOCUMENT_TYPES.join(',')}
        onChange={event => { const chosen = event.target.files?.[0]; if (chosen) onFile(chosen); event.target.value = '' }} />
      <span aria-invalid={Boolean(issue)} className={`flex items-center w-full bg-ink border px-3 h-9 text-[13px] cursor-pointer transition-colors hover:border-fg-dim peer-focus-visible:border-signal ${issue ? 'border-danger' : 'border-line'}`}>
        {file ? <>
          <span className="truncate text-fg">{file.name}</span>
          <span className="ml-auto pl-3 shrink-0 text-[11px] text-signal">Change file</span>
        </> : <span className="text-fg-dim">Choose file</span>}
      </span>
    </Field>
    {issue && <p className="text-xs text-danger mt-1">{issue}</p>}
  </div>
}

/** The "Uploaded document" box: manual entry shows the chosen file, onboarding review the uploaded one. */
export function DocumentPreview({ url, toolbar, title = 'Uploaded document', children }: { url?: string; toolbar?: ReactNode; title?: string; children: ReactNode }) {
  return <section className="border border-line">
    <h2 className="font-mono text-xs uppercase tracking-wider bg-panel-2 border-b border-line px-4 py-3 flex items-center justify-between gap-3">
      <span className="flex items-center gap-3">{title}{toolbar}</span>
      {url && <a href={url} target="_blank" rel="noreferrer" className="normal-case tracking-normal text-[11px] text-signal hover:underline">Open full size</a>}
    </h2>
    <div className="p-4 flex justify-center bg-ink">{children}</div>
  </section>
}

export function DocumentImage({ url, alt, onError }: { url: string; alt: string; onError: () => void }) {
  return <img src={url} alt={alt} className="max-h-[28rem] max-w-full object-contain"
    style={{ imageOrientation: 'from-image' }} onError={onError} />
}

/** Preview of a file chosen in this browser, before it is sent. Nothing is uploaded to show it. */
export function ChosenDocumentPreview({ file, title }: { file: File; title?: string }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl)
    setFailed(false)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])
  if (!url) return null
  return <DocumentPreview url={url} title={title}>
    {isPreviewableImage(file.type) && !failed
      ? <DocumentImage url={url} alt="Chosen identity document" onError={() => setFailed(true)} />
      : <p className="text-sm text-fg-dim">This document can’t be previewed here. <a href={url} target="_blank" rel="noreferrer" className="text-signal hover:underline">Open it in a new tab</a>.</p>}
  </DocumentPreview>
}
