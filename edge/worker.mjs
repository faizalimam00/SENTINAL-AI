// Single Durable Object for the bounded public preview. Separate identity and tenant records.
import {operations,heartbeat} from '../web/engine/operations.mjs'
const encoder = new TextEncoder()
const now = ()=>new Date().toISOString()
const random = ()=>crypto.randomUUID()+crypto.randomUUID()
const roles = ['viewer','analyst','engineer','admin','owner']
const hex = bytes => Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')
const digest = async text=>hex(await crypto.subtle.digest('SHA-256',encoder.encode(text)))
async function derive(secret,salt){
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),'PBKDF2',false,['deriveBits'])
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:100000,hash:'SHA-256'},key,256))
}
function check(ok,msg='Invalid request',status=422){
  if(!ok)throw Object.assign(new Error(msg),{status})
}
const field=(x,max=70)=>typeof x==='string' && x.trim().length>0 && x.length<=max
const validEmail=x=>field(x,200)&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)
const reply=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}})
const cookie=(value,age=43200)=>({'Set-Cookie':'__Host-sid='+value+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age})
const providers=['github','jira','slack','discord','smtp','webhook'].map(name=>({name,configured:false,enabled:false}))

export default {
  fetch(request,env){
    if(!new URL(request.url).pathname.startsWith('/api/'))return env.ASSETS.fetch(request)
    return env.STORE.get(env.STORE.idFromName('sentinal-v1')).fetch(request)
  }
}

