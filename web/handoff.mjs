export function responseWindow(i,clock=Date.now()){
  if(i.resolved_at)return 'Resolved'
  if(i.escalated_at)return 'Escalated'
  if(i.status!=='open')return 'In progress'
  const minutes={P0:1,P1:5,P2:15,P3:60,P4:240}[i.severity]
  const remaining=Math.ceil((Date.parse(i.created_at)+minutes*60000-clock)/1000)
  if(remaining<=0)return 'Overdue'
  return Math.floor(remaining/60)+'m '+String(remaining%60).padStart(2,'0')+'s left'
}
export function queue(items){
  return items.filter(r=>!r.resolved_at&&r.status!=='resolved').sort((a,b)=>
    a.severity.localeCompare(b.severity)||Date.parse(a.created_at)-Date.parse(b.created_at))
}
const clean=x=>String(x??'').replace(/[\r\n\t]/g,' ')
export function summary(items,name,clock=Date.now()){
  const active=queue(items)
  const lines=['SentinelAI | '+clean(name)+' | '+new Date(clock).toISOString(),
    active.length+' active · '+active.filter(i=>!i.assignee).length+' unassigned · '+
    active.filter(i=>i.action==='pending').length+' waiting for approval','']
  for(const i of active){
    lines.push(i.severity+' #'+i.id+' '+clean(i.title)+' ['+i.source+']',
      clean(i.assignee||'Unassigned')+' · '+i.status+' · '+responseWindow(i,clock),
      'Observed: '+clean(i.summary),'Likely cause: '+clean(i.cause),
      'Next: '+(i.action==='pending'?'Review the pending simulation request. ':'')+clean(i.recommendation),'')
  }
  return lines.join('\n')
}

export function handoff(root,items,workspace,save,escape){
  const el=root.querySelector('#content')
  const rows=queue(items)
  const names=[...new Set(rows.map(r=>r.assignee).filter(Boolean))]
  const selected=el.querySelector('select')?.value||''
  const current=selected==='-'||names.includes(selected.slice(1))?selected:''
  const filtered=rows.filter(i=>!current||(current==='-'?!i.assignee:i.assignee===current.slice(1)))
  el.innerHTML=`<section class="card panel stack"><div class="row wrap"><h2>Shift handoff</h2>
    <select aria-label="Filter by owner"><option value="">All responders</option><option value="-" ${current==='-'?'selected':''}>Unassigned</option>
    ${names.map(n=>'<option value=":'+escape(n)+'" '+(current===':'+n?'selected':'')+'>'+escape(n)+'</option>').join('')}</select>
    <button class="primary" id="brief">Save handoff</button></div>
    <small>Sorted by severity, then oldest first. Response windows refresh with the dashboard. Only retained incidents appear here.</small>
    <div class="brief-counts">${[['Active',filtered.length],['Unassigned',filtered.filter(i=>!i.assignee).length],['Awaiting approval',filtered.filter(i=>i.action==='pending').length],['Escalated',filtered.filter(i=>i.escalated_at).length]].map(([label,n])=>'<div><strong>'+n+'</strong>'+label+'</div>').join('')}</div>
    ${filtered.map(i=>`<button class="case" data-id="${i.id}"><span class="badge ${['P0','P1'].includes(i.severity)?'red':'accent'}">${i.severity}</span>
    <span><strong>#${i.id} · ${escape(i.title)}</strong><small>${escape(i.assignee||'Unassigned')} · ${escape(i.source)} · ${escape(i.status)}</small>
    ${i.action==='pending'?'Approval requested · ':''}${escape(i.recommendation)}</span>
    <strong class="${i.escalated_at?'red':'accent'}">${responseWindow(i)}</strong></button>`).join('')||'<p class="empty">No open incidents for this selection.</p>'}
  </section>`
  el.querySelector('select').onchange=()=>handoff(root,items,workspace,save,escape)
  el.querySelector('#brief').onclick=()=>save(summary(filtered,workspace),'sentinel-handoff.txt')
}
