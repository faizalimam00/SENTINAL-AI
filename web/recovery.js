const guide='https://github.com/faizalimam00/SENTINAL-AI/blob/main/docs/recovery.md'
const instructions='<a class="link" href="'+guide+'" target="_blank" rel="noopener">Setup guide ↗</a>'

export async function recovery(root,api,me,demo,esc,quiet){
  const owner=me.role==='owner'
  if(!quiet){
    root.innerHTML=`<div class="heading row wrap"><h1>Recovery</h1>${instructions}</div>
    <div id="content" class="stack">
      <section class="card panel stack">
        <h2>Supervised services</h2>
        <div>Connect a foreground process on your own host. Three failed checks open an incident. Three successful checks confirm recovery.</div>
        <small>Manual mode requires owner approval. Automatic restarts require both Auto mode here and --allow-auto on the host. One attempt per ten minutes. A failed restart locks further attempts until healthy.</small>
        ${demo?'<p>Real processes require a private workspace. The public demo can only run checkout simulations.</p><a class="link" href="./#recovery">Sign in to connect a service</a>':
          owner?`<form id="pair" class="row wrap"><input name="service" placeholder="Service label, e.g. checkout" aria-label="Service label" required maxlength="48" pattern="[A-Za-z][A-Za-z0-9_.\\-]{0,47}"><button class="primary">Create monitor</button></form>
          <section class="finding" hidden id="secret"><strong>Save this monitor key now. It will only appear once.</strong><p style="overflow-wrap:anywhere;user-select:all"></p>
          <small>Run from your checkout of the repository. The disposable example exits once. Enter the key only at the hidden prompt on your host.</small>
          <pre style="white-space:pre-wrap;overflow-wrap:anywhere"></pre><button type="button">Hide key</button></section>`:
          '<small>Only the workspace owner can authorize restarts or register a process.</small>'}
        <div role="status" id="monitor-status"></div>
      </section>
      <div id="monitors" class="stack"></div>
    </div>`
  }
  if(demo||!['owner','admin','engineer'].includes(me.role))return
  const list=root.querySelector('#monitors')
  const status=root.querySelector('#monitor-status')
  if(!list)return
  const refresh=async()=>{
    const items=await api('/monitors')
    const now=Date.now()/1000
    list.innerHTML=items.map(m=>{
      const fresh=m.seen&&now-m.seen<60
      const label=!m.seen?'Waiting for connection':fresh?m.state:'Offline'
      const remaining=Math.max(0,Math.ceil(m.attempted+600-now))
      const button=(action,text)=>'<button data-control="'+action+'" data-id-mon="'+m.id+'">'+text+'</button>'
      return `<article class="card panel stack">
        <div class="row wrap"><h2>${esc(m.service)}</h2><strong class="${label==='healthy'?'green':label==='down'||label==='failed'?'red':'amber'}">${label}</strong></div>
        <div class="row wrap"><span>Policy · <strong>${m.mode}</strong></span>
        ${m.incident?'<button data-id="'+m.incident+'" class="link">Incident #'+m.incident+'</button>':''}</div>
        <small>${m.seen?'Last check-in '+new Date(m.seen*1000).toLocaleString()+' · Host automation '+(m.auto?'enabled':'disabled'):'Start the supervisor on the service host.'}</small>
        ${m.mode==='auto'&&!m.auto?'<strong class="amber">Automatic recovery needs --allow-auto on the host.</strong>':''}
        ${m.state==='failed'?'<strong class="red">Locked after failed verification. Inspect the service on its host.</strong>':''}
        ${remaining?'<small>Restart cooldown · '+remaining+'s remaining</small>':''}
        ${m.approved>now?'<small>Approval expires at '+new Date(m.approved*1000).toLocaleTimeString()+'</small>':''}
        ${owner?`<div class="row wrap">
        ${fresh&&m.state==='down'&&m.mode==='manual'&&remaining===0&&m.approved<=now?button('approve','Approve one restart'):''}
        ${['manual','auto','paused'].filter(mode=>mode!==m.mode).map(mode=>button(mode,{paused:'Pause',auto:'Enable auto',manual:'Require approval'}[mode])).join('')}
        ${button('revoke','Revoke key')}</div>`:''}
      </article>`
    }).join('')||'<div class="card empty">No supervised services connected.</div>'
    list.onclick=async e=>{
      const b=e.target.closest('[data-control]')
      if(!b)return
      const item=items.find(m=>String(m.id)===b.dataset.idMon)
      const mode=b.dataset.control
      const ask={approve:'Authorize one real restart within 60 seconds for ',auto:'Allow automatic restarts during confirmed outages for ',revoke:'Permanently revoke this key and disconnect '}
      if(ask[mode]&&!confirm(ask[mode]+item.service+'?'))return
      b.disabled=true
      try{
        await api('/monitors/'+item.id,mode==='revoke'?'DELETE':'PATCH',{mode,incident:item.incident})
        status.textContent=mode==='approve'?'Approved for the next failed health check.':'Monitor updated.'
        await refresh()
      }catch(err){status.textContent=err.message;b.disabled=false}
    }
  }
  if(owner&&!quiet){
    const form=root.querySelector('#pair')
    const secret=root.querySelector('#secret')
    const clear=()=>{
      secret.hidden=true
      secret.querySelector('p').textContent=''
      secret.querySelector('pre').textContent=''
      form.hidden=false
    }
    secret.querySelector('button').onclick=clear
    form.onsubmit=async e=>{
      e.preventDefault()
      const service=form.elements.service.value
      form.querySelector('button').disabled=true
      try{
        const res=await api('/monitors','POST',{service})
        form.reset()
        form.hidden=true
        secret.hidden=false
        secret.querySelector('p').textContent=res.token
        secret.querySelector('pre').textContent='python supervisor.py --origin '+location.origin+' --service '+service+' --health http://127.0.0.1:8765/health --allow-auto -- python examples/recovery_service.py'
        status.textContent='Created in manual mode.'
        await refresh()
      }catch(err){status.textContent=err.message}
      finally{form.querySelector('button').disabled=false}
    }
  }
  await refresh()
}
