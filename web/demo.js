// Disposable tenant. The same code validates events and gates recovery on Workers.
import {operations} from './engine/operations.mjs'
const user={id:1,name:'Alex Morgan',email:'alex@example.test',org:1,org_name:'Acme Cloud',role:'owner',plan:'team'}
const members=[user,{id:2,name:'Maya Chen',role:'engineer'},{id:3,name:'Sam Patel',role:'admin'}]
const state={members,plan:'team',threshold:10,retention:7,audit:[],outbox:[]}

function call(path,method='GET',body,clock) {
  const url=new URL(path,'https://demo.invalid')
  const result=operations(state,user,url.pathname,method,body,url.searchParams,clock)
  if(result===undefined)throw Error('This action requires a connected server.')
  return structuredClone(result)
}

// Advance a private clock through two recoveries and one open incident.
let at=Date.now()-300000
function post(path,data){return call(path,'POST',data,at)}
for(const fault of ['memory','deploy','timeout']){
  for(let i=0;i<5;i++){
    call('/overview','GET',undefined,at)
    at+=11000
  }
  const {incidents:[id]}=post('/simulate',{fault,count:2})
  const path='/incidents/'+id
  at+=6000
  call(path,'PATCH',{assignee:'Maya Chen'},at)
  if(fault!=='timeout'){
    at+=13000
    post(path+'/remediate',{})
    at+=19000
    post(path+'/approve',{})
  }
  at+=17000
}
export async function demo(path,method='GET',body) {
  if(path==='/me')return user
  if(path==='/members')return members
  return call(path,method,body)
}
