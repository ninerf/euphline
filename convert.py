import torch,numpy as np,json
from pathlib import Path
from transformers import WhisperConfig,GenerationConfig
from ctranslate2.converters import TransformersConverter
class Local(TransformersConverter):
 def load_tokenizer(self,cls,path,**kw):
  from transformers import WhisperTokenizerFast
  spec=json.loads((Path(path)/'tokenizer_config.json').read_text())
  return WhisperTokenizerFast(tokenizer_file=str(Path(path)/'tokenizer.json'),additional_special_tokens=spec['extra_special_tokens'])
 def load_model(self,cls,path,**kw):
  with torch.device('meta'):m=cls(WhisperConfig.from_pretrained(path))
  m.generation_config=GenerationConfig.from_pretrained(path)
  f=Path(path)/'model.safetensors'
  with f.open('rb') as stream:
   n=int.from_bytes(stream.read(8),'little')
   header=json.loads(stream.read(n))
  weights={}
  for k,v in header.items():
   if k=='__metadata__':continue
   assert v['dtype']=='F32'
   x=np.memmap(f,mode='r',dtype='<f4',offset=8+n+v['data_offsets'][0],shape=tuple(v['shape']))
   weights[k]=torch.from_numpy(x.astype('float16'))
  weights.setdefault('proj_out.weight',weights['model.decoder.embed_tokens.weight'])
  m.load_state_dict(weights,strict=True,assign=True)
  print('Verified shapes and keys',len(weights),flush=True)
  return m.eval()
src=Path('models/fa-original')
(src/'preprocessor_config.json').write_text(json.dumps(json.loads((src/'processor_config.json').read_text())['feature_extractor']))
Local(str(src),copy_files=['tokenizer.json','preprocessor_config.json']).convert('models/fa',quantization='float16')

