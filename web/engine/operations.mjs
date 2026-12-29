import {margin} from './forest.mjs'
// Tenant-local operations. The caller authenticates sessions and ingestion keys,
// and atomically commits the resulting state after a successful request.
const services = Object.freeze({
  Gateway: [9, 'POST /checkout', ['Auth', 'Order']],
  Auth: [15, 'Validate session', []],
  Order: [11, 'Create order', ['Inventory', 'Payment', 'Shipping']],
  Inventory: [23, 'Reserve stock', []],
  Payment: [42, 'Authorize charge', []],
  Shipping: [30, 'Quote shipment', []]
})
// service, signature, added latency, cpu, memory, cause, remedy, optional level
const faults = Object.freeze({
  pool: ['Order', 'Connection pool exhausted', 1300, 63, 59,
    'Order exhausted its database connection pool', 'Recycle idle database connections'],
  timeout: ['Payment', 'Provider request timed out', 3000, 52, 57,
    'The payment provider exceeded the request deadline', 'Switch to the standby payment adapter'],
  memory: ['Auth', 'Heap near limit', 520, 88, 98,
    'Auth heap pressure stalled session validation', 'Restart one Auth replica and clear its session cache', 'warn'],
  latency: ['Shipping', 'Quote queue saturated', 1200, 96, 53,
    'Shipping queue saturation delayed quotes', 'Add a Shipping worker', 'warn'],
  inventory: ['Inventory', 'Stock lock conflict', 390, 76, 58,
    'Concurrent reservations contended for the stock lock', 'Release stale reservation locks'],
  deploy: ['Gateway', 'Release v2 route mismatch', 18, 41, 44,
    'Gateway release v2 broke checkout routing', 'Revert Gateway to release v1'],
  dependency: ['Shipping', 'Carrier upstream unavailable', 1010, 38, 52,
    'The external carrier dependency is unavailable', 'Enable cached carrier quotes']
})

function check(condition, message, status = 422) {
  if (!condition) throw Object.assign(new Error(message), { status })
}
const iso = ms => new Date(ms).toISOString()
const uuid = () => crypto.randomUUID().replaceAll('-', '')
const mean = values => values.reduce((a,b) => a + b, 0) / (values.length || 1)
const jitter = n => Math.floor(Math.random() * n)

function traffic(fault, count) {
  const problem = faults[fault], rows = []
  function span(service, parent_id, trace_id) {
    const [base, operation, dependencies] = services[service]
    const row = { service, trace_id, parent_id, span_id: uuid().slice(0,16),
      level: 'info', latency: base + jitter(11), cpu: 18 + jitter(27), memory: 32 + jitter(27) }
    let message = 'completed'
    if (problem?.[0] === service) {
      message = problem[1]
      row.latency += problem[2]
      row.cpu = problem[3]
      row.memory = problem[4]
      row.level = problem[7] || 'error'
    } else {
      for (const dep of dependencies) {
        const child = span(dep, row.span_id, trace_id)
        row.latency += child.latency
        if (child.level === 'info') continue
        row.level = child.level
        message = 'Downstream ' + dep + (row.level === 'error' ? ' failed' : ' slow')
        if (row.level === 'error') break
      }
    }
    row.message = operation + ' | ' + message
    rows.push(row)
    return row
  }
  for (let i = 0; i < count; i++) span('Gateway', null, uuid())
  return rows
}

