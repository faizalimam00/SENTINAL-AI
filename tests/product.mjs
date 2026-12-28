import assert from 'node:assert/strict'
import test from 'node:test'
import {demo} from '../web/demo.js'
import {example,ordered,parseInput,latencyView,traceReport} from '../web/lab.mjs'
import {operations,analyzeTrace} from '../web/engine/operations.mjs'
import {summary,responseWindow,queue} from '../web/handoff.mjs'

test('The actual demo recovers, and verification failure preserves the incident',async()=>{
  const open=(await demo('/overview')).incidents.filter(i=>i.status==='open')
  assert.equal(open.length,1)
  assert.equal(open[0].service,'Payment')
  const endpoint='/incidents/'+open[0].id
  assert.equal((await demo(endpoint+'/investigate','POST',{})).status,'investigating')
  await demo(endpoint+'/remediate','POST',{})
  assert.equal((await demo(endpoint+'/approve','POST',{})).action,'verified')
  const {incidents:[id]}=await demo('/simulate','POST',{fault:'deploy',fail_verification:'true'})
  const url='/incidents/'+id
  await demo(url+'/remediate','POST',{})
  assert.equal((await demo(url+'/approve','POST',{})).action,'rolled_back')
  assert.notEqual((await demo(url)).status,'resolved')
})

test('Input parser separates JSON traces, including newline-delimited records',()=>{
  const good=example('Healthy checkout'),bad=example('Payment timeout')
  for(const input of [JSON.stringify([...good,...bad]),JSON.stringify({events:[...good,...bad]}),
    [...good,...bad].map(x=>JSON.stringify(x)).join('\n')]){
    const [healthy,failing]=analyzeTrace(parseInput(input))
    assert.equal(healthy.findings.length,0)
    assert.deepEqual(failing.findings.map(x=>x.service),['Payment'])
    assert.match(traceReport(failing),/Provider request timed out/)
    assert.match(traceReport(failing),/Isolation Forest/)
  }
  assert.equal(analyzeTrace(example('Slow shipment'))[0].findings[0].service,'Shipping')
})

test('Lab rejects oversized and malformed input, masks secrets and escapes markup',()=>{
  assert.throws(()=>parseInput('☁'.repeat(100000)),/256 KiB/)
  assert.throws(()=>parseInput('{}\nbad'),/line 2/)
  assert.throws(()=>parseInput('[]'),/200/)
  assert.throws(()=>analyzeTrace(parseInput('{"service":"Test"}')),/Span 1/)
  const [r]=analyzeTrace([{service:'A',message:'<img> password=testvalue',level:'error'}])
  assert.doesNotMatch(traceReport(r),/testvalue/)
  assert.match(latencyView(r.spans),/&#60;img&#62;/)
  assert.match(r.findings[0].cause,/unconfirmed/)
})

test('Hierarchy visits every span once even when IDs cycle or parents are missing',()=>{
  const rows=[{span_id:'a',parent_id:'b'},{span_id:'b',parent_id:'a'},{span_id:'c',parent_id:'d'}]
  assert.equal(new Set(ordered(rows).map(r=>r.span)).size,3)
})

test('Handoff orders by urgency, marks overdue, omits resolved items',()=>{
  const now=Date.now()
  const a={id:1,title:'Checkout',status:'open',severity:'P1',created_at:new Date(now-15000).toISOString()}
  const b={...a,id:2,title:'Cart',severity:'P0',created_at:new Date(now-65000).toISOString()}
  const cases=[a,b,{...a,id:3,status:'resolved',title:'Old'}]
  assert.equal(responseWindow(a,now),'4m 45s left')
  assert.equal(responseWindow(b,now),'Overdue')
  assert.deepEqual(queue(cases).map(i=>i.id),[2,1])
  const text=summary(cases,'Test',now)
  assert.match(text,/2 active/)
  assert.doesNotMatch(text,/Old/)
})

test('SDK and simulator stay distinct even with colliding service names',()=>{
  const state={members:[],audit:[],outbox:[],threshold:10,plan:'free',retention:7}
  const user={role:'owner'}
  const call=(path,source)=>operations(state,user,path,'GET',{},new URLSearchParams({source}))
  operations(state,user,'/simulate','POST',{fault:'pool'})
  operations(state,{role:'ingest'},'/ingest','POST',{events:[{service:'Order',message:'API fault',level:'error',latency:811}]})
  const live=call('/overview','ingest')
  assert.equal(live.services.length,1)
  assert.equal(live.services[0].latency,811)
  assert.equal(live.incidents.length,1)
  assert.equal(live.series.length,1)
  assert.equal(call('/logs','ingest').length,1)
  assert.equal(call('/overview','simulation').services.length,6)
  assert.equal(call('/overview','simulation').incidents[0].source,'simulation')
})
