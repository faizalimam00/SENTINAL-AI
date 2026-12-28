import test from 'node:test'
import assert from 'node:assert/strict'
import {operations} from '../web/engine/operations.mjs'

function workspace() {
  const state = { plan:'free', threshold:10, retention:7, members:[{name:'Sam'}], audit:[], outbox:[] }
  const call = (path, body, role='owner', method=body ? 'POST' : 'GET') => {
    const url = new URL(path,'https://test.invalid')
    return operations(state, {role, name:'Sam', email:'sam@example.com'}, url.pathname, method, body, url.searchParams)
  }
  const simulate = (fault, extra={}) => {
    const { incidents } = call('/simulate', {fault, ...extra}, 'engineer')
    assert.equal(incidents.length,1)
    return '/incidents/' + incidents[0]
  }
  const ingest = events => call('/ingest', {events}, 'ingest')
  return {state,call,simulate,ingest}
}
test('Each fault yields one traced root. Healthy probes restore all six services', () => {
  const {call,simulate,state} = workspace()
  assert.equal(call('/overview').series.length,24)
  assert.deepEqual(call('/overview').incidents,[])
  for (const key of ['pool','timeout','memory','latency','inventory','deploy','dependency']) {
    const p = simulate(key)
    assert.equal(call(p).candidates[0].runbook,key)
    assert.equal(simulate(key),p)
    assert.equal(call(p).occurrences,2)
    assert.throws(()=>call(p+'/approve',{}), {status:409})
    assert.equal(call(p+'/remediate',{},'engineer').action,'pending')
    state.ops = JSON.parse(JSON.stringify(state.ops))
    assert.equal(call(p+'/approve',{},'admin').action,'verified')
    assert.equal(call(p+'/postmortem').status,'resolved')
    assert.equal(call('/metrics').services.length,6)
    assert.ok(call('/metrics').services.every(s=>s.status==='healthy'))
    assert.throws(()=>call(p+'/approve',{}), {status:409})
  }
  assert.equal(state.outbox.length,14)
})
test('Role checks, rollback, stale approvals and escalation', () => {
  const {call,simulate,state} = workspace()
  assert.throws(()=>call('/simulate',{fault:'deploy'},'analyst'), {status:403})
  const p = simulate('timeout',{fail_verification:'true'})
  state.ops.incidents[0].created_at = '2000-01-01T00:00:00Z'
  assert.ok(call(p).escalated_at)
  assert.throws(()=>call(p,{status:'resolved'},'analyst','PATCH'), {status:403})
  assert.equal(call(p,{assignee:'Sam'},'engineer','PATCH').assignee,'Sam')
  assert.equal(call(p+'/investigate',{},'analyst').status,'investigating')
  assert.equal(state.audit[0].event,'investigate')
  assert.throws(()=>call(p+'/remediate',{},'analyst'), {status:403})
  call(p+'/remediate',{})
  assert.throws(()=>call(p+'/approve',{},'engineer'), {status:403})
  assert.equal(call(p+'/approve',{}).action,'rolled_back')
  assert.equal(state.ops.fault,'timeout')
  call(p+'/remediate',{})
  assert.equal(call(p+'/reject',{}).action,'rejected')
  call(p+'/remediate',{})
  simulate('memory')
  assert.throws(()=>call(p+'/approve',{}), {status:409})
})
test('External evidence is masked, tenant scoped and read-only', () => {
  const {ingest,call,state} = workspace()
  const e = {service:'Order', trace_id:'abc', level:'error', message:'Connection pool exhausted password=hunter2 customer@example.org'}
  assert.throws(()=>ingest(Array(101).fill(e)),{status:422})
  assert.throws(()=>ingest([{...e,source:'simulation'}]),{status:422})
  const p = '/incidents/' + ingest([e]).incidents[0]
  call(p+'/comments',{message:'secret="hello world"'})
  assert.doesNotMatch(JSON.stringify(state),/hello world|hunter2|customer@example/)
  assert.equal(call('/traces/abc').length,1)
  assert.equal(call('/logs?service=Order&q=EXHAUSTED&level=error').length,1)
  assert.throws(()=>call('/logs',undefined,'viewer'),{status:403})
  assert.equal(call(p,undefined,'viewer').trace_id,undefined)
  assert.throws(()=>workspace().call(p),{status:404})
  call('/simulate',{fault:'pool'})
  assert.throws(()=>call(p+'/remediate',{}),{status:409})
})
test('Threshold, baseline, retention and bounded history', () => {
  const {ingest,state,call} = workspace()
  const good = {service:'Cart', message:'checked', latency:10}
  const err = {...good,level:'error',message:'Job 101 failed'}
  state.threshold = 20
  assert.deepEqual(ingest([...Array(9).fill(good),err]).incidents,[])
  assert.equal(ingest([{...good,latency:240}]).incidents.length,1)
  const result = ingest([err])
  assert.deepEqual(ingest([{...err,message:'Job 102 failed'}]).incidents,result.incidents)
  for(let i=0;i<130;i++) ingest([{...err,service:'Cart'+i}])
  assert.equal(call('/overview').incidents.length,40)
  assert.equal(state.ops.events.length,200)
  assert.equal(state.ops.series.length,120)
  state.ops.events[0].time = '1999-01-01T00:00:00Z'
  assert.equal(call('/logs').length,199)
})
test('Byte budget includes multibyte messages and large timelines', () => {
  const {state,ingest,call} = workspace()
  state.plan = 'team'
  ingest(Array.from({length:200}, (_,i)=>({service:'Service'+i,level:'error',message:'中'.repeat(2000)})))
  const size = () => Buffer.byteLength(JSON.stringify(state.ops))
  assert.ok(size() <= 800000)
  assert.equal(state.ops.incidents.length,40)
  const p = '/incidents/' + state.ops.incidents[0].id
  for (let i=0;i<35;i++) call(p+'/comments',{message:'中'.repeat(1490)+i})
  assert.ok(size() <= 800000)
  assert.ok(call(p).timeline.length <= 30)
  assert.match(call(p).timeline.at(-1).message,/34$/)
})
