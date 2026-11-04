import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Checkbox, Field, Panel, Select } from './ui'
import { ClientFields, clientSections } from './ClientFields'
import { ReasonDialog } from './ReasonDialog'
import { ChosenDocumentPreview, DocumentFileField, DocumentImage, DocumentPreview } from './DocumentFileField'
import * as onboardingApi from './api/onboarding.js'
import { OUTSTANDING_STATUSES, PROCESSING_STATUSES, isJobProcessing, isJobStuck, jobNote, manualValuesFromJob, shouldRefreshJobs } from './onboarding-jobs.js'

// Feature 6: automated (AI-assisted) onboarding. Same page layout, sections and
// fields as manual entry (NewClientForm), with the identity fields read from the
// uploaded document by the Documents API and reviewed before the client is created.

export type JobStatus = 'Open' | 'ExtractionPending' | 'ManualReview' | 'ExtractionReady' | 'Confirmed' | 'Discarded'
type Tone = 'signal' | 'amber' | 'danger' | 'neutral' | 'cyan' | 'violet'
type Job = {
  jobId: string; docType: 'NRIC' | 'Passport'; status: JobStatus; overallConfidence: number | null; hasBack?: boolean; updatedAt?: string
  extractionError: string | null; clientId: string | null
  extractedFields: Record<string, { value: string | null; confidence: number }> | null
  draft: Record<string, string | null>
}
type Failure = { status?: number; code?: string; message?: string; details?: { field: string; issue: string }[] }

export const ONBOARDING_STATUS_LABEL: Record<JobStatus, string> = {
  Open: 'Uploading', ExtractionPending: 'Processing', ManualReview: 'Manual Review', ExtractionReady: 'Extraction Ready', Confirmed: 'Confirmed', Discarded: 'Discarded',
}
export const onboardingTone = (s: JobStatus): Tone => (s === 'ExtractionReady' ? 'signal' : s === 'ManualReview' ? 'amber' : s === 'Discarded' ? 'neutral' : s === 'Confirmed' ? 'signal' : 'cyan')
export const DISCARD_MESSAGE = 'Discard this onboarding job? No client will be created and it will be removed from Pending Verification.'

const PROCESSING: string[] = PROCESSING_STATUSES
const REVIEWABLE: JobStatus[] = ['ManualReview', 'ExtractionReady']
// crm-extraction's default EXTRACTION_CONFIDENCE_THRESHOLD (percent)
const CHECK_BELOW = 90
// Read from the document, so not asked for before upload. identityType stays: it is the document type.
const IDENTITY_FIELDS = ['fullName', 'firstName', 'lastName', 'dateOfBirth', 'gender', 'countryOfBirth', 'nationality', 'identityNumber', 'expiryDate']
// Read from the back of an NRIC when one is uploaded, so not asked for before upload either.
const BACK_FIELDS = ['address', 'postalCode']
const ALL_FIELDS = clientSections.flatMap(section => section.fields.map(([key]) => key))
const LABELS = Object.fromEntries(clientSections.flatMap(section => section.fields.map(([key, label]) => [key, label])))
// What crm-extraction reads (the NRIC front carries no address).
const EXTRACTS = { NRIC: 'full name, NRIC number, date of birth, gender and country of birth', Passport: 'full name, passport number, date of birth, gender, nationality and expiry date' }
// The extracted field each client field comes from; the ID number is stored per document type.
const sourceField = (key: string, docType: string) => key === 'identityNumber' ? (docType === 'NRIC' ? 'idNumber' : 'passportNumber') : key

function emptyValues(): Record<string, string> {
  // Same starting values as manual entry
  return { ...Object.fromEntries(ALL_FIELDS.map(key => [key, ''])), identityType: 'NRIC', phoneNumber: '+65', country: 'Singapore', city: 'Singapore', state: 'Singapore' }
}

/**
 * jobId null starts a new job; otherwise opens an existing one (from Onboarding
 * Jobs or the dashboard's Pending Verification) at whatever step it has reached.
 * onChangeMethod goes back to the + New Client method choice before a job is started.
 * onSwitchToManual opens the manual form for a stuck job, with what was already typed.
 * The job stays open until that client is created, so backing out loses nothing.
 */