export class Sentinel {
  constructor(ctx){this.ctx=ctx;this.db=ctx.storage}
  async limit(key,max,seconds=60,count=1){
    const k='rate:'+key
    let x=await this.db.get(k)
    if(!x || x.until<=Date.now())x={until:Date.now()+seconds*1000,n:0}
    check((x.n+=count)<=max,'Rate limit reached',429)
    await this.db.put(k,x)
  }
  async alarm(){
    for(const prefix of ['rate:','session:','invite:']){
      let startAfter
      do{
        const batch=await this.db.list({prefix,limit:128,...(startAfter?{startAfter}:{})})
        const expired=[...batch].filter(([,x])=>x.until<=Date.now()).map(([k])=>k)
        if(expired.length)await this.db.delete(expired)
        startAfter=batch.size===128?[...batch.keys()].at(-1):null
      }while(startAfter)
    }
    await this.db.setAlarm(Date.now()+3600000)
  }
  async fetch(req){
    return this.ctx.blockConcurrencyWhile(async()=>{
      try{return await this.route(req)}
      catch(e){
        if(!e.status)console.error('Worker failure',e.name)
        return reply({detail:e.status?e.message:'Unable to process request'},e.status||500)
      }
    })
  }
  async route(req){
    const url=new URL(req.url),path=url.pathname.slice(4),method=req.method
    const db=this.db, get=k=>db.get(k)
    if(path==='/health')return reply({status:'ok',runtime:'cloudflare'})
    const writes={}
    const ip=req.headers.get('CF-Connecting-IP')||'unknown'
    let b={}
    if(method!=='GET'){
      check(path==='/ingest'||req.headers.get('X-Sentinel')==='1','X-Sentinel required',403)
      check(Number(req.headers.get('content-length')??(method==="DELETE"?0:Infinity))<=262144,'Request too large or missing length',413)
      try{b=JSON.parse((await req.text())||'{}')}catch{check(false)}
      check(b&&typeof b==='object'&&!Array.isArray(b))
    }
    const sid=req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-sid=([^;]+)/)?.[1]
    let sessionKey='session:'+await digest(sid||'')
    if(path==='/logout'&&method==='POST'){
      await db.delete(sessionKey)
      return reply({ok:true},200,cookie('',0))
    }
    const signing=method==='POST'&&['/register','/login'].includes(path)
    let user,workspace,token,keyHash,monitorHash
    if(signing){
      if(!await db.getAlarm())await db.setAlarm(Date.now()+3600000)
      await this.limit('auth:'+ip,25,900)
      check(validEmail(b.email)&&field(b.password,128)&&b.password.length>=10,'Use a valid email and 10–128 character password')
      const email=b.email.trim().toLowerCase()
      const address='account:'+email
      const account=await get(address)
      if(path==='/register'){
        await this.limit('register:'+ip,5,900)
        check(!account,'Account unavailable',409)
        check(field(b.name)&&(b.invite||field(b.org_name,80)),'Enter your name and workspace')
        const id=(await get('sequence')||0)+1
        writes.sequence=id
        let role='owner',org=id
        if(b.invite){
          check(field(b.invite,128))
          const inviteKey='invite:'+await digest(b.invite.trim())
          const invite=await get(inviteKey)
          check(invite?.until>Date.now()&&invite.email===email,'Invalid invitation')
          role=invite.role;org=invite.org
          writes[inviteKey]={until:0}
          workspace=await get('org:'+org)
          check(workspace.members.length<25,'Workspace full',409)
        }else{
          workspace={name:b.org_name.trim(),plan:'free',ai:1,threshold:10,retention:7,members:[],keys:[],audit:[],outbox:[],usage:0}
        }
        workspace.members.push({name:b.name.trim(),id,email,role})
        const salt=random()
        writes[address]={org,id,salt,hash:await derive(b.password,salt)}
        user={org,id}
      }else{
        await this.limit('login:'+ip+':'+email,5,900)
        const candidate=await derive(b.password,account?.salt||random())
        check(account&&candidate===account.hash,'Invalid email or password',401)
        user={id:account.id,org:account.org}
      }
      token=random();sessionKey='session:'+await digest(token)
      writes[sessionKey]={...user,until:Date.now()+43200000}
    }else if(path==='/monitors/heartbeat'&&method==='POST'){
      monitorHash=await digest(req.headers.get('authorization')?.match(/^Bearer (sam_[a-f0-9-]+)$/)?.[1]||'')
      user=await get('monitor:'+monitorHash)
      check(user?.org,'Invalid monitor key',401)
    }else if(path==='/ingest'&&method==='POST'){
      keyHash=await digest(req.headers.get('authorization')?.match(/^Bearer (sai_[a-f0-9-]+)$/)?.[1]||'')
      user=await get('token:'+keyHash)
      check(user?.org,'Invalid API key',401)
    }else{
      user=sid&&await get(sessionKey)
      check(user?.until>Date.now(),'Sign in required',401)
    }
    const org=user.org,orgKey='org:'+org
    const s=workspace||await get(orgKey)
    const member=monitorHash?{role:"monitor"}:keyHash?{role:'ingest',email:'SDK',name:'SDK'}:s.members.find(x=>x.id===user.id)
    check(member,'Access denied',403)
    const u={...member,org,org_name:s.name,plan:s.plan}
    const can=role=>check(roles.indexOf(u.role)>=roles.indexOf(role),'Insufficient permissions',403)
    const note=(event,detail='')=>s.audit.unshift({actor:u.email,time:now(),event,detail})
    const save=async()=>{
      s.audit=s.audit.slice(0,80);s.outbox=s.outbox.slice(0,40)
      writes[orgKey]=s
      await db.put(writes)
    }
    if(signing){note('session.start');await save();return reply(u,200,cookie(token))}
    if(monitorHash){
      const m=s.monitors?.find(r=>r.hash===monitorHash&&r.service===b.service)
      check(m,'Invalid monitor key or service',401)
      await this.limit('monitor:'+org+':'+m.id,30)
      const result=heartbeat(s,m,b)
      await save()
      return reply(result)
    }
    if(path==='/monitors'||path.startsWith('/monitors/')){
      const monitors=s.monitors??=[]
      if(path==='/monitors'&&method==='GET'){
        can('engineer')
        await this.limit('monitorList:'+u.id,30)
        return reply(monitors.map(({hash,...m})=>m))
      }
      can('owner')
      await this.limit('monitorChange:'+u.id,15)
      if(path==='/monitors'&&method==='POST'){
        check(typeof b.service==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(b.service),'Invalid service label')
        check(monitors.length<10&&!monitors.some(m=>m.service===b.service),'Duplicate service or monitor limit reached',409)
        const token='sam_'+random(),hash=await digest(token)
        const id=s.monitorCounter=(s.monitorCounter||0)+1
        monitors.push({hash,id,service:b.service,state:'waiting',mode:'manual',incident:null,approved:0,attempted:0,seen:0,auto:false})
        writes['monitor:'+hash]={org}
        note('monitor.created',b.service)
        await save()
        return reply({id,token})
      }
      const m=monitors.find(r=>path==='/monitors/'+r.id)
      check(m,'Unknown monitor',404)
      if(method==='DELETE'){
        s.monitors=monitors.filter(r=>r!==m)
        writes['monitor:'+m.hash]={}
        note('monitor.revoked',m.service)
      }else{
        check(method==='PATCH'&&['auto','paused','manual','approve'].includes(b.mode),'Invalid mode')
        if(b.mode==='approve'){
          const clock=Date.now()/1000
          const row=s.ops?.incidents.find(i=>i.id===m.incident&&i.source==='monitor'&&i.service===m.service&&!i.resolved_at)
          check(m.mode==='manual'&&m.state==='down'&&clock-m.seen<=60&&clock-m.attempted>=600&&
            b.incident===m.incident&&row,'No recent outage eligible for restart',409)
          m.approved=clock+60
          row.timeline.push({message:'Owner approved one restart for 60 seconds',time:now()})
          row.timeline=row.timeline.slice(-30)
        }else{
          m.approved=0
          m.mode=b.mode
        }
        note('monitor.'+b.mode,m.service)
      }
      await save()
      return reply({ok:true})
    }
    if(keyHash){
      check(s.keys.some(k=>k.hash===keyHash),'Key revoked',401)
      check(Array.isArray(b.events)&&b.events.length>0&&b.events.length<=(s.plan==='free'?100:200),'Invalid batch size')
      await this.limit('ingest:'+org,s.plan==='free'?1000:3000,60,b.events.length)
    }else await this.limit(user.id+':'+(method==='GET'?'read':'write'),method==='GET'?120:60)
    if(path==='/me')return reply(u)
    if(path==='/members'&&method==='GET')return reply(s.members)
    const parts=path.split('/'),id=Number(parts[2])
    let result={ok:true}
    if(['settings','integrations','invites','members','keys','export'].includes(parts[1])){
      can('admin')
      if(path==='/settings'&&method==='GET'){
        const {name,plan,ai,threshold,retention,audit,keys,usage}=s
        return reply({id:org,name,plan,ai,threshold,retention,audit,usage,keys:keys.map(({hash,...k})=>k),events:s.ops?.events?.length||0,runtime:'cloudflare'})
      }
      if(path==='/settings'&&method==='PATCH'){
        if(s.plan!==b.plan)can('owner')
        check(['team','free'].includes(b.plan)&&Number.isInteger(b.threshold)&&b.threshold>0&&b.threshold<=100&&
          Number.isInteger(b.retention)&&b.retention>=1&&b.retention<=(b.plan==='free'?7:90),'Check threshold or retention')
        Object.assign(s,{threshold:b.threshold,plan:b.plan,retention:b.retention,ai:Number(!!b.ai)})
        note('settings',s.plan)
      }else if(path==='/integrations'&&method==='GET')return reply({providers,outbox:s.outbox})
      else if(path==='/export'&&method==='GET'){
        await this.limit('export:'+org,5)
        return reply({events:s.ops?.events||[],incidents:s.ops?.incidents||[],audit:s.audit})
      }else if(path==='/invites'&&method==='POST'){
        check(validEmail(b.email)&&roles.slice(0,4).includes(b.role))
        const email=b.email.toLowerCase().trim()
        check(!await get('account:'+email),'Use an email without an existing account',409)
        result={token:random()}
        writes['invite:'+await digest(result.token)]={org,email,role:b.role,until:Date.now()+86400000}
        note('invite',email)
      }else if(parts[1]==='members'&&method==='PATCH'){
        const target=s.members.find(m=>m.id===id)
        check(target&&target.role!=='owner'&&target.id!==u.id&&roles.slice(0,4).includes(b.role),'Cannot change member',403)
        target.role=b.role;note('role',target.email+' '+b.role)
      }else if(parts[1]==='keys'&&['POST','DELETE'].includes(method)){
        if(parts.length>2){
          const old=s.keys.find(k=>k.id===id)
          check(old,'Key missing',404)
          s.keys=s.keys.filter(k=>k!==old)
          writes['token:'+old.hash]={}
          note('key.revoke',old.name)
        }
        if(method==='POST'){
          check(field(b.name,64)&&s.keys.length<20,'Provide a label. Maximum 20 keys')
          result={token:'sai_'+random()}
          const hash=await digest(result.token)
          writes['token:'+hash]={org}
          s.keys.push({hash,id:Date.now(),created:now(),name:b.name})
          note('key.create',b.name)
        }
      }else check(false,'Unsupported action',404)
    }else{
      if(path.endsWith('/investigate')){
        await this.limit('investigate:'+org,5)
        s.usage++
      }
      result=operations(s,u,path,method,b,url.searchParams)
      check(result!==undefined,'Route unavailable',404)
    }
    await save()
    return reply(result)
  }
}
