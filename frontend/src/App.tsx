import { useState, useEffect, useCallback } from 'react'
import { StoreProvider, useStore } from './store'
import { Button } from './ui'
import { MyProfilePage } from './MyProfilePage.jsx'
import { IngestionRunNotice } from './IngestionRunNotice'
import { Dashboard, UsersPage, AdminsPage, ClientsPage, RiskPage, TasksPage, AuditPage, RiskAnalysisIndicator, RiskAnalysisNotification } from './pages'
import { AdminInteractionsPage } from './AdminInteractionsPage'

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

type View = 'dashboard' | 'clients' | 'risk' | 'tasks' | 'users' | 'admins' | 'interactions' | 'audit' | 'profile'

function getClientRouteId() {
  const match = window.location.pathname.match(/^\/clients\/([^/]+)$/)
  return match ? decodeURIComponent(match[1]) : null
}

const NAV: { id: View; label: string; code: string; roles: ('root_admin' | 'admin' | 'agent')[] }[] = [
  { id: 'dashboard', label: 'Overview', code: '00', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'clients', label: 'Clients & Accounts', code: '02', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'risk', label: 'Churn Risk', code: '04', roles: ['root_admin', 'admin', 'agent'] },
  { id: 'tasks', label: 'Tasks', code: '05', roles: ['agent'] },
  { id: 'users', label: 'Agent Management', code: '01', roles: ['root_admin', 'admin'] },
  { id: 'admins', label: 'Admin Management', code: '03', roles: ['root_admin'] },
  { id: 'interactions', label: 'Interactions', code: '07', roles: ['root_admin', 'admin'] },
  { id: 'audit', label: 'Audit Trail', code: '★', roles: ['root_admin', 'admin'] }, // admin-only; agent actions still log to the shared trail
  { id: 'profile', label: 'My Profile', code: '06', roles: ['root_admin', 'admin', 'agent'] },
]

function Login({ theme, toggle, pending = false, error = '', notice = '' }: { theme: 'dark' | 'light'; toggle: () => void; pending?: boolean; error?: string; notice?: string }) {
  const { login } = useStore()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const startLogin = async () => {
    setBusy(true)
    setErr('')
    try {
      if (location.pathname !== '/') sessionStorage.setItem('crm.returnPath', location.pathname)
      await login()
    }
    catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to start sign-in. Please try again.')
      setBusy(false)
    }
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
          <h2 className="font-mono text-lg text-fg mb-1">{pending ? 'Completing sign-in…' : 'Sign in'}</h2>
          <p className="font-mono text-[11px] text-fg-faint mb-6">
            {pending ? 'Verifying your account. Please keep this page open.' : 'Use your account password and authenticator code on the secure sign-in page.'}
          </p>
          {(err || error) && <div role="alert" className="mb-4 font-mono text-[11px] text-danger border border-danger/40 bg-danger-dim/40 px-3 py-2">{err || error}</div>}
          {notice && <div role="status" className="mb-4 text-sm text-signal border border-signal/40 px-3 py-2">{notice}</div>}
          <Button variant="primary" className="w-full" disabled={pending || busy} onClick={startLogin}>
            {pending ? 'Verifying…' : busy ? 'Opening sign-in…' : 'Sign in with Cognito'}
          </Button>
          {(pending || busy) && <p role="status" className="mt-4 text-sm text-fg-dim flex items-center gap-2"><span aria-hidden="true" className="inline-block h-3 w-3 border-2 border-current border-r-transparent rounded-full animate-spin" />Connecting—this may take a moment.</p>}
          {!pending && <p className="mt-4 text-xs text-fg-dim">Forgot your password? Open sign-in, then choose “Forgot your password?” to receive an email recovery code.</p>}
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
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const signOut = async () => {
    setSigningOut(true)
    setLogoutError('')
    try { await logout() }
    catch (e) {
      setLogoutError(e instanceof Error ? e.message : 'Sign-out failed. Please try again.')
      setSigningOut(false)
    }
  }
  const initialClientId = getClientRouteId()
  const [view, setView] = useState<View>(() => initialClientId ? 'clients' : 'dashboard')
  const [clientTarget, setClientTarget] = useState<{ clientId: string; from?: 'risk' | 'tasks'; interactionId?: string } | null>(() => initialClientId ? { clientId: initialClientId } : null)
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
          <Button size="sm" variant="ghost" disabled={signingOut} onClick={signOut}>{signingOut ? 'Signing out…' : 'Sign out'}</Button>
        </div>
      </header>

      {logoutError && <div role="alert" className="px-6 py-3 text-danger">{logoutError}</div>}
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
          {view === 'users' && <UsersPage />}
          {view === 'admins' && <AdminsPage />}
          {view === 'interactions' && !isAgent && <AdminInteractionsPage />}
          {view === 'audit' && !isAgent && <AuditPage />}
          {view === 'profile' && <MyProfilePage />}
        </main>
      </div>

      {/* Background churn-risk analysis: progress on every page, then a non-blocking completion notice */}
      {/* An ingestion run an Admin asked for: progress, then the result, on every page */}
      {!isAgent && <IngestionRunNotice onOpen={() => setView('clients')} />}
      <RiskAnalysisIndicator />
      <RiskAnalysisNotification onViewResults={() => setView('risk')} onViewTasks={() => { setTaskSourceTarget('system'); setView('tasks') }} />
    </div>
  )
}

function Gate() {
  const { currentUser, completeLogin, sessionError, sessionNotice } = useStore()
  const { theme, toggle } = useTheme()
  const [pending, setPending] = useState(() => location.pathname === '/auth/callback')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!pending) return
    let cancelled = false
    completeLogin().then(() => {
      if (!cancelled) {
        const returnPath = sessionStorage.getItem('crm.returnPath') || '/'
        sessionStorage.removeItem('crm.returnPath')
        history.replaceState({}, '', returnPath)
        setPending(false)
      }
    }).catch((e) => {
      if (!cancelled) {
        history.replaceState({}, '', '/')
        setError(e instanceof Error ? e.message : 'Sign-in failed. Please start again.')
        setPending(false)
      }
    })
    return () => { cancelled = true }
  }, [pending, completeLogin])
  return currentUser && !pending
    ? <Console theme={theme} toggle={toggle} />
    : <Login theme={theme} toggle={toggle} pending={pending} error={error || sessionError} notice={sessionNotice} />
}

export default function App() {
  return (
    <StoreProvider>
      <Gate />
    </StoreProvider>
  )
}