export function AutomatedOnboarding({ agent, jobId: initialJobId, api = onboardingApi, onBack, onConfirmed, onChangeMethod, onSwitchToManual }: {
  agent: { id: string; name: string }; jobId: string | null; api?: typeof onboardingApi
  onBack: () => void; onConfirmed: (clientId: string) => void; onChangeMethod?: () => void
  onSwitchToManual?: (values: Record<string, string>, jobId: string) => void
}) {
  const [jobId, setJobId] = useState(initialJobId)
  const [job, setJob] = useState<Job | null>(null)
  const [loadError, setLoadError] = useState('')
  const [values, setValues] = useState(emptyValues)
  const [file, setFile] = useState<File | null>(null)
  // Optional back of the NRIC: its address and postal code are read too.
  const [backFile, setBackFile] = useState<File | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [details, setDetails] = useState<{ field: string; issue: string }[]>([])
  const [discarding, setDiscarding] = useState(false)
  const [poll, setPoll] = useState(0)
  // Low score: the agent may finish the same form by hand, or retry with another photo.
  const [manual, setManual] = useState(false)
  const [retry, setRetry] = useState<{ docType: string; file: File | null } | null>(null)
  // A short-lived link to the uploaded ID, shown above the review form.
  const [documentView, setDocumentView] = useState<{ url: string; image: boolean } | 'failed' | null>(null)
  const [documentRevision, setDocumentRevision] = useState(0)
  const [documentSide, setDocumentSide] = useState<'front' | 'back'>('front')
  const active = useRef(false)
  const sending = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  const stage = !jobId ? 'capture' : !job ? 'loading'
    : PROCESSING.includes(job.status) ? 'processing' : REVIEWABLE.includes(job.status) ? 'review' : 'closed'

  // Loads the job and keeps polling while extraction runs, so the review form appears in place.
  useEffect(() => {
    if (!jobId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    api.getOnboardingJob(jobId, { signal: controller.signal }).then((loaded: Job) => {
      setJob(loaded); setLoadError('')
      if (PROCESSING.includes(loaded.status)) timer = setTimeout(() => setPoll(n => n + 1), 3000)
    }).catch((caught: Failure) => {
      if (controller.signal.aborted) return
      setLoadError(caught.status === 403 ? 'This onboarding job belongs to another agent.'
        : caught.status === 404 ? 'This onboarding job no longer exists.'
        : caught.message || 'The onboarding job could not be loaded.')
    })
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, jobId, poll])

  // Once the draft is ready, the form shows the entered and extracted values together.
  const draftReady = stage === 'review' && job ? job.jobId : null
  useEffect(() => {
    if (!draftReady || !job) return
    setValues({ ...Object.fromEntries(ALL_FIELDS.map(key => [key, job.draft[key] ?? ''])), identityType: job.docType })
    setReviewed(false)
    setManual(false)
    setRetry(null)
    setDocumentSide('front')
  }, [draftReady])

  useEffect(() => {
    if (!draftReady) return
    const controller = new AbortController()
    setDocumentView(null)
    api.getDocumentLink(draftReady, { signal: controller.signal, side: documentSide })
      .then((link: { url: string }) => setDocumentView({ url: link.url, image: true }))
      .catch(() => { if (!controller.signal.aborted) setDocumentView('failed') })
    return () => controller.abort()
  }, [api, draftReady, documentRevision, documentSide])

  function failureMessage(failure: Failure, fallback: string) {
    return failure.status === 401 ? 'Sign in again, then retry.'
      : failure.status === 403 ? 'Only the Agent who started this onboarding job can do this.'
      : failure.message || fallback
  }

  // Whether the back of the NRIC goes with this upload (its address replaces the typed one).
  const withBack = (docType: string) => docType === 'NRIC' && backFile !== null
  // The details the document doesn't carry (contact, address, employment), as typed so far.
  const manualFields = (docType: string) => Object.fromEntries(ALL_FIELDS
    .filter(key => !IDENTITY_FIELDS.includes(key) && key !== 'identityType' && !(withBack(docType) && BACK_FIELDS.includes(key)))
    .map(key => [key, values[key].trim()]).filter(([, value]) => value))

  /**
   * Starts a job with those details and PUTs the file(s) straight to S3; returns the new job's ID.
   * The back goes first: the front's upload is what starts extraction.
   */
  async function upload(docType: string, chosen: File | null) {
    api.checkDocumentFile(chosen)
    const includeBack = withBack(docType)
    if (includeBack) api.checkDocumentFile(backFile)
    const created = await api.startOnboardingJob({ docType, manualFields: manualFields(docType), includeBack })
    if (includeBack) await api.uploadDocument(created.backUploadUrl, backFile)
    await api.uploadDocument(created.uploadUrl, chosen)
    return created.jobId as string
  }

  async function startJob(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current) return
    sending.current = true
    setBusy(true); setError('')
    try {
      const created = await upload(values.identityType, file)
      if (active.current) setJobId(created)
    } catch (caught) {
      if (active.current) setError(failureMessage(caught as Failure, 'The document could not be uploaded. Try again.'))
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  // Retry after a low score: a job takes only one upload, so the new photo goes to a
  // new job with the same details, and this one is discarded with the reason.
  async function retryWithNewPhoto() {
    if (sending.current || !job || !retry) return
    sending.current = true
    setBusy(true); setError('')
    try {
      const created = await upload(retry.docType, retry.file)
      setFile(retry.file)
      try { await api.discardOnboardingJob(job.jobId, 'Retried with a new photo') }
      catch { /* The new job is what matters; the old one can still be discarded from its page. */ }
      if (!active.current) return
      setJob(null); setRetry(null); setManual(false); setReviewed(false); setDetails([])
      setJobId(created)
    } catch (caught) {
      if (active.current) setError(failureMessage(caught as Failure, 'The new photo could not be uploaded. Try again.'))
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  // Reads the document again; the job's new updatedAt clears the stuck flag on the next load.
  async function retryExtraction() {
    if (sending.current || !job) return
    sending.current = true
    setBusy(true); setError('')
    try {
      await api.retryOnboardingExtraction(job.jobId)
      if (active.current) setPoll(n => n + 1)
    } catch (caught) {
      if (active.current) setError(failureMessage(caught as Failure, 'Extraction could not be restarted. Try again.'))
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  // Review: the agent's submit is the verification; the client is created only now.
  async function confirm(event: React.FormEvent) {
    event.preventDefault()
    if (sending.current || !job) return
    sending.current = true
    setBusy(true); setError(''); setDetails([])
    try {
      const fields = Object.fromEntries(ALL_FIELDS.filter(key => key !== 'identityType').map(key => [key, values[key].trim()]))
      const confirmed = await api.confirmOnboardingJob(job.jobId, fields)
      if (active.current) onConfirmed(confirmed.clientId)
    } catch (caught) {
      const failure = caught as Failure
      if (!active.current) return
      setDetails(failure.details || [])
      setError(failure.code === 'DEPENDENCY_UNAVAILABLE'
        ? 'Client creation could not be confirmed. Confirm again: a retry never creates a second client.'
        : failureMessage(failure, 'The client could not be created. Check the details and try again.'))
    } finally {
      sending.current = false
      if (active.current) setBusy(false)
    }
  }

  const onChange = (key: string, value: string) => {
    setValues(previous => ({ ...previous, [key]: value }))
    setReviewed(false)
    if (key === 'identityType') { setFile(null); setBackFile(null) }
  }
  const extracted = job?.extractedFields ?? {}
  const confidence = (key: string) => extracted[sourceField(key, values.identityType)]
  const READ_FIELDS = [...IDENTITY_FIELDS, ...BACK_FIELDS]
  const hints = Object.fromEntries(READ_FIELDS.flatMap(key => {
    const read = confidence(key)
    return read?.value != null ? [[key, `${Math.round(read.confidence)}% confidence`]] : []
  }))
  const checkFirst = READ_FIELDS.filter(key => {
    const read = confidence(key)
    return read?.value != null && read.confidence < CHECK_BELOW && values[key] === read.value
  }).map(key => LABELS[key])
  const canDiscard = job && !['Confirmed', 'Discarded'].includes(job.status)
  const lowScore = job?.status === 'ManualReview'
  const stuck = isJobStuck(job)
  const errorBox = error && <div role="alert" className="text-sm text-danger border border-danger/40 p-3">{error}</div>

  return <Panel title={manual ? 'New client · Manual entry' : 'New client · AI-assisted onboarding'} right={<Button size="sm" disabled={busy} onClick={onBack}>Back to clients</Button>}>
    {stage === 'capture' && <form onSubmit={startJob} className="p-4 sm:p-6 space-y-6">
      {onChangeMethod && <button type="button" disabled={busy} onClick={onChangeMethod} className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim hover:text-fg cursor-pointer">← Change method</button>}
      <p className="text-sm text-fg-dim">Assigned Agent: <span className="text-fg">{agent.name}</span>. Enter the client’s contact, employment and income details and upload their identity document. The {values.identityType === 'NRIC' ? 'NRIC' : 'passport'}’s {EXTRACTS[values.identityType as 'NRIC' | 'Passport']}{withBack(values.identityType) ? ', and the address on the back,' : ''} are read automatically, and you review everything before the client is created. Fields marked * are required.</p>
      <fieldset disabled={busy} className="space-y-6">
        <ClientFields values={values} details={[]} omit={backFile && values.identityType === 'NRIC' ? [...IDENTITY_FIELDS, ...BACK_FIELDS] : IDENTITY_FIELDS} onChange={onChange}
          sectionExtra={title => title === 'Identity document' && <div className="sm:col-span-2 grid sm:grid-cols-2 gap-4">
            <div className="space-y-4">
              <DocumentFileField file={file} label={values.identityType === 'NRIC' ? 'Front of NRIC *' : 'Document file *'} onFile={chosen => { setFile(chosen); setError('') }} />
              {file && <ChosenDocumentPreview file={file} title={values.identityType === 'NRIC' ? 'Front of NRIC' : 'Passport'} />}
            </div>
            {values.identityType === 'NRIC' && <div className="space-y-4">
              <div>
                <DocumentFileField file={backFile} label="Back of NRIC (optional)" onFile={chosen => { setBackFile(chosen); setError('') }} />
                <p className="text-xs text-fg-dim mt-1">{backFile
                  ? <>The address and postal code are read from the back. <button type="button" className="text-signal hover:underline cursor-pointer" onClick={() => setBackFile(null)}>Remove</button></>
                  : 'Add it to have the address read too, instead of typing it.'}</p>
              </div>
              {backFile && <ChosenDocumentPreview file={backFile} title="Back of NRIC" />}
            </div>}
          </div>} />
      </fieldset>
      {errorBox}
      <div className="flex justify-end gap-3">
        <Button type="button" disabled={busy} onClick={onBack}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy}>{busy ? 'Uploading…' : 'Upload & extract'}</Button>
      </div>
    </form>}

    {stage === 'loading' && !loadError && <p role="status" className="p-6 text-sm text-fg-dim">Loading onboarding job…</p>}
    {loadError && <div role="alert" className="p-5 space-y-3"><p className="text-sm text-danger">{loadError}</p><Button onClick={() => setPoll(n => n + 1)}>Retry</Button></div>}

    {stage === 'processing' && job && <div className="p-4 sm:p-6 space-y-6">
      <div role="status" className="border border-line p-3 text-sm space-y-2">
        <div className="flex items-center gap-3"><Badge tone={jobTone(job, stuck)} dot>{jobLabel(job, stuck)}</Badge><span className="text-fg-dim">{job.docType}{file ? ` · ${file.name}` : ''}{job.hasBack ? ' · with back' : ''}</span></div>
        {stuck ? <>
          <p>Extraction hasn’t finished, so this job may be stuck. It usually takes a few seconds.</p>
          <p className="text-fg-dim">You can try reading the document again, or enter the client manually with the details you typed. If you go manual, you upload the document again on the form, and this job only closes once the client is created.</p>
        </> : <>
          <p>Reading the document. The details will appear here when it’s done, usually within a few seconds.</p>
          <p className="text-fg-dim">You can go back to the client list: extraction carries on, and the job waits under Onboarding Jobs.</p>
        </>}
      </div>
      {errorBox}
      <div className="flex flex-wrap justify-end gap-3">
        <Button type="button" variant="danger" disabled={busy} onClick={() => setDiscarding(true)}>Discard job</Button>
        <Button type="button" disabled={busy} onClick={onBack}>Back to clients</Button>
        {stuck && onSwitchToManual && <Button type="button" disabled={busy} onClick={() => onSwitchToManual(manualValuesFromJob(job), job.jobId)}>Enter manually instead</Button>}
        {stuck && <Button type="button" variant="primary" disabled={busy} onClick={retryExtraction}>{busy ? 'Restarting…' : 'Retry extraction'}</Button>}
      </div>
    </div>}

    {stage === 'closed' && job && <p role="status" className="p-6 text-sm text-fg-dim">
      {job.status === 'Confirmed' ? 'This onboarding job is already confirmed.' : 'This onboarding job was discarded.'}
    </p>}

    {stage === 'review' && job && <form onSubmit={confirm} className="p-4 sm:p-6 space-y-6">
      {manual
        ? <p className="text-sm border border-line p-3">Manual entry: fill in or correct every field from the identity document below. The uploaded document stays attached to the client.</p>
        : <div className={`border p-3 text-sm space-y-2 ${lowScore ? 'border-amber/40' : 'border-signal/40'}`}>
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={onboardingTone(job.status)} dot>{ONBOARDING_STATUS_LABEL[job.status]}</Badge>
            {job.overallConfidence !== null && <span className="font-mono text-xs text-fg-dim">{job.overallConfidence.toFixed(1)}% overall confidence</span>}
          </div>
          {job.extractionError
            ? <p>The document could not be read automatically.</p>
            : lowScore && <p>Extraction confidence is too low to rely on.</p>}
          {checkFirst.length > 0 && <p className="text-amber">Check these first: {checkFirst.join(', ')}.</p>}
          {lowScore && !retry && <div className="flex flex-wrap gap-2 pt-1">
            <Button type="button" size="sm" variant="primary" disabled={busy} onClick={() => setRetry({ docType: job.docType, file: null })}>Retry with another photo</Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => setManual(true)}>Enter manually instead</Button>
          </div>}
          {lowScore && retry && <div className="border-t border-line pt-3 space-y-3">
            <p className="text-fg-dim">Upload the same document again, or a clearer photo: flat, well lit, the whole {retry.docType === 'NRIC' ? 'front of the card' : 'photo page, including the two lines of text at the bottom'} in view. The details you entered are kept.</p>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Document type *">
                <Select value={retry.docType} onChange={event => setRetry(previous => previous && { ...previous, docType: event.target.value })}>
                  <option value="NRIC">NRIC</option><option value="Passport">Passport</option>
                </Select>
              </Field>
              <DocumentFileField file={retry.file} onFile={chosen => { setRetry(previous => previous && { ...previous, file: chosen }); setError('') }} />
            </div>
            {retry.file && <ChosenDocumentPreview file={retry.file} title="New document" />}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="primary" disabled={busy || !retry.file} onClick={retryWithNewPhoto}>{busy ? 'Uploading…' : 'Upload & extract again'}</Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => setRetry(null)}>Cancel</Button>
            </div>
          </div>}
        </div>}
      <DocumentPreview url={documentView && documentView !== 'failed' ? documentView.url : undefined}
        toolbar={job.hasBack && <span role="group" aria-label="Side" className="flex gap-1 normal-case tracking-normal text-[11px]">
          {(['front', 'back'] as const).map(side => <button key={side} type="button" aria-pressed={documentSide === side}
            className={`px-2 py-0.5 border cursor-pointer ${documentSide === side ? 'border-signal text-signal' : 'border-line text-fg-dim hover:text-fg'}`}
            onClick={() => setDocumentSide(side)}>{side === 'front' ? 'Front' : 'Back'}</button>)}
        </span>}>
        {documentView === null && <p role="status" className="text-sm text-fg-dim">Loading document…</p>}
        {documentView === 'failed' && <div className="text-sm text-fg-dim space-y-2 text-center">
          <p>The document couldn’t be shown.</p>
          <Button type="button" size="sm" onClick={() => setDocumentRevision(n => n + 1)}>Try again</Button>
        </div>}
        {documentView && documentView !== 'failed' && (documentView.image
          ? <DocumentImage url={documentView.url} alt={documentSide === 'back' ? 'Back of the uploaded NRIC' : 'Uploaded identity document'}
              onError={() => setDocumentView({ ...documentView, image: false })} />
          // Not an image (a PDF), or the 5-minute link expired: open it in a new tab instead.
          : <p className="text-sm text-fg-dim">This document can’t be previewed here. <a href={documentView.url} target="_blank" rel="noreferrer" className="text-signal hover:underline">Open it in a new tab</a> or <button type="button" className="text-signal hover:underline cursor-pointer" onClick={() => setDocumentRevision(n => n + 1)}>reload</button>.</p>)}
      </DocumentPreview>
      <p className="text-sm text-fg-dim">Assigned Agent: <span className="text-fg">{agent.name}</span>. Review the details against the identity document and correct anything that’s wrong. Fields marked * are required.</p>
      <fieldset disabled={busy} className="space-y-6">
        <ClientFields values={values} details={details} readOnly={['identityType']} hints={manual ? {} : hints} onChange={onChange} />
        <label className="flex gap-3 items-start text-sm"><Checkbox required checked={reviewed} onChange={event => setReviewed(event.target.checked)} />I have reviewed the client details against the identity document and confirm they are correct. This will mark the client as Verified.</label>
      </fieldset>
      {errorBox}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="danger" disabled={busy || !canDiscard} onClick={() => setDiscarding(true)}>Discard job</Button>
        <Button variant="primary" type="submit" disabled={busy || !reviewed}>{busy ? 'Creating…' : 'Create client'}</Button>
      </div>
    </form>}

    {discarding && job && <ReasonDialog title="Discard onboarding job" explanation={DISCARD_MESSAGE} confirmLabel="Discard job"
      notFoundMessage="This onboarding job no longer exists."
      onConfirm={reason => api.discardOnboardingJob(job.jobId, reason)}
      onDone={() => { setDiscarding(false); onBack() }} onClose={() => setDiscarding(false)} />}
  </Panel>
}

type PendingJob = { jobId: string; docType: 'NRIC' | 'Passport'; status: JobStatus; clientName: string | null; overallConfidence: number | null; createdAt?: string; updatedAt?: string }

const LIST_REFRESH_MS = 15000

/** This agent's unfinished jobs: ready for review, still being read, or stuck. */
export function usePendingOnboardingJobs(api: typeof onboardingApi = onboardingApi, revision = 0, enabled = true) {
  const [jobs, setJobs] = useState<PendingJob[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    // Every list read is audited server-side, so only Agents (who see the list) ask.
    if (!enabled) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    api.listPendingJobs({ pageSize: 100, statuses: OUTSTANDING_STATUSES, signal: controller.signal })
      .then((page: { items: PendingJob[] }) => {
        setJobs(page.items); setError(null)
        if (shouldRefreshJobs(page.items)) timer = setTimeout(() => setRefresh(n => n + 1), LIST_REFRESH_MS)
      })
      .catch((caught: Error) => { if (!controller.signal.aborted) setError(caught.message || 'Onboarding jobs could not be loaded.') })
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, revision, enabled, refresh])
  return { jobs, error }
}

export const pendingJobName = (job: PendingJob) => job.clientName || (isJobProcessing(job) ? 'Not read yet' : 'Name not read')
export const jobLabel = (job: { status: JobStatus }, stuck = isJobStuck(job)) => stuck ? 'Possibly stuck' : ONBOARDING_STATUS_LABEL[job.status]
export const jobTone = (job: { status: JobStatus }, stuck = isJobStuck(job)): Tone => stuck ? 'danger' : onboardingTone(job.status)

/**
 * The client list's Onboarding Jobs box: this agent's unfinished jobs, flagged when
 * extraction looks stuck. Hidden when there are none (new jobs start from + New Client).
 */
export function OnboardingJobsSection({ api = onboardingApi, onReview }: { api?: typeof onboardingApi; onReview: (jobId: string) => void }) {
  const [revision, setRevision] = useState(0)
  const [discardJob, setDiscardJob] = useState<PendingJob | null>(null)
  const { jobs, error } = usePendingOnboardingJobs(api, revision)
  if (!error && !jobs?.length) return null
  return <div className="border-b border-line bg-panel-2 px-3 py-3">
    <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint mb-2">Onboarding Jobs</div>
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    <div className="space-y-2">
      {jobs?.map(job => <div key={job.jobId} className="flex justify-between items-center gap-3 border border-line px-3 py-2">
        <p className="text-xs text-fg-dim"><span className="text-fg">{pendingJobName(job)}</span> · {job.docType} · {jobNote(job)}</p>
        <div className="flex shrink-0 items-center gap-2">
          <Badge tone={jobTone(job)} dot>{jobLabel(job)}</Badge>
          <Button size="sm" onClick={() => onReview(job.jobId)}>Open</Button>
          <Button size="sm" variant="danger" onClick={() => setDiscardJob(job)}>Discard</Button>
        </div>
      </div>)}
    </div>
    {discardJob && <ReasonDialog title={`Discard onboarding · ${pendingJobName(discardJob)}`} explanation={DISCARD_MESSAGE} confirmLabel="Discard job"
      notFoundMessage="This onboarding job no longer exists."
      onConfirm={reason => api.discardOnboardingJob(discardJob.jobId, reason)}
      onDone={() => { setDiscardJob(null); setRevision(n => n + 1) }} onClose={() => setDiscardJob(null)} />}
  </div>
}
