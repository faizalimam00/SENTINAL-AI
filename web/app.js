import {lab,latencyView,saveText} from './lab.mjs'
import {handoff,responseWindow} from './handoff.mjs'
let source=''
const glyphs = {
  recovery:'M12 2 21 6v6q0 6-9 10Q3 18 3 12V6Z M6 12h3l2-4 2 8 2-4h3',
  lab:'M9 3h6M10 3v7L4 20h16L14 10V3M8 14h8',
  handoff:'M9 4H5v17h14V4h-4M9 2h6v5H9zM8 12h8M8 16h5',
  dashboard:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  alert:'M10.3 4a2 2 0 0 1 3.4 0l8.1 14a2 2 0 0 1-1.7 3H3.9a2 2 0 0 1-1.7-3z M12 9v4m0 3v.3',
  services:'M12 2l9 5-9 5-9-5z M3 12l9 5 9-5 M3 17l9 5 9-5',
  logs:'M4 3h16v18H4z M8 8h8 M8 12h8 M8 16h4',
  integrations:'M14 2v6m4-6v6 M9 8h13 M11 8v3a5 5 0 0 0 10 0V8 M16 16v1a4 4 0 0 1-8 0v-1a3 3 0 0 0-6 0v3',
  team:'M14 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 3a4 4 0 0 1 0 8m1 3q5 1 5 7',
  settings:'M10 2h4l.6 2.6 2.6 1.5 2.5-.8 2 3.5-2 1.9v2.7l2 1.9-2 3.5-2.5-.8-2.6 1.5L14 22h-4l-.7-2.6L6.8 18l-2.5.8-2-3.5 2-1.9v-2.7l-2-1.9 2-3.5 2.5.8 2.5-1.5z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
  bell:'M4 17q2-3 2-8a6 6 0 1 1 12 0q0 5 2 8z M10 20q2 3 4 0',
  moon:'M21 14A9 9 0 1 1 10 3a8 8 0 0 0 11 11z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  down:'M6 9l6 6 6-6',right:'M9 6l6 6-6 6',arrow:'M4 12h16m-6-6 6 6-6 6',close:'M6 6l12 12M6 18 18 6',menu:'M3 6h18M3 12h18M3 18h18',
  logout:'M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5',
  pulse:'M2 12h5l3-9 4 18 3-9h5',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  spark:'M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9z M19 2v6m-3-3h6',
  bolt:'M14 2 4 14h7l-1 8 10-13h-7z',
  check:'M4 12l5 5L20 6',
  box:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
  error:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v6m0 3v.3',
  refresh:'M21 4v6h-6M3 20v-6h6M4 9a9 9 0 0 1 17 1M3 14a9 9 0 0 0 17 1',
  panel:'M2 4h20v16H2zM9 4v16',
}
function icon(name, size=18) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[name] || glyphs.box}"/></svg>`
}
const $ = s => document.querySelector(s)
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]))
const brand = `<div class="brand"><svg width="33" height="36" viewBox="0 0 34 36" fill="none" aria-hidden="true"><path fill="currentColor" d="M17 0 32 6v10q0 12-15 20Q2 28 2 16V6Z"/><path stroke="white" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" d="M7 17h5l3-8 4 15 3-7h5"/></svg>Sentinel<span>AI</span></div>`
let timer
function toast(message) {
  $('#toast').textContent = message
  clearTimeout(timer)
  timer = setTimeout(() => $('#toast').textContent = '', 4000)
}

