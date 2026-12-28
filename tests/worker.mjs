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
const batch={events:[{service:'test',message:'ok'}]}
await req('ingest',batch,200,'POST',auth)
await req('keys/'+keys[0].id,{},200,'DELETE')
await req('ingest',batch,401,'POST',auth)
const email='viewer@example.org'
const {token}=await req('invites',{email,role:'viewer'})
await req('register',{...user,email,invite:token})
await req('settings',undefined,403)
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
