import { useState, useEffect, useCallback } from 'react'
import { StoreProvider, useStore } from './store'
import { Button, Field, Input } from './ui'
import { Dashboard, UsersPage, AdminsPage, ClientsPage, RiskPage, TasksPage, AuditPage, RiskAnalysisIndicator, RiskAnalysisNotification } from './pages'

function useTheme() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('crm-theme') as 'dark' | 'light') ?? 'dark'
  })
  useEffect(() => {
    const root = document.documentElement
    if (theme === 'light') root.setAttribute('data-theme', 'light')
    else root.removeAttribute('data-theme')
    localStorage.setItem('crm-theme', theme)
  }, [theme])
  const toggle = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), [])
  return { theme, toggle }
}

type View = 'dashboard' | 'clients' | 'risk' | 'tasks' | 'users' | 'admins' | 'audit'

const NAV: { id: View; label: string; code: string; roles: ('root_admin' | 'admin' | 'agent')[] }[] = [
  { id: 'dashboard', label: 'Overview', code: '00', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'clients', label: 'Clients & Accounts', code: '02', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'risk', label: 'Churn Risk', code: '04', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'tasks', label: 'Tasks', code: '05', roles: ['agent'] },
  { id: 'users', label: 'Agent Management', code: '01', roles: ['root_admin', 'admin'] },
  { id: 'admins', label: 'Admin Management', code: '03', roles: ['root_admin'] },
  { id: 'audit', label: 'Audit Trail', code: '★', roles: ['root_admin', 'admin'] }, // admin-only; agent actions still log to the shared trail
]

