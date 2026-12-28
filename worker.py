import os,sys,json,wave,zipfile,subprocess
from pathlib import Path
from xml.sax.saxutils import escape

job=Path.cwd()
root=job.parents[1]
def write(name,data):
    tmp=job/(name+'.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False),encoding='utf8')
    os.replace(tmp,job/name)
def docx():
    rows=json.loads(Path('segments.json').read_text(encoding='utf8'))
    with zipfile.ZipFile('export.docx','w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        body=''.join('<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>'+escape((x['speaker']+': ' if x.get('speaker') else '')+x['text'])+'</w:t></w:r></w:p>' for x in rows)
        z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+body+'</w:body></w:document>')
def transcribe():
    mode,profile=sys.argv[1:3]
    write('status.json',dict(stage='Preparing audio',pct=0))
    subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-protocol_whitelist','file,pipe','-i','source','-vn','-ac','1','-ar','16000','audio.wav'],check=True)
    write('status.json',dict(stage='Loading Persian Turbo',pct=2))
    dlls=list((root/'.venv/Lib/site-packages/nvidia').glob('*/bin'))
    handles=[os.add_dll_directory(str(d)) for d in dlls]
    os.environ['PATH']=os.pathsep.join(map(str,dlls))+os.pathsep+os.environ['PATH']
    from faster_whisper import WhisperModel,BatchedInferencePipeline
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps,VadOptions
    model=BatchedInferencePipeline(model=WhisperModel(str(root/'models/fa'),device='cuda',compute_type='int8_float16',local_files_only=True))
    terms=(root/'profiles/medical.txt').read_text(encoding='utf-8-sig').strip() if profile=='medical' else None
    audio=decode_audio('audio.wav')
    write('status.json',dict(stage='Finding pauses',pct=4))
    matcher=None
    if sys.argv[3:4]==['1']:
        from speakers import Matcher
        matcher=Matcher()
    clips=None
    if mode=='accurate' or matcher:
        spans=get_speech_timestamps(audio,VadOptions(min_silence_duration_ms=350 if matcher else 600,speech_pad_ms=250,max_speech_duration_s=9 if matcher else 15))
        clips=[dict(start=s['start']/16000,end=s['end']/16000) for s in spans]
        if not clips: raise ValueError('No speech detected')
    segments,_=model.transcribe(audio,language='fa',batch_size=4,beam_size=3 if clips else 1,temperature=0,hotwords=terms,without_timestamps=True,clip_timestamps=clips,vad_filter=True,vad_parameters=dict(min_silence_duration_ms=400,speech_pad_ms=250),chunk_length=20)
    rows=[]
    for s in segments:
        rows.append(dict(start=s.start,end=s.end,text=s.text.strip(),avg_logprob=s.avg_logprob))
        if matcher:
            rows[-1]['speaker']=matcher.identify(audio[round(s.start*16000):round(s.end*16000)])
        write('segments.json',rows)
        write('status.json',dict(stage='Transcribing',pct=min(99,5+int(94*s.end*16000/len(audio)))))
    if not rows: raise ValueError('No speech detected')
    write('status.json',dict(stage='Complete',pct=100))
if sys.argv[1]=='docx': docx()
else:
    try: transcribe()
    except Exception as e:
        write('status.json',dict(stage='Error',error=str(e),pct=0))
        raise

