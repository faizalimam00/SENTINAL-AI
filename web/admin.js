const esc=x=>String(x??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const roles=['viewer','analyst','engineer','admin']
const select=r=>'<select name="role" aria-label="Member role">'+roles.map(x=>'<option '+(x===r?'selected':'')+'>'+x+'</option>').join('')+'</select>'
const card=(name,body)=>'<section class="card panel stack"><h2>'+name+'</h2>'+body+'</section>'
const row=(title,sub,action='')=>'<div class="row wrap setting"><div style="flex:1;min-width:120px;overflow-wrap:anywhere"><strong>'+esc(title)+'</strong><small>'+esc(sub)+'</small></div>'+action+'</div>'
const date=x=>new Date(x).toLocaleString()
export async function admin(root,api,me,demo){
  const members=await api('/members')
  let html='<div class="heading row"><h1>Settings</h1></div><div class="stack" id="settings"><output hidden class="card panel" style="overflow-wrap:anywhere" role="status"></output>'
  const canEdit=!demo&&['owner','admin'].includes(me.role)
  html+=card('Workspace',row(me.org_name,me.name+' · '+me.role+' · '+me.email,demo?'Demo · changes reset on reload':''))
  const team=members.map(m=>row(m.name,m.email||m.role,canEdit&&m.id!==me.id&&m.role!=='owner'?
    '<form class="row" data-path="/members/'+m.id+'" data-method="PATCH">'+select(m.role)+'<button>Update</button></form>':esc(m.role))).join('')
  if(!canEdit){
    root.innerHTML=html+card('Team',team)+card('Administration',demo?'Create a workspace to invite people, configure integrations and issue ingestion keys.':'Only admins and owners can manage this workspace.')+'</div>'
    return
  }
  const [s,channels]=await Promise.all([api('/settings'),api('/integrations')])
  const edge=s.runtime==='cloudflare'
  html+=card('Usage and limits',row(s.events+' stored events',s.usage+' investigation requests in retained activity · '+(s.plan==='free'?'1,000 events/min · 100 per batch':'3,000 events/min · 200 per batch'),'<a href="/api/export" download="sentinel-export.json">Export JSON ↓</a>')+
    (edge?'<small>Cloudflare preview · rolling window of 200 events and 40 incidents. Use synthetic data only. The local edition supports model inference and external delivery.</small>':'')+
    '<form class="row wrap" data-path="/settings" data-method="PATCH"><label>Plan (simulation)<select name="plan" '+(me.role==='owner'?'':'disabled')+'><option>free</option><option '+(s.plan==='team'?'selected':'')+'>team</option></select></label>'+
    '<label>Retention days<input type="number" name="retention" min="1" max="90" required value="'+s.retention+'"></label>'+
    '<label>Error threshold %<input type="number" name="threshold" min="1" max="100" required value="'+s.threshold+'"></label>'+
    (edge?'':'<label><input type="checkbox" name="ai" '+(s.ai?'checked':'')+'> Allow local model</label>')+'<button class="primary">Save settings</button></form><small>Free retains up to 7 days, Team up to 90. No payments. Shortening retention can remove older data.</small>')
  html+=card('Team',team+'<form class="row wrap" data-path="/invites"><input type="email" name="email" placeholder="New member email" required>'+select('viewer')+'<button class="primary">Create invite</button></form><small>Give the code to the recipient privately. Valid for 24 hours during registration.</small>')
  html+=card('Ingestion keys',s.keys.map(k=>row(k.name,date(k.created),'<form data-path="/keys/'+k.id+'/rotate"><input type="hidden" name="name" value="'+esc(k.name)+'"><button>Rotate</button></form><form data-path="/keys/'+k.id+'" data-method="DELETE"><button>Revoke</button></form>')).join('')+
    '<form data-path="/keys" class="row wrap"><input name="name" required maxlength="64" placeholder="Key label"><button class="primary">Generate key</button></form><small>POST /api/ingest · Authorization: Bearer &lt;key&gt; · keep keys on the server.</small>')
  html+=card('Integrations',channels.providers.map(p=>row(p.name,p.configured?(p.enabled?'Active':'Disabled'):'Requires local operator configuration',p.configured?'<form data-path="/integrations/'+esc(p.name)+'" data-method="PATCH"><input type="hidden" name="enabled" value="'+!p.enabled+'"><button>'+(p.enabled?'Disable':'Enable')+'</button></form>':'')).join(''))
  html+=card('Delivery history',channels.outbox.map(x=>row(x.title,x.provider+' · '+x.status+' · '+date(x.created_at),x.status==='failed'?'<form data-path="/integrations/'+x.id+'/retry"><button>Retry</button></form>':'')).join('')||'No deliveries yet.')
  html+=card('Audit log',s.audit.map(a=>row(a.event+' · '+a.actor,a.detail+' · '+date(a.time))).join('')||'No activity.')
  root.innerHTML=html+'</div>'
  root.onsubmit=async e=>{
    const f=e.target
    if(!f.dataset.path)return
    e.preventDefault()
    const path=f.dataset.path
    if(path.startsWith('/keys/')&&!confirm('The old key will immediately stop working. Continue?'))return
    let values=Object.fromEntries(new FormData(f))
    if(path==='/settings')values={plan:values.plan||s.plan,ai:edge?!!s.ai:!!values.ai,threshold:+values.threshold,retention:+values.retention}
    if('enabled'in values)values.enabled=values.enabled==='true'
    f.querySelector('button').disabled=true
    let message
    try{
      const result=await api(path,f.dataset.method||'POST',values)
      if(path==='/settings')me.plan=values.plan
      message=result.token?'Copy now. This value is shown once. '+result.token:'Saved.'
      await admin(root,api,me,demo)
    }catch(err){message=err.message;f.querySelector('button').disabled=false}
    const out=root.querySelector('output')
    if(out){out.textContent=message;out.hidden=false;out.scrollIntoView({block:'center'})}
  }
}
