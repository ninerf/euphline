# Euphline

<img src="logos/pulse.svg" width="72" alt="Euphline pulse logo">

Offline Persian transcription for Windows with an NVIDIA GPU. Rust runs the job manager and a loopback-only HTTP service with a random session URL. A Chromium app window handles RTL editing, microphone capture and playback. The Python worker runs Faster-Whisper on CUDA.

## Set up

Install Rust 1.95+ with a Windows linker, Python 3.12, FFmpeg and NVIDIA drivers. Put ffmpeg and nvidia-smi on PATH. Use Brave, Edge, Chrome or Helium. From the repository in PowerShell, choose a local data directory and run the following.

```powershell
$r = 'F:\PersianASR'
New-Item -ItemType Directory -Force "$r\euphline","$r\profiles","$r\models"
py -3.12 -m venv "$r\.venv"
& "$r\.venv\Scripts\python.exe" -m pip install -r requirements.txt
Copy-Item worker.py "$r\euphline"
if (!(Test-Path "$r\profiles\medical.txt")) { 'هموگلوبین HbA1c دیابت' | Set-Content "$r\profiles\medical.txt" -Encoding UTF8 }
cargo build --locked --release
Copy-Item target\release\euphline-transcribe.exe "$r\Euphline.exe"
```

Supply a CTranslate2 Whisper model at `models/fa` including model.bin, config.json, vocabulary.json, tokenizer.json and preprocessor_config.json. The tested model is [Persian Turbo](https://huggingface.co/MohammadGholizadeh/whisper-large-v3-turbo-persian). To convert that original checkpoint, download its JSON files and model.safetensors into `models/fa-original`. Run the following in a separate conversion environment with CPU PyTorch 2.8, Transformers 4.57.6, NumPy and CTranslate2 4.9.4.

```powershell
$converter = (Resolve-Path convert.py).Path
Push-Location $r
python $converter
Pop-Location
```

## Use

Launch Euphline.exe. Select a mode and vocabulary before importing a recording. Drop one file at a time, choose a file, or allow microphone access and record. Stop to start transcription. High accuracy runs Silero VAD with 600 ms silence, 250 ms padding, a 15 second maximum and separate clips, beam 3. Fast groups speech into 20 second chunks with beam 1. Both use batch 4 and mixed INT8/FP16. Each job loads the model. Long files require enough RAM and disk for decoded audio.

Click timestamps to play. Edit Persian text directly. Changes save locally. Amber dots flag segments with average log probability below −0.5. This heuristic does not identify individual incorrect words. Verify critical details including names, units, numbers and negation against audio. The medical profile adds vocabulary hints only. This is not a validated clinical tool. Timestamps are approximate. No speaker separation.

Export TXT, DOCX, SRT or JSON via browser downloads. History covers Euphline jobs only. The studio directory retains original media, decoded WAV, transcripts and logs unencrypted. Close Euphline and remove the corresponding job directory to erase a job. Protect this directory and exported files. The local service exits after three idle minutes without a connected window or active job. No cloud API is needed.

MIT license for the application. Model weights and third-party software are separate and subject to their own licenses.
