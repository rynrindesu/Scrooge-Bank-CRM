import { Button, Panel } from './ui'

export type CreationMethod = 'automated' | 'manual'

const METHODS: { id: CreationMethod; title: string; summary: string; steps: string[] }[] = [
  {
    id: 'automated', title: 'AI-assisted',
    summary: 'Upload the client’s NRIC or passport and their identity details are read for you.',
    steps: ['Enter contact, address and employment details', 'Upload the identity document', 'Check the extracted details, then create the client']
  },
  {
    id: 'manual', title: 'Manual entry',
    summary: 'Type every detail yourself and attach the identity document for the record.',
    steps: ['Enter all client details, including identity', 'Attach the identity document (it is stored, not read)', 'Confirm the details, then create the client']
  }
]

// "+ New Client" starts here: the Agent picks AI-assisted onboarding or manual entry.
// The two are separate processes; each form links back here before anything is submitted.
export function NewClientChoice({ onChoose, onCancel }: { onChoose: (method: CreationMethod) => void; onCancel: () => void }) {
  return <Panel title="New client" right={<Button size="sm" onClick={onCancel}>Back to clients</Button>}>
    <div className="p-4 sm:p-6 space-y-4">
      <p className="text-sm text-fg-dim">How do you want to onboard this client?</p>
      <div className="grid sm:grid-cols-2 gap-4">
        {METHODS.map(method => <button key={method.id} type="button" onClick={() => onChoose(method.id)}
          className="text-left border border-line bg-panel-2 p-4 sm:p-5 space-y-3 hover:border-signal focus-visible:border-signal transition-colors cursor-pointer group">
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-xs uppercase tracking-[0.14em] text-fg group-hover:text-signal">{method.title}</span>
            <span aria-hidden="true" className="text-fg-faint group-hover:text-signal">→</span>
          </div>
          <p className="text-sm text-fg-dim">{method.summary}</p>
          <ol className="text-xs text-fg-faint space-y-1 list-decimal list-inside">
            {method.steps.map(step => <li key={step}>{step}</li>)}
          </ol>
        </button>)}
      </div>
    </div>
  </Panel>
}
