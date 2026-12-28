import {analyzeTrace} from './engine/operations.mjs'

const esc=x=>String(x??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const maxBytes=256*1024
export const samples={
  'Payment timeout':[
    ['Gateway','error',3218,'Downstream Order failed',null],
    ['Auth','info',22,'Validate session','s1'],
    ['Order','error',3169,'Downstream Payment failed','s1'],
    ['Inventory','info',38,'Stock reserved','s3'],
    ['Payment','error',3102,'Provider request timed out','s3']
  ],
  'Slow shipment':[
    ['Gateway','warn',1420,'Downstream Order slow',null],
    ['Order','warn',1389,'Waiting for quote','s1'],
    ['Shipping','warn',1310,'Quote queue saturated','s2']
  ],
  'Healthy checkout':[
    ['Gateway','info',145,'Checkout complete',null],
    ['Auth','info',18,'Session valid','s1'],
    ['Order','info',112,'Order created','s1'],
    ['Inventory','info',26,'Stock reserved','s3'],
    ['Payment','info',41,'Charge authorized','s3'],
    ['Shipping','info',31,'Quote received','s3']
  ]
}
export function example(name){
  return samples[name].map(([service,level,latency,message,parent_id],i)=>({
    trace_id:'example-'+name.split(' ')[0].toLowerCase(),span_id:'s'+(i+1),parent_id,service,level,latency,message
  }))
}

export function parseInput(text){
  if(new TextEncoder().encode(text).length>maxBytes)throw Error('Choose a file up to 256 KiB.')
  text=text.trim()
  if(!text)throw Error('Paste events or choose an example.')
  let input
  try{input=JSON.parse(text)}
  catch{
    input=text.split(/\r?\n/).flatMap((line,i)=>{
      if(!line.trim())return []
      try{return [JSON.parse(line)]}catch{throw Error('Invalid JSON on line '+(i+1)+'. Use a JSON array or one complete object per line.')}
    })
  }
  const rows=Array.isArray(input)?input:input?.events??[input]
  if(!Array.isArray(rows)||!rows.length||rows.length>200)throw Error('Use 1–200 spans.')
  return rows.map(row=>{
    if(!row||Array.isArray(row)||typeof row!=='object')throw Error('Each span must be an object.')
    return {...row,trace_id:row.trace_id||'unassigned'}
  })
}

// Parent links are optional. Treat missing parents as roots and visit cycles once.
export function ordered(spans){
  const byId=new Map(),children=new Map(),seen=new Set(),result=[]
  for(const s of spans)if(s.span_id)byId.set(s.span_id,s)
  for(const s of spans){
    const parent=byId.get(s.parent_id)
    if(!children.has(parent))children.set(parent,[])
    children.get(parent).push(s)
  }
  function visit(span,depth){
    if(seen.has(span))return
    seen.add(span)
    result.push({span,depth})
    for(const child of children.get(span)||[])visit(child,depth+1)
  }
  for(const span of children.get(undefined)||[])visit(span,0)
  for(const span of spans)visit(span,0)
  return result
}

export function latencyView(rows){
  const max=Math.max(1,...rows.map(r=>r.latency))
  return '<div class="spanlist">'+ordered(rows).map(({span:r,depth})=>{
    const tone=r.level==='error'?'red':r.level==='warn'?'amber':'accent'
    return '<div class="spanline"><div style="padding-left:'+Math.min(depth,5)*12+'px">'+
      (depth?'↳ ':'')+'<strong>'+esc(r.service)+'</strong><small>'+esc(r.span_id||r.level)+'</small></div>'+
      '<div class="spantrack"><i class="'+tone+'" style="width:'+100*r.latency/max+'%"></i></div>'+
      '<strong class="'+tone+'">'+Math.round(r.latency).toLocaleString()+' ms</strong>'+
      '<small>'+esc(r.message)+'</small></div>'
  }).join('')+'</div><small>Bars compare span duration. Parent time can include child time.</small>'
}

export function saveText(text,name){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}

export function traceReport({id,findings,spans}){
  const lines=['Trace '+id,spans.length+' spans • '+findings.length+(findings.length===1?' finding':' findings'),'']
  if(!findings.length)lines.push('No alert at the selected threshold.')
  for(const f of findings)lines.push(f.severity+' • '+f.service,f.cause,...f.evidence.map(e=>'  - '+e),'Suggested next step: '+f.recommendation,'')
  lines.push('Span durations')
  for(const {span,depth} of ordered(spans))lines.push('  '.repeat(depth)+span.service+' · '+span.level+' · '+span.latency+' ms')
  return lines.join('\n')
}

export function lab(root){
  root.innerHTML=`<div class="heading row wrap"><h1>Trace lab</h1><span class="live">Browser only</span></div>
  <section class="lab-grid">
    <article class="card panel stack">
      <h2>Analyze a checkout</h2>
      <small>Use an example or paste up to 200 synthetic spans. The input stays in this tab. Leave out secrets and customer data.</small>
      <label>Example<select id="scenario">${Object.keys(samples).map(x=>'<option>'+x+'</option>').join('')}</select></label>
      <label>Events · JSON or NDJSON<textarea id="payload" spellcheck="false" autocomplete="off" rows="13"></textarea></label>
      <div class="row wrap"><button id="pick">Open file</button><input type="file" id="file" hidden accept=".json,.jsonl,.ndjson,.txt"><button id="clear">Clear</button><button class="primary" id="analyze">Analyze</button></div>
      <div role="alert" class="red" id="problem"></div>
      <details><summary>Input format</summary><p>Include service and message. Optional fields are level (info, warn or error), latency in ms, cpu and memory in percent, trace_id, span_id and parent_id. Spans without a trace ID share one group. Each trace is scored separately using the hosted detector and a 10% error threshold, without a historical baseline.</p></details>
    </article>
    <article class="card panel stack" id="analysis" aria-live="polite"></article>
  </section>`
  const get=id=>root.querySelector('#'+id)
  const field=get('payload'),output=get('analysis'),error=get('problem'),file=get('file')
  let results=[]
  function display(index){
    const {findings,spans}=results[index]
    output.innerHTML=`<div class="row wrap"><h2>Investigation</h2><button id="download">Save report</button></div>
    <select aria-label="Trace" id="traces">${results.map((t,i)=>'<option value="'+i+'" '+(i===index?'selected':'')+'>'+esc(t.id)+' · '+t.findings.length+(t.findings.length===1?' alert':' alerts')+'</option>').join('')}</select>
    ${findings.map(f=>`<section class="finding"><strong>${esc(f.service)} · ${f.severity}</strong>
    <h3>${esc(f.cause)}</h3><small>Evidence</small><ul>${f.evidence.map(x=>'<li>'+esc(x)+'</li>').join('')}</ul>
    <small>Suggested next step</small>${esc(f.recommendation)}</section>`).join('')||'<section class="finding healthy"><strong>No alert triggered</strong><p>This trace stayed below the alert thresholds.</p></section>'}
    <h2>Span breakdown · ${spans.length}</h2>${latencyView(spans)}`
    get('traces').onchange=e=>display(Number(e.target.value))
    get('download').onclick=()=>saveText(traceReport(results[index]),'sentinel-trace.txt')
  }
  function clear(){
    error.textContent=''
    results=[]
    output.textContent='Select Analyze to inspect the current input.'
  }
  function run(){
    clear()
    try{results=analyzeTrace(parseInput(field.value));display(0)}
    catch(e){error.textContent=e.message}
  }
  function load(){
    field.value=JSON.stringify(example(get('scenario').value),null,2)
    run()
  }
  get('scenario').onchange=load
  get('analyze').onclick=run
  get('clear').onclick=()=>{field.value='';clear();field.focus()}
  field.oninput=clear
  get('pick').onclick=()=>file.click()
  file.onchange=async()=>{
    const f=file.files[0]
    file.value=''
    if(!f)return
    clear()
    if(f.size>maxBytes){error.textContent='Choose a file up to 256 KiB.';return}
    try{field.value=await f.text();run()}catch{error.textContent='Could not read the file.'}
  }
  load()
}
