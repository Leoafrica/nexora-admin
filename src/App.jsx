import { useCallback, useEffect, useState } from 'react'
import { configReady, supabase } from './supabase'

const money = (v, c='USD') => { try { return new Intl.NumberFormat('en-US',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(v||0)) } catch { return `${Number(v||0).toFixed(2)} ${c}` } }
const stamp = v => v ? new Date(v).toLocaleString() : '—'
const roles = ['admin','manager','cashier','password_support']

export default function App() {
  const [session,setSession] = useState(null)
  const [email,setEmail] = useState('')
  const [password,setPassword] = useState('')
  const [page,setPage] = useState('overview')
  const [menuOpen,setMenuOpen] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [data,setData] = useState({profiles:[],accounts:[],withdrawals:[],orders:[],tickets:[],staff:[],transactions:[],announcements:[],auditLogs:[]})
  const [announcement,setAnnouncement] = useState({title:'',body:''})

  const load = useCallback(async user => {
    setBusy(true); setError('')
    try {
      const {data: roleRows,error:roleError} = await supabase.from('user_roles').select('role').eq('user_id',user.id)
      if(roleError) throw roleError
      if(!(roleRows||[]).some(x=>x.role==='admin')) {
        await supabase.auth.signOut()
        setSession(null)
        throw new Error('Administrator access is required. This account is not authorised for the admin portal.')
      }
      const results = await Promise.all([
        supabase.from('profiles').select('user_id,full_name,phone,country_code,account_tier,tier3_status,created_at').order('created_at',{ascending:false}).limit(150),
        supabase.from('customer_accounts').select('user_id,account_reference,account_currency,account_status,created_at').order('created_at',{ascending:false}).limit(150),
        supabase.from('withdrawal_requests').select('id,user_id,amount,currency,payout_method,payout_details,status,staff_note,created_at').order('created_at',{ascending:false}).limit(150),
        supabase.from('investment_orders').select('id,user_id,amount,currency,order_type,status,customer_note,created_at').order('created_at',{ascending:false}).limit(150),
        supabase.from('support_tickets').select('id,ticket_number,user_id,subject,message,status,created_at,last_activity_at,expired_at,support_ticket_messages(id,sender_role,message,created_at)').order('created_at',{ascending:false}).limit(150),
        supabase.rpc('admin_list_users'),
        supabase.from('ledger_transactions').select('id,user_id,transaction_type,amount,currency,status,created_at').order('created_at',{ascending:false}).limit(100),
        supabase.from('announcements').select('id,title,body,is_published,published_at,created_at').order('created_at',{ascending:false}).limit(50),
        supabase.from('audit_logs').select('id,actor_user_id,action,target_table,target_id,details,created_at').order('created_at',{ascending:false}).limit(300)
      ])
      for(const r of results) if(r.error) throw r.error
      setData({profiles:results[0].data||[],accounts:results[1].data||[],withdrawals:results[2].data||[],orders:results[3].data||[],tickets:results[4].data||[],staff:results[5].data||[],transactions:results[6].data||[],announcements:results[7].data||[],auditLogs:results[8].data||[]})
    } catch(e) { setError(e.message||'Unable to load administrator workspace.') }
    finally { setBusy(false) }
  },[])

  useEffect(()=>{
    if(!configReady) return
    supabase.auth.getSession().then(({data:{session:current}})=>{ setSession(current); if(current?.user) load(current.user) })
    const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,next)=>{ setSession(next); if(!next) setData({profiles:[],accounts:[],withdrawals:[],orders:[],tickets:[],staff:[],transactions:[],announcements:[]}) })
    return ()=>subscription.unsubscribe()
  },[load])

  // Keep administrator withdrawal records current when finance staff review a request.
  useEffect(()=>{
    if(!session?.user?.id) return
    let active=true
    const syncWithdrawals=async()=>{
      const {data:rows,error:syncError}=await supabase.from('withdrawal_requests').select('id,user_id,amount,currency,payout_method,payout_details,status,staff_note,created_at').order('created_at',{ascending:false}).limit(150)
      if(active&&!syncError) setData(previous=>({...previous,withdrawals:rows||[]}))
    }
    syncWithdrawals()
    const channel=supabase.channel('admin-withdrawal-status-sync').on('postgres_changes',{event:'*',schema:'public',table:'withdrawal_requests'},syncWithdrawals).subscribe()
    const timer=window.setInterval(syncWithdrawals,10000)
    return ()=>{active=false;window.clearInterval(timer);supabase.removeChannel(channel)}
  },[session?.user?.id])

  async function signIn(e) {
    e.preventDefault(); setBusy(true); setError('')
    const {data,error:authError}=await supabase.auth.signInWithPassword({email:email.trim(),password})
    if(authError) { setBusy(false); setError('Sign in failed. Check your email and password.'); return }
    setSession(data.session); await load(data.user)
  }
  async function signOut(){ await supabase.auth.signOut(); setSession(null); setPage('overview') }
  async function refresh(){ if(session?.user) await load(session.user) }
  function flash(msg){ setNotice(msg); window.setTimeout(()=>setNotice(''),3500) }

  async function changeRole(userId,role,enabled) {
    if(!confirm(`${enabled?'Grant':'Remove'} ${role.replaceAll('_',' ')} access for this account?`)) return
    setBusy(true); setError('')
    const {error:e}=await supabase.rpc('admin_set_user_role',{p_user_id:userId,p_role:role,p_enabled:enabled})
    setBusy(false)
    if(e) setError(e.message); else { flash('Access role updated.'); await refresh() }
  }
  async function publishAnnouncement(e) {
    e.preventDefault()
    if(!announcement.title.trim()||!announcement.body.trim()) return
    setBusy(true); setError('')
    const {error:e2}=await supabase.rpc('admin_publish_announcement',{p_title:announcement.title.trim(),p_body:announcement.body.trim()})
    setBusy(false)
    if(e2) setError(e2.message); else { setAnnouncement({title:'',body:''}); flash('Announcement published.'); await refresh() }
  }
  async function updateAccount(userId,status) {
    const action=status==='active'?'approve/reactivate':'close (revoke)'; if(!confirm(`Are you sure you want to ${action} this customer account?`)) return
    setBusy(true); const {error:e}=await supabase.rpc('admin_update_account_status',{p_user_id:userId,p_status:status}); setBusy(false)
    if(e) setError(e.message); else { flash('Account status updated.'); await refresh() }
  }

  if(!configReady) return <div className="setup"><section><div className="mark">N</div><p className="eyebrow">NEXORA CAPITAL</p><h1>Admin workspace setup</h1><p>Add these two GitHub Actions repository secrets to connect the existing Supabase project.</p><code>VITE_SUPABASE_URL</code><code>VITE_SUPABASE_PUBLISHABLE_KEY</code></section></div>
  if(!session) return <div className="login"><div className="login-art"><div className="brand"><span className="mark">N</span><span>NEXORA<small>CAPITAL & INVESTMENTS</small></span></div><div><p className="eyebrow">PRIVATE ADMINISTRATOR ACCESS</p><h1>Control with clarity.</h1><p>A dedicated command workspace for Nexora administration.</p></div><small>ADMIN WORKSPACE · RESTRICTED ACCESS</small></div><div className="login-form"><form onSubmit={signIn}><p className="eyebrow">WELCOME BACK</p><h2>Administrator sign in</h2><p className="muted">Use your existing Nexora administrator account.</p><label>Email address<input type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required /></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></label>{error&&<div className="alert error">{error}</div>}<button className="primary" disabled={busy}>{busy?'Checking access…':'Sign in securely'} <span>→</span></button><p className="hint">Only accounts with the administrator role can enter. Staff roles alone are not sufficient.</p></form></div></div>

  const nav=[['overview','Overview','◫'],['customers','Customers','◎'],['support','Support tickets','✉'],['staff','Staff access','♙'],['withdrawals','Withdrawals','↗'],['investments','Market requests','◇'],['transactions','Ledger activity','⇄'],['announcements','Announcements','✦'],['audit','Activity logs','▤']]
  const profiles=data.profiles
  const name=id=>profiles.find(p=>p.user_id===id)?.full_name||id?.slice(0,8)||'—'
  const stat=(label,value,sub)=> <article className="stat"><span>{label}</span><strong>{value}</strong><small>{sub}</small></article>
  const table=(headers,rows)=> <div className="table-wrap"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.length?rows.map((row,i)=><tr key={i}>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>):<tr><td colSpan={headers.length} className="empty">No records available.</td></tr>}</tbody></table></div>

  return <div className="shell"><aside className={`sidebar ${menuOpen ? "menu-open" : ""}`}><div className="brand"><span className="mark">N</span><span>NEXORA<small>ADMINISTRATOR</small></span></div><p className="side-label">ADMINISTRATION</p><nav>{nav.map(([id,label,icon])=><button key={id} className={page===id?'active':''} onClick={()=>{setPage(id);setMenuOpen(false)}}><span>{icon}</span>{label}</button>)}</nav><div className="side-bottom"><span>● Protected admin session</span><button onClick={signOut}>↗ Sign out</button></div></aside>{menuOpen&&<button className="menu-backdrop" aria-label="Close navigation menu" onClick={()=>setMenuOpen(false)}/>}<main className="main"><header className="topbar"><div className="topbar-heading"><button type="button" className="menu-toggle" aria-label="Open navigation menu" aria-expanded={menuOpen} onClick={()=>setMenuOpen(v=>!v)}><span></span><span></span><span></span></button><div><p className="eyebrow">NEXORA / ADMIN</p><h1>{nav.find(x=>x[0]===page)?.[1] || (page==='profile'?'My profile':'Workspace')}</h1></div></div><div className="top-right"><span className="admin-chip">Administrator</span><button className="refresh" onClick={refresh} disabled={busy}>↻</button><button type="button" className="avatar profile-trigger" title="Open my profile" aria-label="Open my profile" onClick={()=>setPage('profile')}>{(session.user.email||'A')[0].toUpperCase()}</button></div></header><section className="content">{error&&<div className="alert error">{error}<button onClick={()=>setError('')}>×</button></div>}{notice&&<div className="alert success">{notice}</div>}{busy&&<div className="loading">Updating secure workspace…</div>}
  {page==='profile'&&<section className="panel profile-panel"><div className="panel-head"><div><p className="eyebrow">ACCOUNT SETTINGS</p><h3>Administrator profile</h3><p className="muted">Your signed-in administrator account details.</p></div></div><div className="profile-grid"><div className="profile-avatar-large">{(session.user.email||'A')[0].toUpperCase()}</div><div><strong>{session.user.email||'Administrator'}</strong><small>Administrator</small></div><div><span>Email address</span><strong>{session.user.email||'—'}</strong></div><div><span>Account user ID</span><strong className="profile-id">{session.user.id}</strong></div><div><span>Account created</span><strong>{stamp(session.user.created_at)}</strong></div><div><span>Last sign-in</span><strong>{stamp(session.user.last_sign_in_at)}</strong></div></div></section>}
  {page==='overview'&&<><div className="welcome"><div><p className="eyebrow">OPERATIONS OVERVIEW</p><h2>Administrator dashboard</h2><p className="muted">A consolidated view of the Nexora customer and operations records.</p></div><span>{new Date().toLocaleDateString(undefined,{weekday:'long',month:'short',day:'numeric'})}</span></div><div className="stats">{stat('Customer profiles',profiles.length,'Latest 150 records')}{stat('Pending approvals',Array.isArray(data.staff)?data.staff.filter(u=>!(u.roles||[]).some(role=>roles.includes(role))&&u.account_status==='pending').length:0,'Customer accounts awaiting review')}{stat('Staff accounts',Array.isArray(data.staff)?data.staff.filter(u=>(u.roles||[]).some(role=>roles.includes(role))).length:0,'Accounts with assigned roles')}{stat('Withdrawals under review',data.withdrawals.filter(x=>x.status==='under_review').length,'Currently being reviewed')}{stat('Rejected withdrawals',data.withdrawals.filter(x=>x.status==='rejected').length,'Declined requests')}{stat('Approved withdrawals',data.withdrawals.filter(x=>x.status==='approved').length,'Approved requests')}{stat('Market requests',data.orders.length,'Latest 150 requests')}</div><div className="grid-panels"><section className="panel"><div className="panel-head"><div><p className="eyebrow">CUSTOMER ACTIVITY</p><h3>Recent customers</h3></div><button className="link-btn" onClick={()=>setPage('customers')}>View directory →</button></div>{table(['Customer','Account status','Joined'],profiles.slice(0,6).map(p=>[<b>{p.full_name||'Unnamed customer'}</b>,data.accounts.find(a=>a.user_id===p.user_id)?.account_status||'Pending',stamp(p.created_at)]))}</section><section className="panel"><div className="panel-head"><div><p className="eyebrow">RECENT RECORDS</p><h3>Ledger activity</h3></div><button className="link-btn" onClick={()=>setPage('transactions')}>View ledger →</button></div>{table(['Type','Amount','Status'],data.transactions.slice(0,6).map(t=>[t.transaction_type,money(t.amount,t.currency),t.status]))}</section></div><p className="disclaimer">Administrative records reflect the internal Nexora system. Ledger entries and request approvals do not by themselves confirm bank settlement, cash receipt or executed investments.</p></>}
  {page==='customers'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">CLIENT DIRECTORY</p><h3>Customer accounts</h3><p className="muted">Account status changes are internal controls, not payment processing.</p></div></div>{table(['Customer','Email','Phone','Account status','Joined','Admin action'],(Array.isArray(data.staff)?data.staff:[]).filter(u=>!(u.roles||[]).some(role=>roles.includes(role))).map(u=>{const p=profiles.find(x=>x.user_id===u.user_id)||{};const status=u.account_status||'pending';return [u.full_name||p.full_name||'Unnamed customer',u.email||'—',[p.country_code,p.phone].filter(Boolean).join(' ')||'—',<span className={`status-pill status-${status}`}>{status.replaceAll('_',' ')}</span>,stamp(u.joined_at||p.created_at),<div className="account-actions">{status!=='active'&&<button className="approve-btn" disabled={busy||!u.account_status} title={!u.account_status?'No customer account record exists yet':''} onClick={()=>updateAccount(u.user_id,'active')}>Approve</button>}{status!=='closed'&&<button className="revoke-btn" disabled={busy||!u.account_status} title={!u.account_status?'No customer account record exists yet':''} onClick={()=>updateAccount(u.user_id,'closed')}>Revoke</button>}{status==='closed'&&<button className="approve-btn" disabled={busy} onClick={()=>updateAccount(u.user_id,'active')}>Reactivate</button>}</div>] }))}</section>}
  {page==='support'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">CUSTOMER CARE</p><h3>All support tickets</h3><p className="muted">View the full customer and staff conversation under each Support ID. Staff send replies from the staff workspace. Tickets expire after 2 hours without activity.</p></div></div>{table(['Support ID','Customer','Subject','Conversation','Status','Last activity'],data.tickets.map(t=>[t.ticket_number||t.id,name(t.user_id),t.subject,<details><summary>View conversation ({(t.support_ticket_messages||[]).length})</summary><div className="support-thread">{(t.support_ticket_messages||[]).map(m=><p key={m.id}><b>{m.sender_role==='customer'?'Customer':'Nexora staff'}:</b> {m.message}<small>{stamp(m.created_at)}</small></p>)}</div></details>,<span className={'status-pill status-'+String(t.expired_at ? 'expired' : (t.status||'open')).toLowerCase()}>{String(t.expired_at ? 'expired' : (t.status||'open')).replaceAll('_',' ')}</span>,stamp(t.last_activity_at||t.created_at)]))}</section>}
  {page==='staff'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">ACCESS GOVERNANCE</p><h3>Staff access management</h3><p className="muted">Grant or remove roles for existing accounts. Never grant administrator access to a staff member unless explicitly intended.</p></div></div>{table(['Account','User ID','Role controls'],(Array.isArray(data.staff)?data.staff:[]).map(u=>{const id=u.user_id||u.id;const assigned=Array.isArray(u.roles)?u.roles:Array.isArray(u.user_roles)?u.user_roles.map(x=>x.role):u.role?[u.role]:[];return [u.email||u.full_name||id,id,<div className="role-list">{roles.map(role=><label key={role}><input type="checkbox" checked={assigned.includes(role)} disabled={id===session.user.id&&role==='admin'} onChange={e=>changeRole(id,role,e.target.checked)}/>{role.replaceAll('_',' ')}</label>)}</div>]}))}<div className="panel-head" style={{marginTop:24}}><div><p className="eyebrow">ROLE PERMISSION MATRIX</p><h3>What each role can access</h3><p className="muted">Current role-based access boundaries.</p></div></div>{table(['Role','Access scope'],[['Administrator','Full administration, staff roles, customer account controls, finance, support, identity review and announcements'],['Manager','Finance operations, deposits, withdrawals, investment requests, support and product management'],['Cashier','Customer finance operations, deposits, withdrawals, ledger and investment request review'],['Password support','Customer directory and support case handling']])}</section>}
  {page==='withdrawals'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">FINANCE OPERATIONS · WITHDRAWAL HISTORY</p><h3>Customer withdrawal history</h3><p className="muted">View who submitted each request, payout details, amount, status and date. Approval records a decision only; it does not confirm funds were sent.</p></div></div>{table(['Customer','Customer user ID','Amount','Method','Destination details','Status','Submitted'],data.withdrawals.map(w=>[<b>{name(w.user_id)}</b>,<small>{w.user_id}</small>,money(w.amount,w.currency),w.payout_method,<details><summary>View details</summary><pre>{JSON.stringify(w.payout_details||{},null,2)}</pre></details>,<span className={`status-pill status-${String(w.status||'').toLowerCase()}`}>{String(w.status||'unknown').replaceAll('_',' ')}</span>,stamp(w.created_at)]))}</section>}
  {page==='investments'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">MARKET OPERATIONS</p><h3>Customer market requests</h3><p className="muted">Internal review queue only. Approval does not execute a trade or create a holding.</p></div></div>{table(['Customer','Amount','Type','Status','Customer note','Submitted'],data.orders.map(o=>[name(o.user_id),money(o.amount,o.currency),o.order_type,o.status,o.customer_note||'—',stamp(o.created_at)]))}</section>}
  {page==='transactions'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">ACCOUNTING RECORDS</p><h3>Ledger activity</h3><p className="muted">Internal ledger entries; settlement must be verified separately.</p></div></div>{table(['Customer','Type','Amount','Currency','Status','Date'],data.transactions.map(t=>[name(t.user_id),t.transaction_type,money(t.amount,t.currency),t.currency,t.status,stamp(t.created_at)]))}</section>}
  {page==='audit'&&<section className="panel"><div className="panel-head"><div><p className="eyebrow">SECURITY & ACCOUNTABILITY</p><h3>Administrator activity log</h3><p className="muted">Recorded changes across customer accounts, deposits, investment requests, withdrawals and staff roles. Logs are read-only here.</p></div></div>{table(['Actor user ID','Action','Area','Record ID','Change details','Date'],data.auditLogs.map(a=>[<small>{name(a.actor_user_id)}<br/>{a.actor_user_id||'System'}</small>,a.action,a.target_table||'—',<small>{a.target_id||'—'}</small>,<details><summary>View details</summary><pre>{JSON.stringify(a.details||{},null,2)}</pre></details>,stamp(a.created_at)]))}</section>}
  {page==='announcements'&&<><section className="panel"><div className="panel-head"><div><p className="eyebrow">COMMUNICATIONS</p><h3>Publish customer announcement</h3><p className="muted">Publishing sends the announcement to the customer website's announcement feed.</p></div></div><form className="announcement-form" onSubmit={publishAnnouncement}><label>Title<input maxLength="120" value={announcement.title} onChange={e=>setAnnouncement({...announcement,title:e.target.value})} required/></label><label>Message<textarea rows="4" maxLength="2000" value={announcement.body} onChange={e=>setAnnouncement({...announcement,body:e.target.value})} required/></label><button className="primary" disabled={busy}>Publish announcement</button></form></section><section className="panel"><h3>Recent announcements</h3>{table(['Title','Message','Status','Created'],data.announcements.map(a=>[a.title,a.body,a.is_published?'Published':'Draft',stamp(a.created_at)]))}</section></>}
  </section></main></div>
}