function redact(text) {
  const mask = '[REDACTED]'
  return text
    .replace(/-----BEGIN [^\n]*?PRIVATE KEY-----.*?(?:-----END [^\n]*?PRIVATE KEY-----|$)/gis, mask)
    .replace(/\b(?:set-cookie|cookie|authorization)\s*:\s*[^\r\n]+/gi, mask)
    .replace(/\b(?:bearer|basic)\s+[^\s,;"']+/gi, mask)
    .replace(/:\/\/[^/\s@]+:[^/\s@]+@/g, '://' + mask + '@')
    .replace(/\b[\w-]*(?:password|passwd|pwd|secret|token|api[-_ ]?key|authorization|cookie|credential|private[-_ ]?key|card[-_ ]?(?:number|no)|cvv|ssn|email|phone)[\w-]*["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;}]+)/gi, mask)
    .replace(/\b[\w.+-]+@[\w.-]+\.[\w-]+\b/g, mask)
    .replace(/\b(?:\d[ -]?){12,18}\d\b|\b\d{3}-\d{2}-\d{4}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/g, mask)
    .replace(/\b(?:sk-|sam_|sai_|gh[pousr]_|AKIA|eyJ)[\w.\-]{12,}/gi, mask)
}

function fields(obj, keys) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k => keys.includes(k)), 'Invalid request fields')
}
function string(value, max) {
  check(typeof value === 'string' && value.trim() && value.length <= max, 'Invalid text')
  return redact(value.trim())
}
function event(row) {
  fields(row, ['service','message','latency','level','trace_id','span_id','parent_id','cpu','memory'])
  const id = (value, max = 128) => {
    check(typeof value === 'string' && /^[a-zA-Z0-9_.:-]+$/.test(value), 'Invalid identifier')
    return string(value, max)
  }
  const { level = 'info', latency = 0, cpu = null, memory = null } = row
  check(['info','warn','error'].includes(level), 'Invalid log level')
  check(Number.isFinite(latency) && latency >= 0 && latency <= 3600000, 'Invalid latency')
  for (const n of [cpu, memory]) check(n === null || (Number.isFinite(n) && n >= 0 && n <= 100), 'Invalid resource usage')
  return { service: id(row.service, 64), message: string(row.message, 2000), level, latency, cpu, memory,
    trace_id: row.trace_id === undefined || row.trace_id === '' ? uuid() : id(row.trace_id),
    span_id: row.span_id == null ? null : id(row.span_id), parent_id: row.parent_id == null ? null : id(row.parent_id) }
}

function rank(service, evidence) {
  const candidates = []
  for (const [runbook, rule] of Object.entries(faults)) {
    const [target, signature] = rule
    // A signature alone cannot justify another service's cause or runbook.
    if (target !== service) continue
    const [cause, recommendation] = rule.slice(5)
    const citations = evidence.flatMap((line, i) => line.toLowerCase().includes(signature.toLowerCase()) ? [i+1] : [])
    if (citations.length) candidates.push({ runbook, cause, recommendation, citations, confidence: 94 })
  }
  candidates.sort((a,b) => b.confidence - a.confidence)
  candidates.push({ cause: service + ' performance or availability regression. Trigger unconfirmed.',
    recommendation: 'Inspect the affected trace, saturation and recent releases.',
    confidence: candidates.length ? 20 : 42, citations: [1], runbook: null })
  return candidates
}

function groups(rows) {
  const map = new Map()
  for (const row of rows) {
    if (!map.has(row.service)) map.set(row.service, [])
    map.get(row.service).push(row)
  }
  return map
}
function aggregate(rows) {
  return { requests: rows.length, errors: rows.filter(r => r.level === 'error').length,
    latency: +mean(rows.map(r => r.latency)).toFixed(1) }
}
function detect(batches, history, threshold) {
  const suspects = [], parents = new Set()
  for (const [service, rows] of batches) {
    const latency = rows.map(r => r.latency).sort((a,b) => a-b)[Math.ceil(rows.length * .95)-1]
    const { errors } = aggregate(rows), rate = +(100 * errors / rows.length).toFixed(2)
    const reasons = []
    const baseline = (history.get(service) || []).slice(0,60).map(r => r.latency)
    const avg = mean(baseline), deviation = Math.sqrt(mean(baseline.map(x => (x-avg)**2)))
    const zScore = value => (value - avg) / Math.max(15, deviation)
    const spikes = value => value >= 180 && baseline.length >= 8 && zScore(value) >= 4
    if (errors && rate >= threshold) reasons.push(`Error rate ${rate}% (${errors}/${rows.length})`)
    if (latency >= 750) reasons.push(`p95 latency ${latency} ms`)
    else if (spikes(latency)) reasons.push(`Latency spike ${latency} ms (${zScore(latency).toFixed(1)}σ above baseline)`)
    const cpu = Math.max(...rows.map(r => r.cpu)), memory = Math.max(...rows.map(r => r.memory))
    if (cpu >= 90 || memory >= 90) reasons.push(`Resource pressure (CPU ${cpu}%, memory ${memory}%)`)
    const score = margin([latency,rate,cpu||34,memory||47])
    if (score < 0 && (reasons.length || latency >= 300 || Math.max(cpu,memory) >= 80)) reasons.push("Isolation Forest outlier (margin " + score.toFixed(3) + ")")
    if (!reasons.length) continue

    // Preserve each abnormal span until causal filtering is complete. In
    // particular, a slow propagated span must not hide an independent sibling
    // belonging to the same service. Healthy siblings are not causal evidence.
    const examples = rows.filter(r => r.level !== 'info' || r.latency >= 750 ||
      spikes(r.latency) || r.cpu >= 90 || r.memory >= 90 ||
      (score < 0 && (r.latency >= 300 || Math.max(r.cpu,r.memory) >= 80)))
    for (const sample of examples) {
      if (sample.parent_id) parents.add(sample.trace_id + '/' + sample.parent_id)
      suspects.push({ service, sample, reasons, score, severity: rate >= 50 || latency >= 2500 ? 'P1' : 'P2' })
    }
  }
  // Filter propagated spans, not one representative from each service. For
  // cyclic/malformed traces, retain candidates rather than silencing the trace.
  const roots = suspects.filter(({sample:r}) => !r.span_id || !parents.has(r.trace_id + '/' + r.span_id))
  const rootTraces = new Set(roots.map(r => r.sample.trace_id))
  const rootCandidates = suspects.filter(r => !rootTraces.has(r.sample.trace_id)).concat(roots)
  // Retain the existing one-finding-per-service contract only AFTER filtering.
  // Prefer explicit error/warning evidence to a slow info span, then latency.
  const byService = new Map()
  for (const candidate of rootCandidates) {
    const previous = byService.get(candidate.service)
    const explicit = candidate.sample.level !== 'info', priorExplicit = previous?.sample.level !== 'info'
    if (!previous || (explicit && !priorExplicit) ||
      (explicit === priorExplicit && candidate.sample.latency >= previous.sample.latency)) {
      byService.set(candidate.service, candidate)
    }
  }
  return [...byService.values()]
}

function note(row, message, time) {
  row.timeline.push({ message, time })
  row.timeline = row.timeline.slice(-30)
}
function notify(state, row, label, created_at) {
  state.outbox.unshift({ id: uuid(), title: label + ' #' + row.id + ' · ' + row.title,
    message: row.summary, provider: 'local', status: 'delivered', attempts: 1, created_at })
  state.outbox.splice(50)
}
function record(state, rows, source, time, scan = true) {
  const op = state.ops, batches = groups(rows)
  const history = groups(op.events.filter(r => r.source === source && r.level === 'info'))
  op.series.push({ time, source, ...aggregate(rows) })
  op.series = op.series.slice(-120)
  op.events = rows.map(r => ({ ...r, source, time, id: ++op.eventId })).reverse().concat(op.events).slice(0,200)
  const latest = new Map(op.latest.map(r => [(r.source||'simulation')+'/'+r.name, r]))
  for (const [name, values] of batches) {
    const stats = aggregate(values)
    const degraded = values.some(r => r.level !== 'info' || r.latency >= 750 || r.cpu >= 90 || r.memory >= 90)
    const status = stats.errors === values.length ? 'down' : degraded ? 'degraded' : 'healthy'
    latest.delete(source+'/'+name)
    latest.set(source+'/'+name, { name, source, time, status, ...stats, cpu: values[0].cpu, memory: values[0].memory,
      depends_on: Object.hasOwn(services, name) ? [...services[name][2]] : [] })
  }
  op.latest = [...latest.values()].slice(-200)
  const incidents = []
  const revision = source === 'simulation' ? op.revision : null
  for (const {service, sample, reasons, severity} of scan ? detect(batches, history, state.threshold ?? 10) : []) {
    const cluster = sample.message.toLowerCase().replace(/\b(?:\d+|[a-f0-9-]{8,})\b/g, '#').slice(0,180)
    const existing = op.incidents.find(r => r.status !== 'resolved' && r.source === source &&
      r.service === service && r.cluster === cluster)
    if (existing) {
      existing.occurrences++
      existing.last_seen = time
      existing.revision = revision
      incidents.push(existing.id)
      continue
    }
    const evidence = [service + ' · ' + sample.message.slice(0,300), ...reasons, 'Trace ' + sample.trace_id + ' at ' + time]
    const {runbook, cause, recommendation, confidence} = rank(service, evidence)[0]
    const title = service + ' · ' + (runbook ? faults[runbook][1] : reasons[0].startsWith('Error') ? 'Error rate elevated' : 'Performance anomaly')
    const row = { id: ++op.incidentId, service, title, severity, source, cluster, revision, evidence,
      trace_id: sample.trace_id, runbook, cause, recommendation, confidence, summary: reasons.join(' · '),
      created_at: time, first_seen: time, last_seen: time, escalated_at: null, resolved_at: null,
      status: 'open', assignee: null, action: 'none', occurrences: 1, timeline: [] }
    note(row, 'Detected from ' + source + '. ' + row.summary, time)
    notify(state, row, severity + ' opened', time)
    op.incidents.unshift(row)
    incidents.push(row.id)
  }
  op.incidents.splice(40)
  return { accepted: rows.length, incidents: incidents.filter(id => op.incidents.some(r => r.id === id)) }
}

// Workers have no resident timer. Refresh on demand, without synthesizing
// downtime history or replaying events for an unattended workspace.
function refresh(state, now) {
  if (!state.ops) {
    state.ops = { fault:'healthy', revision:0, fail:false, eventId:0, incidentId:0,
      events:[], latest:[], series:[], incidents:[], tick:now }
    for (let i=23; i>=0; i--) record(state, traffic('healthy', 1 + i%4), 'simulation', iso(now-i*10000), false)
  }
  const op = state.ops, cutoff = iso(now - (state.retention || 7) * 86400000)
  for (const key of ['events','latest','series']) op[key] = op[key].filter(r => r.time >= cutoff)
  op.incidents = op.incidents.filter(r => (r.resolved_at || r.last_seen) >= cutoff)
  if (now - op.tick >= 10000) {
    record(state, traffic(op.fault, 1 + jitter(4)), 'simulation', iso(now))
    op.tick = now
  }
  for (const r of op.incidents) {
    const minutes = {P0:1,P1:5,P2:15,P3:60,P4:240}[r.severity]
    if (r.status !== 'open' || r.escalated_at || now - Date.parse(r.created_at) < minutes * 60000) continue
    r.severity = 'P' + Math.max(0, +r.severity[1] - 1)
    r.escalated_at = iso(now)
    note(r, `Unacknowledged after ${minutes} minutes. Escalated to ${r.severity}.`, iso(now))
    notify(state, r, 'Escalation', iso(now))
  }
  return op
}

function visible({cluster, revision, timeline, ...row}, viewer) {
  if (viewer) {
    delete row.trace_id
    row.evidence = row.evidence.slice(1,-1)
  }
  return row
}
function detail(op, row, viewer) {
  const result = visible(row, viewer)
  result.timeline = row.timeline
  result.similar = op.incidents.filter(r => r !== row && r.service === row.service && r.source === row.source)
    .sort((a,b) => Number(b.cluster === row.cluster) - Number(a.cluster === row.cluster))
    .slice(0,3).map(({id,title,status,cause,recommendation}) => ({id,title,status,cause,recommendation}))
  if (!viewer) result.candidates = rank(row.service, row.evidence)
  return result
}
function resolve(state, row, time) {
  row.status = 'resolved'
  row.resolved_at = time
  if (row.action === 'pending') row.action = 'none'
  notify(state, row, 'Resolved', time)
}
function patch(state, row, body, time) {
  fields(body, ['status','severity','assignee'])
  const { status, severity, assignee } = body
  check(Object.keys(body).length, 'No changes provided')
  if (status !== undefined) check(['open','acknowledged','investigating','resolved'].includes(status), 'Invalid status')
  if (severity !== undefined) check(['P0','P1','P2','P3','P4'].includes(severity), 'Invalid severity')
  const changes = []
  if (assignee !== undefined) {
    check(assignee === '' || assignee === null || state.members.some(m => m.name === assignee), 'Choose a workspace member')
    row.assignee = assignee || null
    changes.push(assignee ? 'Assigned to ' + assignee : 'Unassigned')
  }
  if (severity) {
    row.severity = severity
    changes.push('Severity ' + severity)
  }
  if (status) {
    if (status === 'resolved') resolve(state, row, time)
    else row.status = status
    changes.push('Status ' + status)
  }
  return changes.join(' · ')
}
function runbook(state, row, action, time) {
  const op = state.ops
  check(row.source === 'simulation' && row.revision === op.revision &&
    Object.hasOwn(faults, row.runbook) && row.runbook === op.fault,
    'No matching active simulation. External telemetry is read-only.', 409)
  if (action === 'remediate') {
    check(row.action !== 'pending', 'Already awaiting approval', 409)
    row.action = 'pending'
    return 'Requested simulation runbook · ' + row.recommendation
  }
  check(row.action === 'pending', 'No pending request', 409)
  if (action === 'reject') {
    row.action = 'rejected'
    return 'Rejected simulation runbook'
  }
  // Stage the proposed healthy state, committing only on full verification.
  const probes = traffic(op.fail ? op.fault : 'healthy', 3)
  if (probes.length !== 3 * Object.keys(services).length ||
      probes.some(r => r.level !== 'info' || r.latency >= 750 || r.cpu >= 90 || r.memory >= 90)) {
    row.action = 'rolled_back'
    return 'Approved. Checkout probes failed. Restored previous simulation.'
  }
  op.fault = 'healthy'
  op.revision++
  op.tick = Date.parse(time)
  record(state, probes, 'simulation', time, false)
  row.action = 'verified'
  resolve(state, row, time)
  return 'Approved. Three checkout probes passed. Resolved.'
}

function dispatch(state, u, path, method, body = {}, params = new URLSearchParams(), now = Date.now()) {
  const route = path.match(/^\/incidents\/(\d+)(?:\/(postmortem|comments|investigate|remediate|approve|reject))?$/)
  const trace = path.match(/^\/traces\/([^/]+)$/)
  const read = method === 'GET', post = method === 'POST'
  const action = route?.[2]
  const roles = ['viewer','analyst','engineer','admin','owner']
  const requireRole = role => check(roles.indexOf(u.role) >= roles.indexOf(role), 'Insufficient permissions', 403)
  if (path === '/ingest' && post) check(u.role === 'ingest', 'Ingestion key required', 401)
  else if (path === '/simulate' && post) requireRole('engineer')
  else if (read && (path === '/logs' || trace)) requireRole('analyst')
  else if (read && (['/overview','/metrics'].includes(path) || (route && (!action || action === 'postmortem')))) requireRole('viewer')
  else if (route && method === 'PATCH' && !action) requireRole('engineer')
  else if (route && post && action && action !== 'postmortem') {
    requireRole(['approve','reject'].includes(action) ? 'admin' : action === 'remediate' ? 'engineer' : 'analyst')
  } else return undefined

  const time = iso(now), viewer = u.role === 'viewer'
  const audit = (event, detail) => state.audit.unshift({ actor:u.email, event, detail, time })
  const op = refresh(state, now)
  if (path === '/ingest') {
    fields(body, ['events'])
    check(Array.isArray(body.events) && body.events.length && body.events.length <= (state.plan === 'free' ? 100 : 200), 'Invalid batch size')
    return record(state, body.events.map(event), 'ingest', time)
  }
  if (path === '/simulate') {
    fields(body, ['fault','count','fail_verification'])
    const { fault, count = 4, fail_verification = false } = body
    check(typeof fault === 'string' && (fault === 'healthy' || Object.hasOwn(faults, fault)), 'Invalid fault')
    check(Number.isInteger(count) && count >= 1 && count <= 100, 'Invalid count')
    check([true,false,'true','false'].includes(fail_verification), 'Invalid verification flag')
    op.fault = fault
    op.fail = fail_verification === true || fail_verification === 'true'
    op.revision++
    op.tick = now
    for (const r of op.incidents) if (r.action === 'pending') {
      r.action = 'none'
      note(r, 'Simulation replaced. Previous approval request expired.', time)
    }
    audit('simulation', fault + ', ' + count + ' checkouts')
    return record(state, traffic(fault, count), 'simulation', time)
  }
  if (trace) {
    let id
    try { id = decodeURIComponent(trace[1]) } catch { check(false, 'Invalid trace identifier') }
    return op.events.filter(r => r.trace_id === id)
  }
  if (path === '/logs') {
    const q = (params.get('q') || '').toLowerCase(), limit = Number(params.get('limit') ?? 250)
    check(q.length <= 180 && Number.isInteger(limit) && limit >= 1 && limit <= 1000, 'Invalid search')
    return op.events.filter(r => r.message.toLowerCase().includes(q) &&
      ['service','level','trace_id','source'].every(k => !params.get(k) || params.get(k) === r[k])).slice(0,limit)
  }
  if (path === '/overview' || path === '/metrics') {
    const order = Object.keys(services)
    const priority = r => order.includes(r.name) ? order.indexOf(r.name) : order.length
    const source = params.get('source')
    const matches = r=> !source || (r.source||'simulation') === source
    const selected = op.latest.filter(matches)
    const metrics = { services: [...new Map(selected.map(r=>[r.name,r])).values()].sort((a,b) => priority(a)-priority(b)), series: op.series.filter(matches) }
    if (path === '/metrics') return metrics
    const incidents = op.incidents.filter(matches).map(r => visible(r, viewer)).sort((a,b) => Number(!!a.resolved_at)-Number(!!b.resolved_at))
    const seconds = (end, start) => mean(incidents.filter(r => r[end]).map(r => Date.parse(r[end])-Date.parse(r[start]))) / 1000
    return { ...metrics, incidents, mttd: seconds('created_at','first_seen'), mttr: seconds('resolved_at','created_at') }
  }
  const row = op.incidents.find(r => r.id === Number(route[1]))
  check(row, 'Incident not found', 404)
  if (read) {
    const result = detail(op, row, viewer)
    if (action === 'postmortem') {
      check(row.resolved_at, 'Resolve this incident first', 409)
      result.duration_seconds = (Date.parse(row.resolved_at)-Date.parse(row.created_at))/1000
      result.follow_up = 'Review recurrence of ' + row.title + ' and validate the proposed runbook.'
    }
    return result
  }
  if (action === 'comments') {
    fields(body, ['message'])
    note(row, u.name + ' · ' + string(body.message,1500), time)
    audit('comment', '#' + row.id)
  } else {
    check(row.status !== 'resolved', 'Incident already resolved', 409)
    let message
    if (!action) message = patch(state, row, body, time)
    else if (action === 'investigate') {
      const {candidates, similar} = detail(op, row, false)
      row.status = 'investigating'
      message = 'Matched evidence ' + candidates[0].citations.join(', ') + '. ' + candidates[0].cause
      if (similar.length) message += ' · Related incidents ' + similar.map(r => '#' + r.id).join(', ')
    } else message = runbook(state, row, action, time)
    note(row, u.name + ' · ' + message, time)
    audit(action || 'incident', '#' + row.id + ' ' + message)
  }
  return detail(op, row, viewer)
}

// Reserve room in the tenant record for identities, keys, audit and notifications.
// Prefer removing old comments and raw logs to evicting an active incident.
function bound(op) {
  const encoder = new TextEncoder()
  const size = value => encoder.encode(JSON.stringify(value)).length
  let excess = size(op) - 800000
  if (excess <= 0) return
  for (let depth = 29; depth >= 1 && excess > 0; depth--) {
    for (const row of op.incidents) {
      if (row.timeline.length > depth) excess -= size(row.timeline.shift()) + 1
      if (excess <= 0) return
    }
  }
  while (excess > 0 && op.events.length > 1) excess -= size(op.events.pop()) + 1
  while (excess > 0 && op.incidents.length > 1) excess -= size(op.incidents.pop()) + 1
}

export function operations(state, u, path, method, body, params, now) {
  const result = dispatch(state, u, path, method, body, params, now)
  if (result !== undefined) bound(state.ops)
  return result
}

// Offline replay runs each trace independently. Never persist or send imported events.
export function analyzeTrace(input,threshold=10) {
  check(Array.isArray(input)&&input.length>0&&input.length<=200,'Use 1–200 spans')
  check(Number.isInteger(threshold)&&threshold>=1&&threshold<=100,'Threshold must be 1–100')
  const rows=input.map((row,i)=>{
    try{return event(row)}catch(err){throw new Error('Span '+(i+1)+' · '+err.message)}
  })
  const traces=new Map()
  for(const row of rows){
    if(!traces.has(row.trace_id))traces.set(row.trace_id,[])
    traces.get(row.trace_id).push(row)
  }
  return Array.from(traces,([id,spans])=>{
    const findings=detect(groups(spans),new Map(),threshold).map(({service,sample,reasons,severity,score})=>{
      const evidence=[service+' · '+sample.message,...reasons]
      if(score>=0)evidence.push('Isolation Forest within baseline (margin '+score.toFixed(4)+'). Triggered by rules.')
      return {service,severity,evidence,...rank(service,evidence)[0]}
    })
    return {id,spans,findings}
  })
}

// Called by the authenticated Worker for one pre-registered monitor only.
// The host independently checks health. No executable, arguments or URL are returned.
export function heartbeat(state,monitor,body,now=Date.now()){
  fields(body,['state','service','auto'])
  check(['healthy','down','failed'].includes(body.state)&&
    (body.auto===undefined||typeof body.auto==='boolean'),'Invalid monitor state')
  const time=iso(now), op=refresh(state,now), service=monitor.service
  const previous=monitor.state
  let restart=false, status=body.state
  monitor.seen=now/1000
  monitor.auto=!!body.auto
  let row=op.incidents.find(i=>i.id===monitor.incident&&i.source==='monitor'&&i.service===service&&!i.resolved_at)
  const audit=event=>state.audit.unshift({event:'monitor.'+event,detail:service,actor:'monitor:'+service,time})
  const span={service,trace_id:uuid(),latency:0,message:'Three failed local health checks',level:'error'}
  if(status==='healthy'){
    record(state,[{...span,message:'Three successful local health checks',level:'info'}],'monitor',time,false)
    if(row){
      row.action=row.action==='restarting'?'verified':'recovered'
      note(row,'Three successful health checks · '+row.action,time)
      resolve(state,row,time)
      audit(row.action)
    }
    monitor.approved=0
    monitor.incident=null
  }else{
    if(!row){
      monitor.approved=0
      monitor.incident=record(state,[span],'monitor',time).incidents[0]
      row=op.incidents.find(i=>i.id===monitor.incident)
      row.title=service+' · Health check failed'
      row.cause='The supervised process stopped responding.'
      row.recommendation='Inspect the service logs and review restart policy in Recovery.'
    }
    row.last_seen=time
    const elapsed=monitor.seen-monitor.attempted
    if(status==='failed'||previous==='failed'||(previous==='restarting'&&elapsed>180)){
      if(previous!=='failed'){
        note(row,'Recovery failed or timed out. Automatic retries locked until healthy.',time)
        audit('failed')
      }
      status='failed'
      monitor.approved=0
      row.action='failed'
    }else if(previous==='restarting'){
      status='restarting'
    }else if(elapsed>=600&&((monitor.mode==='manual'&&monitor.approved>monitor.seen)||
        (monitor.mode==='auto'&&monitor.auto))){
      restart=true
      monitor.attempted=monitor.seen
      monitor.approved=0
      status=row.action='restarting'
      note(row,'One supervised restart authorized · '+monitor.mode,time)
      audit('restart')
    }
  }
  monitor.state=status
  bound(op)
  return {restart,state:status,mode:monitor.mode,incident:monitor.incident}
}
