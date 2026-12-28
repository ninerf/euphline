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
 for(const id of ['pick','browse','rec','mode','profile','meeting','identify','voices','export'])$(id).disabled=value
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
  const side=document.createElement('span'),who=document.createElement('button')
  side.className='speaker';who.textContent=s.speaker||'+ Speaker';who.disabled=busy
  who.onclick=()=>speakerMenu(i)
  side.append(clock,who);box.append(side,edit);content.append(box)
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
 try{m=await json('new',post(file,{'X-Meeting':$('meeting').checked?'1':'0','X-Name':encodeURIComponent(file.name),'X-Mode':$('mode').value,'X-Profile':$('profile').value}))}finally{lock(false)}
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
 else if(f==='SRT')data=rows.map((s,i)=>[i+1,stamp(s.start)+' --> '+stamp(s.end),labelled(s),''].join('\n')).join('\n')
 else data=rows.map(labelled).join('\n')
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

function labelled(s){return (s.speaker?s.speaker+': ':'')+s.text}
async function voice(q){
 const res=await json(current.id+'/voices',post(JSON.stringify(q)))
 if(res.error)throw Error(res.error)
 return res
}
async function speakerMenu(index){
 if(busy)return
 await save()
 const {names}=await voice({op:'list'})
 const dialog=document.createElement('dialog')
 dialog.style='border:1px solid var(--line);border-radius:18px;background:var(--rail);color:var(--ink);max-width:380px;padding:24px'
 const title=document.createElement('h2')
 title.textContent=index==null?'Saved voices':'Who is speaking?'
 dialog.append(title)
 function button(text,action){
  const b=document.createElement('button');b.textContent=text;b.style.margin='4px'
  b.onclick=async()=>{dialog.close();await action()};dialog.append(b)
 }
 const note=document.createElement('p')
 note.textContent=index==null?'Select a name to forget its local voice profile. Existing transcript labels stay. Use + Speaker on a segment to add a voice.':'Choose a saved name or type a label. Save a voice only with permission, using 3-9 seconds of clear speech from one person. Profiles stay on this PC.'
 dialog.append(note)
 async function assign(name){rows[index].speaker=name;rows[index].manual=true;dirty=true;paint();await save()}
 for(const name of names)button(name,async()=>{
  if(index!=null)return assign(name)
  if(confirm('Forget '+name+'?'))await voice({op:'forget',name})
 })
 if(index!=null){
  const input=document.createElement('input');input.placeholder='Speaker name';input.maxLength=60
  input.style='display:block;width:90%;padding:10px;margin:12px 0'
  dialog.append(input)
  button('Label only',()=>assign(input.value.trim()))
  button('Save voice',async()=>{
   const name=input.value.trim()
   if(names.includes(name)&&!confirm('Replace the saved sample for '+name+'?'))return
   lock(true)
   try{await voice({op:'enroll',index,name})}finally{lock(false)}
   await assign(name)
  })
 }
 button('Close',()=>{})
 dialog.onclose=()=>dialog.remove()
 document.body.append(dialog);dialog.showModal()
}
$('voices').onclick=()=>speakerMenu(null)
$('identify').onclick=async()=>{
 if(busy)return
 await save();lock(true);paint()
 try{
  if(!(await voice({op:'list'})).names.length)throw Error('Click + Speaker next to a timestamp to save a voice first.')
  statusLine.textContent='Identifying speakers locally...'
  const {labels}=await voice({op:'match'})
  rows.forEach((s,i)=>{if(!s.manual)s.speaker=labels[i]})
  dirty=true;await save()
 }finally{lock(false);paint()}
}