function Login({ theme, toggle }: { theme: 'dark' | 'light'; toggle: () => void }) {
  const { state, login, logAuthFailure } = useStore()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<'creds' | 'mfa'>('creds')
  const [otp, setOtp] = useState('')
  const [err, setErr] = useState('')

  const submitCreds = (e: React.FormEvent) => {
    e.preventDefault()
    const u = state.users.find((x) => x.username === username)
    if (!u) { logAuthFailure(username, 'unknown username'); return setErr('Unknown user or invalid credentials.') }
    if (u.status === 'disabled') { logAuthFailure(username, 'account disabled'); return setErr('Account disabled. Contact your administrator.') }
    if (u.status === 'pending_setup') return setErr('Account setup is not complete. Check your setup invitation.')
    setErr('')
    setStep('mfa')
  }
  const submitMfa = (e: React.FormEvent) => {
    e.preventDefault()
    if (otp.length < 6) { logAuthFailure(username, 'incomplete MFA code'); return setErr('Enter the 6-digit code from your authenticator.') }
    if (!login(username)) setErr('Authentication failed.')
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      {/* Left: brand / ops framing */}
      <div className="relative hidden lg:flex flex-col justify-between p-10 bg-panel border-r border-line overflow-hidden">
        <div className="absolute inset-0 opacity-[0.04] pointer-events-none" style={{ backgroundImage: 'linear-gradient(var(--color-fg) 1px, transparent 1px), linear-gradient(90deg, var(--color-fg) 1px, transparent 1px)', backgroundSize: '28px 28px' }} />
        <div className="relative font-mono text-[11px] tracking-[0.2em] uppercase text-fg-dim flex items-center gap-2">
          <span className="w-2 h-2 bg-signal" /> Scrooge Global Bank
        </div>
        <div className="relative">
          <h1 className="font-mono text-4xl font-bold leading-tight text-fg">CLIENT RELATIONSHIP<br />MANAGEMENT<br /><span className="text-signal">PLATFORM</span></h1>
        </div>
        <div className="relative flex items-center justify-end">
          <ThemeToggle theme={theme} toggle={toggle} />
        </div>
      </div>

      {/* Right: auth */}
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm">
          <div className="lg:hidden font-mono text-[11px] tracking-[0.2em] uppercase text-fg-dim mb-8 flex items-center gap-2"><span className="w-2 h-2 bg-signal" /> Scrooge Global Bank</div>
          <h2 className="font-mono text-lg text-fg mb-1">{step === 'creds' ? 'Sign in' : 'Verify identity'}</h2>
          <p className="font-mono text-[11px] text-fg-faint mb-6">{step === 'creds' ? 'Authenticate to the CRM console.' : 'Multi-factor authentication required.'}</p>

          {step === 'creds' ? (
            <form className="space-y-4" onSubmit={submitCreds}>
              <Field label="Username"><Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus placeholder="root" /></Field>
              <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" /></Field>
              {err && <div className="font-mono text-[11px] text-danger border border-danger/40 bg-danger-dim/40 px-3 py-2">{err}</div>}
              <Button variant="primary" type="submit" className="w-full">Continue →</Button>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={submitMfa}>
              <Field label="Authenticator Code"><Input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} autoFocus inputMode="numeric" placeholder="000000" className="tracking-[0.5em] text-center text-lg" /></Field>
              {err && <div className="font-mono text-[11px] text-danger border border-danger/40 bg-danger-dim/40 px-3 py-2">{err}</div>}
              <Button variant="primary" type="submit" className="w-full">Authenticate</Button>
              <button type="button" onClick={() => { setStep('creds'); setErr('') }} className="w-full font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint hover:text-fg cursor-pointer">← back</button>
            </form>
          )}

          <div className="mt-8 border-t border-line pt-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint mb-2">Demo accounts · any password</div>
            <div className="grid grid-cols-2 gap-1.5">
              {[['root', 'root admin'], ['j.wong', 'admin'], ['p.menon', 'agent'], ['m.tan', 'agent']].map(([un, role]) => (
                <button key={un} onClick={() => { setUsername(un); setStep('creds'); setErr('') }} className="text-left border border-line px-2.5 py-1.5 hover:border-signal transition-colors cursor-pointer">
                  <div className="font-mono text-[11px] text-fg">@{un}</div>
                  <div className="font-mono text-[10px] text-fg-faint">{role}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="mt-6 lg:hidden flex justify-end">
            <ThemeToggle theme={theme} toggle={toggle} />
          </div>
        </div>
      </div>
    </div>
  )
}

function ThemeToggle({ theme, toggle }: { theme: 'dark' | 'light'; toggle: () => void }) {
  return (
    <button
      onClick={toggle}
      title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
      className="flex items-center gap-1.5 border border-line px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-fg-dim hover:text-fg hover:border-signal transition-colors cursor-pointer"
    >
      {theme === 'dark' ? (
        <><span>○</span><span>Light</span></>
      ) : (
        <><span>●</span><span>Dark</span></>
      )}
    </button>
  )
}

function Console({ theme, toggle }: { theme: 'dark' | 'light'; toggle: () => void }) {
  const { currentUser, logout } = useStore()
  const [view, setView] = useState<View>('dashboard')
  const [clientTarget, setClientTarget] = useState<{ clientId: string; from: 'risk' | 'tasks'; interactionId?: string } | null>(null)
  const [riskAgentTarget, setRiskAgentTarget] = useState<string | null>(null)
  const [riskFocusTarget, setRiskFocusTarget] = useState<string | null>(null)
  const viewChurnDetails = (clientId: string) => { setRiskFocusTarget(clientId); setView('risk') }
  const [taskSourceTarget, setTaskSourceTarget] = useState<'system' | null>(null)
  const [onboardingJobTarget, setOnboardingJobTarget] = useState<string | null>(null)
  const isAgent = currentUser!.role === 'agent'
  const nav = NAV.filter((n) => n.roles.includes(currentUser!.role))
  const go = (v: string) => setView(v as View)

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top bar */}
      <header className="relative z-[60] flex items-center justify-between h-14 px-4 sm:px-6 border-b border-line bg-panel shrink-0">
        <div className="flex items-center gap-3">
          <span className="w-2 h-2 bg-signal" />
          <span className="font-mono text-[12px] tracking-[0.18em] uppercase text-fg">Scrooge CRM</span>
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle theme={theme} toggle={toggle} />
          <div className="text-right hidden sm:block flex flex-col items-end justify-center gap-0.5">
            <div className="font-mono text-[11px] text-fg leading-none">{currentUser!.name}</div>
            <div className="flex items-center justify-end gap-1.5 mt-0.5">
              <span className={`font-mono text-[8px] uppercase tracking-[0.12em] px-1 py-px border ${currentUser!.role === 'root_admin' ? 'text-amber-400 border-amber-400/40 bg-amber-400/8' : currentUser!.role === 'admin' ? 'text-signal border-signal/40 bg-signal/8' : 'text-sky-400 border-sky-400/40 bg-sky-400/8'}`}>{currentUser!.role.replace('_', ' ')}</span>
              <span className="font-mono text-[9px] text-fg-faint">{currentUser!.id}</span>
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={logout}>Sign out</Button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Sidebar */}
        <nav className="hidden md:flex flex-col w-60 border-r border-line bg-panel shrink-0 py-3">
          {nav.map((n) => (
            <button key={n.id} onClick={() => setView(n.id)} className={`flex items-center gap-3 px-5 h-11 text-left transition-colors cursor-pointer border-l-2 ${view === n.id ? 'border-l-signal bg-panel-2 text-fg' : 'border-l-transparent text-fg-dim hover:text-fg hover:bg-panel-2'}`}>
              <span className="font-mono text-[12px] tracking-[0.06em]">{n.label}</span>
            </button>
          ))}
        </nav>

        {/* Mobile nav */}
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 flex overflow-x-auto border-t border-line bg-panel">
          {nav.map((n) => (
            <button key={n.id} onClick={() => setView(n.id)} className={`flex-1 min-w-[72px] py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] cursor-pointer ${view === n.id ? 'text-signal' : 'text-fg-faint'}`}>{n.label.split(' ')[0]}</button>
          ))}
        </nav>

        {/* Main */}
        <main className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 pb-20 md:pb-6">
          {view !== 'risk' && <div className="mb-5">
            <h1 className="font-mono text-[13px] uppercase tracking-[0.16em] text-fg-dim">{nav.find((n) => n.id === view)?.label ?? 'Overview'}</h1>
          </div>}
          {view === 'dashboard' && <Dashboard go={go} onReviewJob={(jobId) => { setOnboardingJobTarget(jobId); setView('clients') }} />}
          {view === 'clients' && <ClientsPage initialClientId={clientTarget?.clientId ?? null} initialReturn={clientTarget?.from} initialInteractionId={clientTarget?.interactionId ?? null} initialJobId={onboardingJobTarget} onInitialClientConsumed={() => { setClientTarget(null); setOnboardingJobTarget(null) }} onReturn={(to) => setView(to)} onViewChurnDetails={viewChurnDetails} />}
          {view === 'risk' && <RiskPage initialAgentId={riskAgentTarget} onInitialAgentConsumed={() => setRiskAgentTarget(null)} focusClientId={riskFocusTarget} onFocusConsumed={() => setRiskFocusTarget(null)} onViewClient={(clientId) => { setClientTarget({ clientId, from: 'risk' }); setView('clients') }} />}
          {view === 'tasks' && <TasksPage initialSource={taskSourceTarget} onInitialSourceConsumed={() => setTaskSourceTarget(null)} onViewInteraction={(clientId, interactionId) => { setClientTarget({ clientId, from: 'tasks', interactionId }); setView('clients') }} onViewChurnRisk={(clientId) => { setRiskFocusTarget(clientId); setView('risk') }} />}
          {view === 'users' && <UsersPage onViewAllRisk={(agentId) => { setRiskAgentTarget(agentId); setView('risk') }} onViewChurnDetails={viewChurnDetails} />}
          {view === 'admins' && <AdminsPage />}
          {view === 'audit' && !isAgent && <AuditPage />}
        </main>
      </div>

      {/* Background churn-risk analysis: progress on every page, then a non-blocking completion notice */}
      <RiskAnalysisIndicator />
      <RiskAnalysisNotification onViewResults={() => setView('risk')} onViewTasks={() => { setTaskSourceTarget('system'); setView('tasks') }} />
    </div>
  )
}

function Gate() {
  const { currentUser } = useStore()
  const { theme, toggle } = useTheme()
  return currentUser ? <Console theme={theme} toggle={toggle} /> : <Login theme={theme} toggle={toggle} />
}

export default function App() {
  return (
    <StoreProvider>
      <Gate />
    </StoreProvider>
  )
}
