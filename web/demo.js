// Browser-only sandbox. No production credentials, events, or side effects.
const user = {id:1, name:'Alex Morgan', email:'alex@example.test', org:1,org_name:'Acme Cloud',role:'owner',plan:'team'}
const members = [user,{id:2,name:'Maya Chen',role:'engineer'},{id:3,name:'Sam Patel',role:'admin'}]
const dependencies = {
  'api-gateway':['checkout','auth','catalog'], checkout:['payments','inventory'], auth:['redis'],
  catalog:['inventory','redis'],payments:['postgres'],inventory:['postgres'],postgres:[],redis:[],
}
const names = Object.keys(dependencies)
const faults = {
  pool:['postgres','Database connection pool exhausted','P1','Idle sessions are occupying all available database connections.','Release idle sessions and recycle the affected pool.','Pool utilization reached 100%','Acquiring a connection exceeded 5000 ms'],
  timeout:['payments','Payment gateway timeouts','P2','Payment requests are exceeding the upstream timeout.','Switch traffic to the standby payment endpoint.','Gateway timeout on POST /charge','Provider health probe failed'],
  memory:['catalog','Memory pressure on catalog workers','P2','Product cache growth is preventing heap recovery.','Rotate the affected workers and limit cache size.','Frequent garbage collection','Heap at 94% of worker limit'],
  latency:['api-gateway','Elevated API response latency','P2','A sudden burst of traffic has saturated request handlers.','Increase gateway replicas and check tail latency.','Request queue depth above 250','Worker saturation at 98%'],
  inventory:['inventory','Inventory sync delayed','P3','The stock update queue has stalled.','Restart the consumer and replay pending events.','Consumer heartbeat missing','Queue age above 3 minutes'],
  deploy:['checkout','Checkout failures after deployment','P1','The new checkout version cannot read the current order schema.','Roll back to the previous stable release.','Unknown field in order response','Error surge after rollout'],
  dependency:['auth','Authentication dependency unavailable','P2','The authentication cache cannot be reached.','Route reads to the backup cache.','Redis connection refused','Session lookups failing']
}
const iso = (offset=0) => new Date(Date.now()-offset*60000).toISOString()
let next = 1042, incidents = [], events = [], series=[]
function addEvent(service,level,message,latency,time,trace_id){
  events.unshift({service,level,message,latency,time,trace_id})
  events.length = Math.min(events.length,500)
}
function record(i,message,time=iso()) { i.timeline.push({time,message}) }
function simulate(fault,minutes=0) {
  if (fault==='healthy') {
    incidents.filter(i=>i.status!=='resolved').forEach(i=>resolve(i))
    return
  }
  const [service,title,severity,cause,recommendation,...evidence] = faults[fault]
  const created_at = iso(minutes)
  const i = {service,title,severity,cause,recommendation,evidence,created_at,id:++next,action:'none',
    confidence:96-next%9,status:'open',assignee:null,summary:title+' detected on '+service+'. '+cause,timeline:[]}
  record(i,'Detected abnormal error rate on '+service,created_at)
  record(i,'Automated investigation completed',created_at)
  incidents.unshift(i)
  const trace = 'req-'+next.toString(16)+'fe2'
  i.trace_id=trace
  evidence.forEach(m=>addEvent(service,'error',m,1180,created_at,trace))
  addEvent('api-gateway','warn','Slow response from '+service,1220,created_at,trace)
  return i
}
function resolve(i,minutes=0) {
  i.status='resolved'
  i.resolved_at=iso(minutes)
  record(i,'Service recovered · incident resolved',i.resolved_at)
}
function sample(n=0) {
  const time=iso(n)
  const requests=Math.round(1540+Math.sin(n/6)*260+Math.sin(n/2.3)*180+Math.random()*520)
  const active=incidents.filter(i=>time>=i.created_at && (!i.resolved_at || time<i.resolved_at))
  const errors=Math.round(requests*(.002+active.length*(.012+Math.random()*.024)))
  const latency=Math.round(74+Math.random()*58+active.length*(51+Math.random()*40))
  series.push({time,requests,errors,latency})
  series=series.slice(-120)
  const trace='req-'+Math.random().toString(16).slice(2,10)
  addEvent('api-gateway','info','GET /v1/products · 200 OK',latency,time,trace)
  addEvent('catalog','info','Served product listing',latency-32,time,trace)
  active.forEach(i=>addEvent(i.service,'error',i.evidence[n%2],latency*3,time,'fault-'+i.id))
}
resolve(simulate('memory',103),91)
resolve(simulate('deploy',73),67)
const first=simulate('inventory',38)
first.status='investigating'
first.assignee=members[1].name
record(first,'Maya Chen started investigating',iso(31))
simulate('timeout',14)
for(let n=119;n>=0;n--)sample(n)
setInterval(()=>sample(),60000)

export async function demo(path,method='GET',data={}) {
  const url = new URL(path,location.origin)
  const [,resource,id,op] = url.pathname.split('/')
  if(resource==='me')return user
  if(resource==='members')return members
  if(resource==='simulate'){const row=simulate(data.fault);if(row)row.fail=data.fail_verification;sample();return {}}
  if(resource==='overview'){
    const last=series.at(-1)
    const services=names.map((name,j)=>{
      const problem=incidents.find(i=>i.service===name && i.status!=='resolved')
      const status=problem ? (problem.severity==='P1'?'down':'degraded'):'healthy'
      return {name,depends_on:dependencies[name],status,requests:Math.round(last.requests/(1+j/2)),
        errors:problem?Math.round(last.errors/2):0,latency:problem?last.latency*3:Math.round(last.latency/(2+j/3))}
    })
    return {services,incidents,series,mttr:540,mttd:16}
  }
  if(resource==='logs'){
    const p=url.searchParams
    return events.filter(e=>['service','level','trace_id'].every(k=>!p.get(k)||e[k]===p.get(k)) &&
      e.message.toLowerCase().includes((p.get('q')||'').toLowerCase())).sort((a,b)=>b.time.localeCompare(a.time)).slice(0,150)
  }
  if(resource==='incidents'){
    const i=incidents.find(x=>x.id===Number(id))
    if(!i) throw Error('Incident not found')
    if(method==='PATCH'){
      if(data.status==='resolved')resolve(i)
      else if(data.status) i.resolved_at=null
      Object.assign(i,data)
      record(i,user.name+' updated '+Object.entries(data).map(([k,v])=>k+' to '+(v||'unassigned')).join(', '))
    }
    if(op==='comments')record(i,user.name+' · '+data.message)
    if(op==='investigate'){
      if(i.status!=='resolved')i.status='investigating'
      record(i,'Investigation refreshed · '+i.cause)
    }
    if(op==='remediate'){i.action='pending';record(i,'Remediation awaiting approval')}
    if(op==='approve'&&i.fail){i.action='rolled_back';record(i,'Verification failed · rolled back')}
    else if(op==='approve'){i.action='verified';record(i,'Remediation approved and verified');resolve(i);sample()}
    if(op==='reject'){i.action='rejected';record(i,'Remediation rejected')}
    return i
  }
  throw Error('This action requires a connected server.')
}
