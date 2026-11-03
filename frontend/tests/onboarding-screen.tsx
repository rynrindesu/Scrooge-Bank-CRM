// Manual browser checks of automated onboarding (Feature 6) with synthetic fixtures.
// No login, no real tokens and no network requests; no production entry point imports this.
// Pick a scenario with ?scenario=capture | processing | stuck | review | manual-review | rejected | list
// manual-review shows Retry with another photo (the retried job then comes back ready) and Enter manually instead.
import React, { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AutomatedOnboarding, OnboardingJobsSection } from '../src/AutomatedOnboarding'
import * as realApi from '../src/api/onboarding.js'
import styles from '../src/index.css?inline'
// A specimen (not a real ID), shown as the job's uploaded document.
import specimenUrl from '../../documents-service/lambdas/extraction/fixtures/images/nric-specimen-front.png?url'

// Keep preview checks independent of external font/CDN availability.
const offlineStyles = styles.replace(/@import\s+url\([^)]*\);/g, '')
const scenario = new URLSearchParams(location.search).get('scenario') || 'capture'
const JOB_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const field = (value: string, confidence: number) => ({ value, confidence })
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString()

// What the agent typed on the capture step (scenario=capture); other scenarios use sample values.
let entered: Record<string, string> | null = null

function job(status: string) {
  const low = status === 'ManualReview'
  const extractedFields = {
    fullName: field('TAN WEI MING', low ? 71.2 : 99.1), firstName: field('WEI MING', low ? 71.2 : 99.1), lastName: field('TAN', low ? 71.2 : 99.1),
    idNumber: field('S1234567D', 98.4), dateOfBirth: field('1990-01-02', low ? 64.0 : 97.6), gender: field('Male', 99.8), countryOfBirth: field('SINGAPORE', 95.3),
  }
  const manualFields = { phoneNumber: '+6591234567', email: 'tan.wei.ming@example.test', address: '1 Example Road, #01-01', city: 'Singapore', state: 'Singapore',
    country: 'Singapore', postalCode: '123456', employmentStatus: 'Employed', occupation: 'Operations Manager', employerName: 'Example Pte Ltd',
    sourceOfIncome: 'Salary', annualIncomeBracket: 'SGD 50,000–74,999' }
  const ready = ['ManualReview', 'ExtractionReady'].includes(status)
  return {
    jobId: JOB_ID, docType: 'NRIC', status, overallConfidence: ready ? (low ? 76.4 : 96.0) : null, extractionError: null, clientId: null,
    manualFields: entered ?? manualFields, extractedFields: ready ? extractedFields : null,
    draft: { ...(entered ?? manualFields), ...(ready ? { fullName: 'TAN WEI MING', firstName: 'WEI MING', lastName: 'TAN', identityNumber: 'S1234567D', dateOfBirth: '1990-01-02', gender: 'Male', countryOfBirth: 'SINGAPORE' } : {}) },
  }
}

function Fixture() {
  const [calls, setCalls] = useState<string[]>([])
  const [open, setOpen] = useState(scenario !== 'list')
  const log = (call: string) => setCalls(previous => [...previous, call])
  const api = useMemo(() => {
    let polls = 0
    let retried = false
    let restarted = false
    return {
      ...realApi,
      async startOnboardingJob(input: any) { entered = input.manualFields; log(`START ${input.docType} manual=${Object.keys(input.manualFields).length}`); await delay(300); return { jobId: crypto.randomUUID(), uploadUrl: 'about:blank', ...(input.includeBack ? { backUploadUrl: 'about:blank' } : {}) } },
      async uploadDocument() { log('PUT document'); await delay(500) },
      async getOnboardingJob() {
        log('GET job')
        if (scenario === 'capture') return job(++polls < 3 ? 'ExtractionPending' : 'ExtractionReady')
        if (scenario === 'processing') return job('ExtractionPending')
        if (scenario === 'stuck') return { ...job('Open'), updatedAt: minutesAgo(restarted ? 0 : 30) }
        return job(scenario === 'manual-review' && !retried ? 'ManualReview' : 'ExtractionReady')
      },
      async confirmOnboardingJob(_jobId: string, fields: any) {
        log(`CONFIRM ${Object.keys(fields).length} fields`); await delay(400)
        if (scenario === 'rejected') throw Object.assign(new Error('A client already uses this email address or phone number.'), { status: 409, code: 'DUPLICATE', details: [] })
        return { ...job('Confirmed'), status: 'Confirmed', clientId: 'cccccccc-cccc-4ccc-8ccc-000000000001' }
      },
      async discardOnboardingJob(_jobId: string, reason: string) { log(`DISCARD ${reason}`); await delay(300); retried = true; return { ...job('Discarded'), status: 'Discarded' } },
      async retryOnboardingExtraction() { log('RETRY EXTRACTION'); await delay(200); restarted = true; return { status: 'queued' } },
      async getDocumentLink() { log('GET document link'); await delay(200); return { url: specimenUrl, expiresAt: new Date(Date.now() + 300000).toISOString() } },
      async listPendingJobs() {
        return { items: [
          { jobId: 'j1', docType: 'Passport', status: 'ManualReview', clientName: 'Arjun Nair', overallConfidence: 74.0 },
          { jobId: 'j2', docType: 'Passport', status: 'ExtractionReady', clientName: 'Mei Ling Goh', overallConfidence: 96.2 },
          { jobId: 'j3', docType: 'NRIC', status: 'ExtractionPending', clientName: null, overallConfidence: null, createdAt: minutesAgo(1), updatedAt: minutesAgo(1) },
          { jobId: 'j4', docType: 'NRIC', status: 'Open', clientName: null, overallConfidence: null, createdAt: minutesAgo(30), updatedAt: minutesAgo(30) },
        ], page: 1, pageSize: 100, totalItems: 4 }
      },
    } as typeof realApi
  }, [])
  const resumed = ['capture'].includes(scenario) ? null : JOB_ID
  return <>
    <style>{offlineStyles}</style>
    <div className="min-h-screen bg-ink text-fg p-4 space-y-4">
      <div className="border border-amber/40 p-2 font-mono text-[10px] text-amber space-y-1">
        <div>Synthetic fixture · scenario: {scenario} · calls: {calls.join(' → ') || 'none'}</div>
        <div>Extraction is simulated: the uploaded file is not read, and the identity fields are always the sample person TAN WEI MING. The details you type are kept. For real extraction run: bash ~/idt-onboarding.sh smoke</div>
      </div>
      {!open && <div className="border border-line bg-panel"><OnboardingJobsSection api={api} onReview={() => setOpen(true)} /></div>}
      {open && <AutomatedOnboarding agent={{ id: 'agent-1', name: 'Example Agent' }} jobId={resumed} api={api} onBack={() => setOpen(false)}
        onConfirmed={id => { log(`DONE ${id}`); setOpen(false) }} onChangeMethod={() => log('CHANGE METHOD')} onSwitchToManual={(values, stuckJob) => log(`MANUAL ${Object.keys(values).length} values, job ${stuckJob} left open`)} />}
    </div>
  </>
}

createRoot(document.getElementById('root')!).render(<Fixture />)
