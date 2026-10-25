// Offline screen fixture, served by Vite only. No login bypass or backend calls.
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RiskDirectory } from '../src/RiskPage'
import * as scoringApi from '../src/api/scoring.js'
import * as clientsApi from '../src/api/clients.js'
import styles from '../src/index.css?inline'

const agentId = '11111111-1111-4111-8111-111111111111'
const clients = ['Alex Example', 'Taylor Example', 'Jordan Example'].map((fullName, i) => ({
  clientId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`, fullName,
  assignedAgentId: i === 1 ? '22222222-2222-4222-8222-222222222222' : agentId, status: 'Active',
}))
const original = clients.slice(0, 2).map((client, i) => ({
  clientId: client.clientId, assignedAgentId: client.assignedAgentId,
  riskScore: i ? null : 0.86, riskLevel: i ? 'Unscored' : 'High', basedOnAccountCount: i ? 0 : 2,
  reasons: i ? null : ['Declining transaction frequency', 'Balance trend negative for three months'],
  suggestedActions: i ? null : ['Discuss recent account activity with client'],
  modelVersion: 'fixture-v1', calculatedAt: '2026-10-24T00:00:00Z',
}))
const offlineStyles = styles.replace(/@import\s+url\([^)]*\);/g, '')

function Fixture() {
  const [role, setRole] = useState('admin')
  const [scenario, setScenario] = useState('normal')
  const [version, setVersion] = useState(0)
  const [calls, setCalls] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const dependencies = useMemo(() => {
    let scores = original.map(scoringApi.mapScore)
    function record(name: string) { setCalls(previous => [...previous, name]) }
    function page(items: unknown[], options: { page?: number; pageSize?: number }) {
      const page = options.page ?? 1
      const pageSize = options.pageSize ?? 100
      return { items: items.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalItems: items.length }
    }
    async function readScores(options = {}) {
      record('READ scores')
      if (scenario === 'read failure') throw new Error('Synthetic score service unavailable')
      return page(scores, options)
    }
    async function queue(id?: string) {
      record(id ? `QUEUE one ${id}` : 'QUEUE all active clients')
      if (scenario === 'queue failure') throw Object.assign(new Error('Synthetic queue unavailable'), { status: 503 })
      if (scenario !== 'waiting') scores = clients.filter(client => !id || client.clientId === id).map(client => ({
        ...scoringApi.mapScore(original[0]), clientId: client.clientId, assignedAgentId: client.assignedAgentId,
        calculatedAt: new Date().toISOString(),
      })).concat(id ? scores.filter(score => score.clientId !== id) : [])
      return { status: 'queued' }
    }
    return {
      api: { ...scoringApi, listAdminScores: readScores, listAgentScores: async (_id: string, options = {}) => {
        record('READ own scores'); return page(scores.filter(score => score.assignedAgentId === agentId), options)
      }, getClientScore: async (id: string) => {
        record(`READ one ${id}`)
        const score = scores.find(score => score.clientId === id)
        if (!score) throw Object.assign(new Error('No saved score'), { status: 404 })
        return score
      }, recalculateAll: () => queue(), recalculateClient: (id: string) => queue(id) },
      clientApi: { ...clientsApi, listAdminClients: async (options = {}) => {
        record('READ all clients'); return page(clients, options)
      }, listClients: async (options = {}) => {
        record('READ own clients'); return page(clients.filter(client => client.assignedAgentId === agentId), options)
      } },
    }
  }, [scenario, version, role])

  function reset() { setCalls([]); setSelected(''); setVersion(value => value + 1) }
  return <div className="min-h-screen bg-ink text-fg">
    <style>{offlineStyles}</style>
    <div className="border-b border-amber p-3 text-xs space-y-2">
      <p>SCREEN TEST · Synthetic fixtures only · No backend or AWS calls</p>
      <label>Role <select aria-label="Role" className="bg-panel border border-line" value={role} onChange={event => { setRole(event.target.value); reset() }}>
        {['admin', 'root_admin', 'agent'].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label className="ml-4">Scenario <select aria-label="Scenario" className="bg-panel border border-line" value={scenario} onChange={event => { setScenario(event.target.value); reset() }}>
        {['normal', 'waiting', 'read failure', 'queue failure'].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <button className="ml-4 underline" onClick={reset}>Reset</button>
      <output className="block break-all" aria-label="Request trace">{calls.join(' | ')}</output>
      <output className="block" aria-label="Selected client">{selected}</output>
    </div>
    <main className="p-4 sm:p-6"><RiskDirectory key={`${role}:${scenario}:${version}`} actor={{ id: agentId, role }} {...dependencies} onViewClient={setSelected} /></main>
  </div>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
