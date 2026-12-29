import assert from 'node:assert/strict'
import {Sentinel} from '../edge/worker.mjs'
const store=new Map()
const storage={
  async get(k){return structuredClone(store.get(k))},
  async put(k,v){
    if(typeof k==='string')store.set(k,structuredClone(v))
    else for(const [key,val] of Object.entries(k))store.set(key,structuredClone(val))
  },
  async delete(k){store.delete(k)},
  async getAlarm(){return null}, async setAlarm(){}
}
const server=new Sentinel({storage,blockConcurrencyWhile:fn=>fn()})
let cookie=''
async function req(path,data,status=200,method=data?'POST':'GET',headers={}){
  const body=JSON.stringify(data)
  const r=await server.fetch(new Request('https://test.invalid/api/'+path,{
    method,body,headers:{cookie,'X-Sentinel':'1',...(body?{'content-length':Buffer.byteLength(body)}:{}),...headers}
  }))
  const result=await r.json()
  assert.equal(r.status,status,path+' '+JSON.stringify(result).slice(0,180))
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
  return result
}
const user={email:'test@example.org',name:'Owner',password:'secret test value',org_name:'Alpha'}
await req('me',undefined,401)
await req('register',user)
const owner=cookie
await req('overview')
await req('simulate',{fault:'pool'})
const id=(await req('overview')).incidents[0].id
await req('incidents/'+id+'/investigate',{})
await req('incidents/'+id+'/remediate',{})
await req('incidents/'+id+'/approve',{})
assert.equal((await req('incidents/'+id)).action,'verified')
const key=await req('keys',{name:'SDK'})
const {keys}=await req('settings')
assert.equal(keys[0].hash,undefined)
const auth={authorization:'Bearer '+key.token}
const batch={events:[{service:'test',message:'sam_1234567890abcdef1234567890abcdef'}]}
await req('ingest',batch,200,'POST',auth)
assert.equal((await req('logs?service=test'))[0].message,'[REDACTED]')
await req('keys/'+keys[0].id,{},200,'DELETE')
await req('ingest',batch,401,'POST',auth)
const email='viewer@example.org'
const {token}=await req('invites',{email,role:'viewer'})
await req('register',{...user,email,invite:token})
await req('settings',undefined,403)
await req('monitors',{service:'demo'},403)
await req('monitors',undefined,403)
await req('logs',undefined,403)
await req('simulate',{fault:'pool'},403)
await req('register',{...user,email:'other@example.org'})
assert.equal((await req('overview')).incidents.length,0)
await req('logout',{})
await req('login',user)
assert.equal((await req('members')).length,2)
await req('logout',{})
await req('me',undefined,401)
cookie=owner
assert.equal((await req('me')).role,'owner')
console.log('Worker auth, RBAC, isolation, SDK and verification passed')

// A monitor credential can only report its own service state.
const monitor=await req('monitors',{service:'cart'})
const path='monitors/'+monitor.id
const monitorHeaders={authorization:'Bearer '+monitor.token}
const beat=(state='down',auto=false)=>req('monitors/heartbeat',{state,service:'cart',auto},200,'POST',monitorHeaders)
await req('monitors/heartbeat',{state:'down',service:'cart'},401,'POST',auth)
await req('monitors/heartbeat',{state:'down',service:'wrong'},401,'POST',monitorHeaders)
assert.equal((await beat()).restart,false)
let mon=(await req('monitors'))[0]
assert.equal(mon.hash,undefined)
await req(path,{mode:'approve',incident:mon.incident+1},409,'PATCH')
await req(path,{mode:'approve',incident:mon.incident},200,'PATCH')
assert.equal((await beat()).restart,true)
assert.equal((await beat()).restart,false)
await beat('healthy')
assert.equal((await req('incidents/'+mon.incident)).action,'verified')
await req(path,{mode:'auto'},200,'PATCH')
assert.equal((await beat('down',true)).restart,false)
await req(path,{},200,'DELETE')
await req('monitors/heartbeat',{state:'down',service:'cart'},401,'POST',monitorHeaders)
const next=await req('monitors',{service:'checkout'})
const creds={authorization:'Bearer '+next.token}
const nextBeat=(state,auto)=>req('monitors/heartbeat',{service:'checkout',state,auto},200,'POST',creds)
await req('monitors/'+next.id,{mode:'auto'},200,'PATCH')
assert.equal((await nextBeat('down',false)).restart,false)
assert.equal((await nextBeat('down',true)).restart,true)
assert.equal((await nextBeat('failed',true)).state,'failed')
assert.equal((await nextBeat('down',true)).restart,false)
console.log('Real recovery authorization and lockout passed')