const app=$('#app'),modal=$('#modal')
let me, sandbox, data, page, metric='requests', range=60, revision=0, filter='', search='', logs={}
const pages={dashboard:'Overview',alert:'Incidents',services:'Services',logs:'Logs',lab:'Trace lab',handoff:'Handoff',recovery:'Recovery',settings:'Settings'}
const metrics={requests:'Requests',latency:'Latency',errors:'Errors'}
const labels={healthy:'Healthy traffic',pool:'Connection pool exhaustion',timeout:'Payment timeout',memory:'Memory pressure',latency:'Latency spike',inventory:'Inventory failure',deploy:'Bad deployment',dependency:'Dependency outage'}
const active=()=>data.incidents.filter(i=>i.status!=='resolved')
const avatar=n=>`<span class="avatar">${esc(n.split(' ').map(x=>x[0]).join('').slice(0,2).toUpperCase())}</span>`
const time=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
const ago=t=>{const n=Math.floor((Date.now()-Date.parse(t))/60000);return n<1?'Just now':n<60?n+'m ago':n<1440?Math.floor(n/60)+'h ago':Math.floor(n/1440)+'d ago'}
const options=(list,sel)=>list.map(x=>`<option ${x===sel?'selected':''}>${esc(x)}</option>`).join('')
const btn=(id,name,title)=>`<button class="icon" data-act="${id}" title="${title}" aria-label="${title}">${icon(name)}</button>`
const engineer=()=>['owner','admin','engineer'].includes(me.role)
function theme(v){document.documentElement.dataset.theme=v;localStorage.theme=v}
theme(localStorage.theme || 'light')
async function api(path,method='GET',body){
  if(sandbox)return sandbox(path,method,body)
  const r=await fetch('/api'+path,{method,headers:{'Content-Type':'application/json','X-Sentinel':'1'},body:JSON.stringify(body),cache:'no-store'})
  if(path==='/me'&&r.headers.get('content-type')?.includes('text/html'))throw Error('API unavailable')
  const result=await r.json().catch(()=>({}))
  if(r.status===401&&me)login()
  if(!r.ok)throw Error(result.detail||'Request failed ('+r.status+')')
  return result
}
function login(register=false){
  source=''
  me=null;data=null;logs={};filter='';search='';revision++;modal.close();modal.innerHTML=''
  app.innerHTML=`<div class="welcome"><section class="intro">${brand}
  <div class="intro-copy"><div class="eyebrow">INCIDENT INVESTIGATION</div>
  <h1>Follow a failed checkout<br>to its source.</h1>
  <p>Inspect a trace, check the evidence and test a recovery without touching production.</p>
  <a class="primary launch" href="?demo=1">Explore live demo ${icon('arrow')}</a>
  <a href="?demo=1#lab" class="launch">Open trace lab ${icon('spark')}</a></div>
  <div class="mini-trace"><div class="row"><span class="pulse-dot"></span> EXAMPLE TRACE · CHECKOUT</div>
  ${[['Gateway',3218],['Order',3169],['Payment',3102]].map(([n,t],i)=>`<div class="trace-preview"><span style="padding-left:${i*8}px">${n}</span><i style="width:${t/32.18}%"></i><span>${t} ms</span></div>`).join('')}
  <div class="row">${icon('spark',15)} Payment provider timed out</div></div></section>
  <div class="entry"><form id="auth" class="card stack"><h1>${register?'Create account':'Sign in'}</h1>
  <small>Use a test email and a unique password. This preview is for synthetic data only.</small>
  ${register?'<label>Name<input name="name" required></label><label>Organization<input name="org_name" placeholder="Optional with an invite"></label><label>Invite code (optional)<input name="invite"></label>':''}
  <label>Email<input type="email" name="email" required></label><label>Password<input name="password" placeholder="At least 10 characters" minlength="10" type="password" autocomplete="${register?'new':'current'}-password" required></label>
  <button class="primary">${register?'Register':'Sign in'}</button><button type="button" class="link" data-act="${register?'login':'register'}">${register?'Already registered? Sign in':'Create an account'}</button></form></div></div>`
}
async function start(){
  if(new URLSearchParams(location.search).get('demo')==='1')sandbox=(await import('./demo.js')).demo
  try{me=await api('/me')}catch(e){login();return}
  await render()
}
function shell(){
  app.innerHTML=`<aside>${brand}
  <div class="workspace row">${icon('box',20)}<div><strong>${esc(me.org_name)}</strong><small>${sandbox?'Demo workspace':esc(me.plan)+' plan'}</small></div></div>
  <nav>${Object.entries(pages).map(([id,name])=>`${id==='settings'?'<hr>':''}<a href="#${id}" class="${id===page?'selected':''}">${icon(id)}${name}${id==='alert'?'<b id="count"></b>':''}</a>`).join('')}</nav>
  <div class="account row">${avatar(me.name)}<div><strong>${esc(me.name)}</strong><small>${esc(me.role)}</small></div>${sandbox?'<a href="./" class="link" title="Exit demo">Exit</a>':btn('logout','logout','Sign out')}</div></aside>
  <div id="shade" data-act="menu"></div>
  <div id="body"><header class="row">${btn('menu','menu','Menu')}<span class="crumb">Workspace ${icon('right',14)}</span><strong>${pages[page]}</strong>
  <button class="command" data-act="search">${icon('search',16)}<span>Search…</span><kbd>⌘ K</kbd></button>
  ${btn('theme',localStorage.theme==='dark'?'sun':'moon','Toggle theme')}${btn('bell','bell','Notifications')}</header>
  <main></main></div>`
}
async function render(quiet=false){
  if(!me)return
  const seq=++revision
  if(quiet&&!$('#content'))quiet=false
  page=location.hash.slice(1)
  if(!Object.hasOwn(pages,page))page='dashboard'
  document.title=pages[page]+' · SentinelAI'
  if(!quiet){shell();app.className=''}
  const main=$('main')
  try{
    if(page==='lab')lab(main)
    const result=await api('/overview'+(source?'?source='+source:''))
    if(seq!==revision||!me)return
    data=result
    $('#count').textContent=active().length||''
    $('[data-act="bell"]').classList.toggle('notice',!!active().length)
    if(page==='lab')return
    if(page==='recovery'){
      const {recovery}=await import('./recovery.js')
      if(seq===revision)return await recovery(main,api,me,!!sandbox,esc,quiet)
      return
    }
    if(page==='settings'){
      const {admin}=await import('./admin.js')
      return await admin(main,api,me,!!sandbox)
    }
    if(!quiet||!$('#content'))main.innerHTML=`<div class="heading row"><h1>${pages[page]}</h1><span class="live">${sandbox?'Demo':'Live'}</span><div class="row actions">${btn('refresh','refresh','Refresh')}${engineer()&&(!source||source==='simulation')?'<button class="primary" data-act="simulate">'+icon('bolt',16)+'Simulate</button>':''}</div></div>
    ${sandbox?'':'<div class="row sourcebar"><label for="source">Data source</label><select id="source"><option value="">All traffic</option><option value="simulation">Simulator</option><option value="ingest">SDK events</option><option value="monitor">Supervised services</option></select></div>'}
    <div id="content"></div>`
    if($('#source'))$('#source').value=source
    if(page==='handoff')handoff(main,data.incidents,me.org_name,saveText,esc)
    if(source==='monitor'&&!data.series.length&&!data.incidents.length&&page!=='logs'&&page!=='handoff'){
      $('#content').innerHTML='<div class="card panel stack"><h2>Waiting for health checks</h2><a class="link" href="#recovery">Open Recovery</a></div>'
      return
    }
    if(source==='ingest'&&!data.series.length&&!data.incidents.length&&page!=='logs'&&page!=='handoff'){
      $('#content').innerHTML='<div class="card panel stack"><h2>Waiting for SDK events</h2><p>Ask a workspace admin to generate an ingestion key under Settings. Send a sample from a server using the SDK. This view excludes all simulated activity.</p><div class="row wrap"><a class="link" href="#settings">Settings</a><a class="link" href="https://github.com/faizalimam00/SENTINAL-AI/blob/main/docs/integrations.md" target="_blank" rel="noopener">SDK instructions ↗</a></div></div>'
      return
    }
    if(page==='dashboard')overview()
    if(page==='alert')list(quiet)
    if(page==='services')services()
    if(page==='logs'){if(me.role==='viewer')$('#content').textContent='Log access requires an analyst role or higher.';else await logView(seq,quiet)}
  }catch(e){toast(e.message);if(!quiet&&me&&!main.innerText)main.innerHTML='<button data-act="refresh">Retry</button>'}
}
const colors={healthy:'green',down:'red',degraded:'amber',requests:'accent',latency:'blue',errors:'red',P0:'red',P1:'red',P2:'amber',P3:'accent',resolved:'green',open:'red',error:'red',warn:'amber'}
const badge=v=>`<span class="badge ${colors[v]||'blue'}">${esc(v)}</span>`
const fmt=n=>Math.round(n).toLocaleString()
function plot(values,key,mini=false){
  const w=mini?94:600,h=mini?39:170
  const max=Math.max(1,...values)
  const step=10**Math.floor(Math.log10(max/4))
  const top=mini?max:Math.ceil(max/4/step)*step*4
  const pts=values.map((v,i)=>[i*w/Math.max(1,values.length-1),h-v*h/top])
  const id='line'+key+mini
  const path=pts.map(([x,y],i)=>i?'L'+x+' '+y:'M'+x+' '+y).join(' ')
  return `<svg class="${mini?'mini':'plot'} ${colors[key]}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
  <defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
  <path d="${path} L${w} ${h}H0Z" fill="url(#${id})"/><path d="${path}" stroke="currentColor" vector-effect="non-scaling-stroke" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>
  ${mini?'':Array.from({length:5},(_,i)=>`<div class="gridline" style="top:${25*i}%"><span>${Number((top*(4-i)/4).toPrecision(3))}</span></div>`).join('')}`
}
function overview(){
  const s=data.series.slice(-range)
  const last=s.at(-1)
  const counts=['healthy','degraded','down'].map(k=>data.services.filter(x=>x.status===k).length)
  const total=data.services.length
  let offset=0
  const series=k=>s.map(x=>x[k])
  $('#content').innerHTML=`<section class="kpis">
  ${[['alert','Active incidents',active().length,'red'],['pulse','Requests',fmt(last?.requests||0),'accent','requests'],['clock','Latency',fmt(last?.latency||0)+' <small>ms</small>','blue','latency'],['error','Error rate',(100*(last?.errors||0)/(last?.requests||1)).toFixed(2)+'%','amber','errors']].map(([g,title,val,c,k])=>`<article class="card kpi"><div class="row"><i class="${c}">${icon(g,17)}</i>${title}</div><div class="value">${val}</div>${k&&s.length>1?plot(k==='errors'?s.map(x=>100*x.errors/(x.requests||1)):series(k),k,true):!k?'<a href="#alert" class="link">'+icon('arrow')+'</a>':''}</article>`).join('')}</section>
  <section class="charts"><article class="card panel"><div class="row wrap"><h2>System performance</h2><select id="range" aria-label="Samples">${(sandbox?[30,60,120]:[15,30,60]).map(n=>`<option value="${n}" ${range===n?'selected':''}>Last ${n} samples</option>`).join('')}</select></div>
  <div class="tabs">${Object.keys(metrics).map(k=>`<button data-metric="${k}" class="${metric===k?'selected':''}">${metrics[k]}</button>`).join('')}</div>
  ${s.length<2?'<p>Waiting for telemetry…</p>':`<div class="graph">${plot(series(metric),metric)}<output></output><div class="axis">${Array.from({length:5},(_,i)=>`<span>${time(s[Math.round((s.length-1)*i/4)].time)}</span>`).join('')}</div></div>`}</article>
  <article class="card panel"><div class="row"><h2>Service health</h2><a class="link" href="#services" aria-label="View services">${icon('arrow')}</a></div>
  <div class="ring"><svg viewBox="0 0 120 120">${counts.map((n,j)=>{const start=offset;offset+=n*100/(total||1);return `<circle class="${['green','amber','red'][j]}" cx="60" cy="60" r="53" pathLength="100" stroke="currentColor" stroke-width="12" fill="none" stroke-dasharray="${Math.max(0,offset-start-(n===total?0:1))} 100" stroke-dashoffset="-${start}"/>`}).join('')}</svg><div>${total}<small>Services</small></div></div>
  ${counts.map((n,j)=>`<div class="legend row"><i class="${['green','amber','red'][j]}"></i>${['Healthy','Degraded','Down'][j]}<strong>${n}</strong></div>`).join('')}</article></section>
  <section class="card"><div class="row panel"><h2>Recent incidents</h2><a href="#alert" class="link">View all ${icon('arrow',15)}</a></div>${table(data.incidents.slice(0,5))}</section>
  <p class="muted">Mean time to detect · ${fmt(data.mttd)}s　 Mean time to resolve · ${fmt(data.mttr)}s</p>`
  const chart=$('.graph')
  if(chart)chart.onpointermove=e=>{
    const x=(e.clientX-chart.getBoundingClientRect().left)/chart.clientWidth
    const row=s[Math.max(0,Math.min(s.length-1,Math.round(x*(s.length-1))))]
    $('output').textContent=time(row.time)+' · '+fmt(row[metric])+(metric==='latency'?' ms':'')
    $('output').style.left=Math.max(0,Math.min(chart.clientWidth-145,x*chart.clientWidth))+'px'
  }
}
const statuses=['open','acknowledged','investigating','resolved']
function table(rows){
  return rows.length?`<div class="scroll"><table><thead><tr><th>Severity</th><th>Incident</th><th>Service</th><th>Status</th><th>Assignee</th><th>Created</th></tr></thead><tbody>
  ${rows.map(i=>`<tr data-id="${i.id}"><td>${badge(i.severity)}</td><td><button class="title">${esc(i.title)}</button></td><td>${esc(i.service)}</td><td>${badge(i.status)}</td><td>${i.assignee?avatar(i.assignee)+' '+esc(i.assignee):'Unassigned'}</td><td title="${esc(i.created_at)}">${ago(i.created_at)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="empty">No incidents found'+(!data.incidents.length&&engineer()&&(!source||source==='simulation')?' · <button class="link" data-act="simulate">Simulate a fault to investigate</button>':'')+'</p>'
}
function list(quiet){
  if(!quiet||!$('#results'))$('#content').innerHTML=`<section class="card"><div class="row wrap panel"><input type="search" id="find" placeholder="Search incidents…" value="${esc(search)}"><select id="status" aria-label="Status"><option value="">All statuses</option>${options(statuses,filter)}</select></div><div id="results"></div></section>`
  $('#results').innerHTML=table(data.incidents.filter(i=>(!filter||i.status===filter)&&[i.title,i.service,i.assignee,i.severity,i.id].join(' ').toLowerCase().includes(search.toLowerCase())))
}
function services(){
  $('#content').innerHTML=`<section class="card panel"><h2>Service dependencies</h2><p class="muted">Select a service or its downstream dependency to inspect logs.</p>
  ${data.services.map(s=>`<div class="row wrap node"><button data-service="${esc(s.name)}">${icon('box')}${esc(s.name)}</button>${badge(s.status)}<span>${fmt(s.latency)} ms · ${fmt(s.requests)} requests · ${fmt(s.errors)} errors${s.cpu!=null?' · CPU '+fmt(s.cpu)+'%':''}${s.memory!=null?' · RAM '+fmt(s.memory)+'%':''}</span>${s.depends_on.length?icon('arrow'):''}${s.depends_on.map(n=>`<button data-service="${esc(n)}" class="link">${esc(n)}</button>`).join('')}</div>`).join('')}</section>`
}
async function logView(seq,quiet){
  if(!quiet||!$('#events'))$('#content').innerHTML=`<section class="card"><form class="panel row wrap" id="filters"><input name="q" placeholder="Search messages" value="${esc(logs.q)}"><select name="service" aria-label="Service"><option value="">All services</option>${options(data.services.map(s=>s.name),logs.service)}</select><select name="level" aria-label="Level"><option value="">All levels</option>${options(['info','warn','error'],logs.level)}</select><input name="trace_id" placeholder="Trace ID" value="${esc(logs.trace_id)}"><button>Apply</button><button type="button" class="link" data-act="reset">Clear</button></form><div id="events"></div></section>`
  const rows=await api('/logs?'+new URLSearchParams({...logs,source}))
  if(seq!==revision)return
  const breakdown=logs.trace_id&&rows.length?'<div class="panel"><h2>Trace breakdown</h2>'+latencyView(rows)+'</div>':''
  $('#events').innerHTML=breakdown+(rows.length?`<div class="scroll"><table><thead><tr><th>Time</th><th>Source</th><th>Level</th><th>Service</th><th>Message</th><th>Latency</th><th>Trace ID</th><th>Span</th><th>Parent</th></tr></thead><tbody>${rows.map(e=>`<tr><td>${new Date(e.time).toLocaleString()}</td><td>${esc(e.source)}</td><td>${badge(e.level)}</td><td>${esc(e.service)}</td><td class="message">${esc(e.message)}</td><td>${fmt(e.latency)} ms</td><td><button class="link" data-trace="${esc(e.trace_id)}">${esc(e.trace_id)}</button></td><td>${esc(e.span_id)}</td><td>${esc(e.parent_id)}</td></tr>`).join('')}</tbody></table></div>`:''+"<p class='empty'>No matching events in the retained window.</p>")
}
function show(title,body){
  modal.innerHTML=`<div class="row"><h2>${title}</h2>${btn('close','close','Close')}</div>${body}<div role="alert" class="red"></div>`
  if(!modal.open)modal.showModal()
  modal.scrollTop=0
}
let current
async function inspect(id){
  const [i,members]=await Promise.all([api('/incidents/'+id),api('/members').catch(()=>[me])])
  current=id
  const field=(k,list)=>`<label>${k}<select data-field="${k}" ${!engineer()||i.status==='resolved'?'disabled':''}>${options(list,i[k])}</select></label>`
  const action=(op,t,primary=false)=>`<button class="${primary?'primary':''}" data-op="${op}">${t}</button>`
  show('Incident #'+id,`<h1>${esc(i.title)}</h1>
  <div class="row wrap">${field('severity',['P0','P1','P2','P3','P4'])}${field('status',statuses)}${field('assignee',['',...members.map(m=>m.name)])}<button class="link" data-service="${esc(i.service)}">View logs ${icon('arrow')}</button></div>
  <p>${esc(i.summary)}</p><small>${esc(i.source||'demo')} · ${i.occurrences||1} occurrence(s) · Response · ${responseWindow(i)}</small>
  <section class="card panel stack"><div class="row accent">${icon('spark')}<h2>Investigation</h2>${esc(i.confidence)}% heuristic score</div>
  <strong>Likely cause</strong>${esc(i.cause)}
  <strong>Evidence</strong><ol>${i.evidence.map(x=>'<li>'+esc(x)+'</li>').join('')}</ol>
  <strong>Recommended action</strong>${esc(i.recommendation)}
  <div class="row wrap">Remediation ${badge(i.action)}</div>
  ${me.role!=='viewer'&&i.status!=='resolved'?`<div class="row wrap">${action('investigate','Investigate')}${i.source==='monitor'?'<a class="link" href="#recovery">Open Recovery</a>':!engineer()||i.source==='ingest'?'':i.action==='pending'?me.role==='engineer'?'Waiting for admin approval':action('approve','Approve simulation',true)+action('reject','Reject'):action('remediate','Request remediation',true)}</div>`:''}</section>
  ${i.trace_id?`<p><button class="link" data-trace="${esc(i.trace_id)}">Inspect trace ${esc(i.trace_id)}</button></p>`:''}
  ${i.candidates?.length?`<details><summary>Ranked hypotheses</summary>${i.candidates.map(c=>`<p>${esc(c.cause)}<small>${esc(c.confidence)}% heuristic score · Evidence ${esc(c.citations.join(', '))}</small></p>`).join('')}</details>`:''}
  ${i.similar?.length?'<h3>Similar incidents</h3>'+i.similar.map(s=>`<button class="result" data-id="${s.id}">#${s.id} · ${esc(s.title)} ${badge(s.status)}</button>`).join(''):''}
  ${i.resolved_at?`<h3>Postmortem</h3>${sandbox?'':'<a class="link" href="/api/incidents/'+i.id+'/postmortem" download="incident-'+i.id+'.json">Download report ↓</a>'}<p>Resolved in ${fmt((Date.parse(i.resolved_at)-Date.parse(i.created_at))/1000)} seconds. Review recurrence and validate the proposed runbook.</p>`:''}
  <h3>Timeline</h3>${i.timeline.map(t=>`<p><small>${new Date(t.time).toLocaleString()}</small>${esc(t.message)}</p>`).join('')}
  ${me.role==='viewer'?'':'<form class="row" id="comment"><input name="message" required maxlength="1500" placeholder="Add a comment…"><button>Post</button></form>'}`)
}
async function update(op,body={}){
  await api('/incidents/'+current+(op?'/'+op:''),op?'POST':'PATCH',body)
  await inspect(current)
  if(page!=='settings'&&page!=='lab')await render(true)
}
function palette(bell=false){
  const items=bell?active():data.incidents
  show(bell?'Notifications':'Search workspace',`
  ${bell?'':'<input autofocus id="query" placeholder="Find pages and incidents…">'+Object.entries(pages).map(([k,n])=>`<a class="result" href="#${k}">${icon(k)}${n}</a>`).join('')}
  ${items.map(i=>`<button class="result" data-id="${i.id}">${badge(i.severity)}${esc(i.title)} · ${esc(i.service)}</button>`).join('')||'<p>No active incidents</p>'}`)
}
function error(e){if(modal.open)$('#modal [role=alert]').textContent=e.message;else toast(e.message)}
function goLogs(values){logs=values;modal.close();if(page==='logs')render();else location.hash='logs'}
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-act],[data-metric],[data-id],[data-service],[data-trace],[data-op],a[href^="#"]')
  if(!el)return
  const {act,metric:k,id,service,trace,op}=el.dataset
  try{
    if(el.tagName==='A'){modal.close();app.className='';if(el.hash===location.hash&&page==='recovery')render(true)}
    if(act==='close')modal.close()
    if(act==='menu')app.classList.toggle('expanded')
    if(act==='refresh')await render()
    if(act==='logout'){await api('/logout','POST',{});login()}
    if(act==='register'||act==='login')login(act==='register')
    if(act==='theme'){theme(localStorage.theme==='dark'?'light':'dark');el.innerHTML=icon(localStorage.theme==='dark'?'sun':'moon')}
    if(act==='simulate')show('Simulate traffic',`<p>Choose a scenario to generate synthetic telemetry in this workspace.</p><form id="simulate" class="stack"><select name="fault">${Object.entries(labels).map(([v,n])=>`<option value="${v}" ${v==='pool'?'selected':''}>${n}</option>`).join('')}</select><label class="row"><input type="checkbox" name="fail_verification" value="true">Test rollback on failed verification</label><button class="primary">Run simulation</button></form>`)
    if(act==='search'||act==='bell')palette(act==='bell')
    if(act==='reset')goLogs({})
    if(k){metric=k;overview()}
    if(id)await inspect(id)
    if(op){el.disabled=true;await update(op)}
    if(service)goLogs({service})
    if(trace)goLogs({trace_id:trace})
  }catch(err){el.disabled=false;error(err)}
})
document.addEventListener('submit',async e=>{
  const f=e.target
  if(!['auth','filters','simulate','comment'].includes(f.id))return
  e.preventDefault()
  const values=Object.fromEntries(new FormData(f))
  const button=f.querySelector('button')
  button.disabled=true
  try{
    if(f.id==='auth'){
      if(!values.invite)delete values.invite
      await api(values.name?'/register':'/login','POST',values);await start()
    }
    if(f.id==='filters')goLogs(values)
    if(f.id==='simulate'){search='';filter='';await api('/simulate','POST',values);modal.close();toast('Simulation started');if(page==='alert')await render();else location.hash='alert'}
    if(f.id==='comment')await update('comments',values)
  }catch(err){error(err)}finally{button.disabled=false}
})
document.addEventListener('input',({target:t})=>{
  if(t.id==='query')modal.querySelectorAll('.result').forEach(el=>el.hidden=!el.textContent.toLowerCase().includes(t.value.toLowerCase()))
  if(t.id==='find'){search=t.value;list(true)}
})
document.addEventListener('change',({target:t})=>{
  if(t.id==='source'){source=t.value;logs={};search='';filter='';render()}
  if(t.id==='status'){filter=t.value;list(true)}
  if(t.id==='range'){range=Number(t.value);overview()}
  if(t.dataset.field)update('',{[t.dataset.field]:t.value||null}).catch(error)
})
document.addEventListener('keydown',e=>{
  if(me&&data&&e.key.toLowerCase()==='k'&&(e.ctrlKey||e.metaKey)){e.preventDefault();palette()}
})
window.onhashchange=()=>{modal.close();render()}
setInterval(()=>{if(me&&data&&page!=='settings'&&!modal.open&&!document.hidden&&$('#content')&&!document.activeElement?.closest?.('main input, main select'))render(true)},15000)
start()
