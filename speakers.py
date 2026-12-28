import json, os, sys, wave, tempfile
from pathlib import Path
import numpy as np

root = Path.cwd().parents[1]
db = root / 'profiles/voices.json'

def profiles():
    return json.loads(db.read_bytes()) if db.exists() else {}

def store(data):
    db.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=db.parent, delete=False) as f:
        f.write(json.dumps(data).encode())
    os.replace(f.name, db)

class Matcher:
    def __init__(self):
        import sherpa_onnx as sh
        self.data = profiles()
        self.engine = sh.SpeakerEmbeddingExtractor(sh.SpeakerEmbeddingExtractorConfig(
            model=str(root/'models/speaker.onnx'), num_threads=2))

    def vector(self, audio):
        s = self.engine.create_stream()
        s.accept_waveform(sample_rate=16000, waveform=audio)
        s.input_finished()
        v = np.array(self.engine.compute(s))
        return v / max(np.linalg.norm(v), 1e-8)

    def identify(self, audio):
        if len(audio)<24000 or not self.data: return 'Unknown'
        votes = set()
        for part in np.array_split(audio, max(1,len(audio)//48000)):
            v = self.vector(part)
            scores = sorted(((float(np.dot(v,w)),name) for name,w in self.data.items()),reverse=True)
            score,name = scores[0]
            if score < .52 or (len(scores)>1 and score-scores[1][0]<.10): return 'Unknown'
            votes.add(name)
        return votes.pop() if len(votes)==1 else 'Unknown'

def command(q):
    data = profiles()
    op = q['op']
    name = q.get('name','').strip()
    if op=='forget':
        data.pop(name,None)
        store(data)
    if op in ('enroll','match'):
        rows = json.loads(Path('segments.json').read_bytes())
        model = Matcher()
        with wave.open('audio.wav') as f:
            def clip(row):
                a,b = (round(row[k]*16000) for k in ('start','end'))
                f.setpos(a)
                return np.frombuffer(f.readframes(b-a),dtype='<i2').astype('float32')/32768
            if op=='match':
                return {'labels':[model.identify(clip(row)) for row in rows]}
            audio = clip(rows[q['index']])
            if not name or len(name)>60 or name=='Unknown' or len(audio)<48000:
                return {'error':'Choose at least 3 seconds of one voice and enter a distinct name.'}
            data[name] = model.vector(audio).tolist()
            store(data)
    return {'names':list(data)}

if __name__=='__main__':
    print(json.dumps(command(json.load(sys.stdin.buffer))))
