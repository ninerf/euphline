'use strict'
const $=id=>document.getElementById(id), audio=$('audio'), statusLine=$('status')
let pending=0,current,rows=[],busy=false,recording,dirty=false,timer,active=-1,saving=Promise.resolve()
const post=(body,headers={})=>({method:'POST',headers:{'X-Euphline':'1',...headers},body})
async function request(path,options){
 const r=await fetch(path,options)
 if(!r.ok)throw Error('Request failed ('+r.status+'). Check the local engine or reopen Euphline.')
 return r
}
const json=async(path,opt)=>(await request(path,opt)).json()
function report(e){statusLine.textContent=e.message||String(e)}
window.onunhandledrejection=e=>report(e.reason)
function lock(value){
 busy=value
 for(const id of ['pick','browse','rec','mode','profile','export'])$(id).disabled=value
 $('recent').inert=value
}
function stamp(t){return new Date(Math.round(t*1000)).toISOString().slice(11,23).replace('.',',')}
function paint(){
 const content=document.createDocumentFragment()
 let count=0
 rows.forEach((s,i)=>{
  const box=document.createElement('section'),clock=document.createElement('button'),edit=document.createElement('div')
  box.className='segment'
  clock.textContent=stamp(s.start).slice(0,8)
  if(s.avg_logprob<-.5){clock.className='uncertain';clock.title='Lower confidence. Check this segment.';count++}
  clock.onclick=()=>{audio.currentTime=s.start;audio.play()}
  edit.dir='rtl';edit.lang='fa';edit.contentEditable=busy?'false':'plaintext-only';edit.textContent=s.text
  edit.oninput=()=>{s.text=edit.innerText;dirty=true;statusLine.textContent='Saving…';clearTimeout(timer);timer=setTimeout(save,500)}
  box.append(clock,edit);content.append(box)
 })
 $('rows').replaceChildren(content);active=-1
 $('hint').textContent=rows.length+' segments · '+count+' flagged for review (amber dot) · Click a time to play, text to edit'
}
audio.ontimeupdate=()=>{
 const i=rows.findIndex(s=>s.start<=audio.currentTime&&s.end>audio.currentTime)
 if(i===active)return
 const els=$('rows').children
 els[active]?.classList.remove('playing');active=i
 if(i>=0){els[i].classList.add('playing');if(!document.activeElement.isContentEditable)els[i].scrollIntoView({block:'nearest'})}
}
async function save(){
 clearTimeout(timer)
 if(!dirty)return saving
 const path=current.id+'/save',data=JSON.stringify(rows)
 dirty=false;pending++
 saving=saving.catch(()=>{}).then(()=>json(path,post(data))).then(()=>{if(!dirty)statusLine.textContent='Saved locally'}).catch(e=>{dirty=true;report(e);throw e}).finally(()=>pending--)
 return saving
}
window.onbeforeunload=e=>{if(dirty||pending||recording){e.preventDefault();e.returnValue=true}}
async function historyList(){
 const list=(await json('history')).sort((a,b)=>b.time-a.time)
 $('recent').replaceChildren(...list.map(m=>{
  const b=document.createElement('button'),date=document.createElement('small')
  b.textContent=decodeURIComponent(m.name);b.title=b.textContent
  date.textContent=new Date(m.time*1000).toLocaleDateString()+' · '+m.profile
  b.append(date);if(m.id===current?.id)b.className='chosen'
  b.onclick=()=>openJob(m);return b
 }))
}
async function openJob(m){
 if(busy)return
 await save();lock(true)
 try{
 current=m;rows=[];audio.pause();if(audio.src.startsWith('blob:'))URL.revokeObjectURL(audio.src);audio.removeAttribute('src');audio.load()
 $('work').hidden=false;$('empty').hidden=true;$('title').textContent=decodeURIComponent(m.name);paint()
 await historyList()
 const base=m.id+'/'
 for(;;){
  const s=await json(base+'status')
  if(s.error)throw Error(s.error)
  statusLine.textContent=s.stage+' · '+s.pct+'% · '+m.mode+' · '+m.profile
  $('progress').hidden=s.pct===100;$('progress').value=s.pct
  if(s.pct===100){rows=await json(base+'segments');audio.src=URL.createObjectURL(await (await request(base+'audio')).blob());break}
  if(s.pct>5){rows=await json(base+'segments');paint()}
  await new Promise(resolve=>setTimeout(resolve,1100))
 }
 }finally{lock(false);$('progress').hidden=true;paint();$('export').disabled=!rows.length}
}
async function importFile(file){
 if(!file||busy||recording)return
 await save();lock(true);statusLine.textContent='Importing recording…'
 let m
 try{m=await json('new',post(file,{'X-Name':encodeURIComponent(file.name),'X-Mode':$('mode').value,'X-Profile':$('profile').value}))}finally{lock(false)}
 await openJob(m)
}
$('file').onchange=e=>{importFile(e.target.files[0]);e.target.value=''}
$('pick').onclick=$('browse').onclick=()=>$('file').click()
window.ondragover=e=>{e.preventDefault();$('drop').hidden=busy||!!recording}
window.ondragleave=e=>{if(!e.relatedTarget)$('drop').hidden=true}
window.ondrop=e=>{e.preventDefault();$('drop').hidden=true;importFile(e.dataTransfer.files[0])}
$('rec').onclick=async()=>{
 if(recording){recording.stop();return}
 const stream=await navigator.mediaDevices.getUserMedia({audio:true})
 const parts=[]
 try{
 recording=new MediaRecorder(stream)
 recording.ondataavailable=e=>parts.push(e.data)
 recording.onstop=()=>{
  stream.getTracks().forEach(t=>t.stop());recording=null;lock(false)
  $('rec').classList.remove('live');$('rec').textContent='● Record microphone'
  importFile(new File(parts,'Voice '+new Date().toISOString().replaceAll(':','-')+'.webm'))
 }
 audio.pause();recording.start(1000);lock(true);$('rec').disabled=false
 $('rec').classList.add('live');$('rec').textContent='■ Stop & transcribe'
 }catch(e){stream.getTracks().forEach(t=>t.stop());recording=null;throw e}
}
$('export').onclick=async()=>{
 await save()
 const f=$('format').value
 let data
 if(f==='Word')data=await (await request(current.id+'/word',post(''))).blob()
 else if(f==='JSON')data=JSON.stringify(rows,null,2)
 else if(f==='SRT')data=rows.map((s,i)=>[i+1,stamp(s.start)+' --> '+stamp(s.end),s.text,''].join('\n')).join('\n')
 else data=rows.map(s=>s.text).join('\n')
 const link=document.createElement('a')
 link.href=URL.createObjectURL(new Blob([data]));link.download=decodeURIComponent(current.name).replace(/\.[^.]+$/,'')+'.'+(f==='Word'?'docx':f.toLowerCase());link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
$('theme').onclick=()=>{$('theme').textContent=document.body.classList.toggle('light')?'Dark mode':'Light mode'}
async function gpu(){
 try{const [load,used,total]=(await (await request('gpu')).text()).trim().split(',').map(Number)
 $('gpu').textContent='GPU '+load+'% · '+(used/1024).toFixed(1)+' / '+Math.round(total/1024)+' GB'}
 catch{$('gpu').textContent='GPU unavailable'}
}
for(const h of [6,12,24,16,36,64,44,21,32,58,87,104,75,38,21,45,68,33,18,26,12,6]){
 const bar=document.createElement('i');bar.style.height=h+'px';$('wave').append(bar)
}
historyList();gpu();setInterval(gpu,4000)

