import assert from 'node:assert/strict'
import {test} from 'node:test'
import {analyzeTrace, operations} from '../web/engine/operations.mjs'

const span = (trace_id, span_id, service, level, latency, message, parent_id = null) =>
  ({trace_id, span_id, service, level, latency, message, parent_id})
const replay = rows => analyzeTrace(rows)[0].findings
const services = findings => findings.map(f => f.service).sort()

const inventoryPool = [
  span('inventory-pool', '0', 'Inventory', 'error', 1845, 'Connection pool exhausted')
]
const repeatedOrder = [
  span('repeat', 'g', 'Gateway', 'error', 3350, 'Aggregation unsuccessful'),
  span('repeat', 'a', 'Order', 'error', 3100, 'Order A request failed', 'g'),
  span('repeat', 'b', 'Order', 'error', 900, 'Order B storage failed', 'g'),
  span('repeat', 'p', 'Payment', 'error', 3000, 'Charge call failed', 'a')
]
test('a matching signature cannot attribute another service’s runbook', () => {
  const [finding] = replay(inventoryPool)
  assert.equal(finding.service, 'Inventory')
  assert.equal(finding.runbook, null)
  assert.match(finding.cause, /^Inventory .*Trigger unconfirmed\.$/)
})
test('known signature on the matching service still receives its runbook', () => {
  const [finding] = replay([
    span('order-pool', '0', 'Order', 'error', 1845, 'Connection pool exhausted')
  ])
  assert.equal(finding.runbook, 'pool')
  assert.equal(finding.confidence, 94)
})
test('root selection keeps an independent repeated-service sibling', () => {
  const findings = replay(repeatedOrder)
  assert.deepEqual(services(findings), ['Order', 'Payment'])
  assert.match(findings.find(f => f.service === 'Order').evidence[0], /Order B storage failed/)
  assert.deepEqual(services(replay([...repeatedOrder].reverse())), ['Order', 'Payment'])
})
test('unknown payment failure localizes downstream without inventing a cause', () => {
  const findings = replay([
    span('checkout', 'g', 'Gateway', 'error', 3321, 'POST /checkout failed'),
    span('checkout', 'o', 'Order', 'error', 3260, 'Charge RPC returned deadline exceeded', 'g'),
    span('checkout', 'p', 'Payment', 'error', 3180, 'Processor did not respond before deadline', 'o')
  ])
  assert.deepEqual(services(findings), ['Payment'])
  assert.equal(findings[0].runbook, null)
  assert.match(findings[0].cause, /Trigger unconfirmed/)
})
test('separate downstream failures remain visible', () => {
  const findings = replay([
    span('siblings', 'o', 'Order', 'error', 2841, 'Order processing failed'),
    span('siblings', 'i', 'Inventory', 'error', 1552, 'Stock reservation did not complete', 'o'),
    span('siblings', 's', 'Shipping', 'error', 1220, 'Rate retrieval returned 502', 'o'),
    span('siblings', 'p', 'Payment', 'info', 107, 'Charge authorized', 'o')
  ])
  assert.deepEqual(services(findings), ['Inventory', 'Shipping'])
})
test('healthy sibling does not suppress a parent’s independent failure', () => {
  const findings = replay([
    span('healthy-sibling', 'g', 'Gateway', 'error', 1829, 'Invalid content returned to client'),
    span('healthy-sibling', 'o', 'Order', 'info', 115, 'Order prepared', 'g'),
    span('healthy-sibling', 'p', 'Payment', 'info', 85, 'Authorization approved', 'o')
  ])
  assert.deepEqual(services(findings), ['Gateway'])
})
test('warning-only downstream slowdown remains a finding', () => {
  const findings = replay([
    span('warn', 'g', 'Gateway', 'warn', 1326, 'Checkout response slow'),
    span('warn', 'o', 'Order', 'warn', 1260, 'Order still processing', 'g'),
    span('warn', 's', 'Shipping', 'warn', 1190, 'Quote lookup took longer than expected', 'o')
  ])
  assert.deepEqual(services(findings), ['Shipping'])
})
test('healthy traces produce no findings', () => {
  assert.deepEqual(replay([
    span('healthy', 'g', 'Gateway', 'info', 187, 'Checkout successful'),
    span('healthy', 'o', 'Order', 'info', 146, 'Order created', 'g'),
    span('healthy', 'p', 'Payment', 'info', 120, 'Charge authorized', 'o')
  ]), [])
  assert.deepEqual(replay([span('healthy-report', 'r', 'Reporting', 'info', 550, 'Monthly export generated')]), [])
})
test('same span IDs in other traces cannot suppress independent roots', () => {
  const findings = analyzeTrace([
    span('one', 'x', 'Inventory', 'error', 1000, 'Unexpected storage failure'),
    span('two', 'x', 'Gateway', 'error', 1700, 'Checkout failed'),
    span('two', 'y', 'Payment', 'error', 1600, 'Charge rejected', 'x')
  ])
  assert.deepEqual(findings.map(t => [t.id, services(t.findings)]),
    [['one', ['Inventory']], ['two', ['Payment']]])
})
test('live ingestion uses the same attribution and preserves independent causes', () => {
  const now = Date.parse('2026-12-29T07:00:00Z')
  const state = {plan:'free', threshold:10, retention:7, outbox:[], audit:[],
    ops:{fault:'healthy',revision:0,fail:false,eventId:0,incidentId:0,events:[],latest:[],series:[],incidents:[],tick:now}}
  const result = operations(state, {role:'ingest'}, '/ingest', 'POST',
    {events:[...inventoryPool, ...repeatedOrder]}, new URLSearchParams(), now)
  assert.equal(result.accepted, 5)
  assert.deepEqual(services(state.ops.incidents), ['Inventory', 'Order', 'Payment'])
  assert.equal(state.ops.incidents.find(i => i.service === 'Inventory').runbook, null)
  assert.match(state.ops.incidents.find(i => i.service === 'Order').evidence[0], /Order B storage failed/)
})

