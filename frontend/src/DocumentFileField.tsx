import { Field } from './ui'

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'application/pdf']

/**
 * The identity document picker shared by manual entry and automated onboarding.
 * The browser's own control is hidden: the box shows "Choose file", then only the
 * chosen file's name. Field is a <label>, so clicking the box opens the picker
 * (also to choose a different file). Each form checks on submit that a file was chosen.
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
        {file ? <span className="truncate text-fg">{file.name}</span> : <span className="text-fg-dim">Choose file</span>}
      </span>
    </Field>
    {issue && <p className="text-xs text-danger mt-1">{issue}</p>}
  </div>
}
