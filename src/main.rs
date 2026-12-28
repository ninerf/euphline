#![windows_subsystem = "windows"]
use serde_json::{Value, json};
use std::{
    env,
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Request, Response, Server};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
fn hidden(path: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(path);
    c.creation_flags(0x08000000);
    c
}
fn random() -> String {
    let mut b = [0; 16];
    getrandom::getrandom(&mut b).unwrap();
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn header(name: &str, v: &str) -> Header {
    Header::from_bytes(name, v).unwrap()
}
fn reply(r: Request, data: impl Into<Vec<u8>>, mime: &str) -> Result<()> {
    r.respond(Response::from_data(data).with_header(header("Content-Type",mime)).with_header(header("Cache-Control","no-store")).with_header(header("Referrer-Policy","no-referrer")).with_header(header("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'")))?;
    Ok(())
}
fn invalid(r: Request) -> Result<()> {
    r.respond(Response::empty(400))?;
    Ok(())
}
fn task(root: &Path, job: &Path) -> Command {
    let mut c = hidden(root.join(".venv/Scripts/python.exe"));
    c.current_dir(job)
        .arg(root.join("euphline/worker.py"))
        .env("HF_HUB_OFFLINE", "1");
    c
}
fn dispatch(mut r: Request, url: &str, root: &Path, busy: &Arc<AtomicBool>) -> Result<()> {
    let jobs = root.join("studio");
    let jsonmime = "application/json";
    let post = r.method() == &Method::Post;
    if post
        && !r
            .headers()
            .iter()
            .any(|h| h.field.equiv("X-Euphline") && h.value.as_str() == "1")
    {
        return invalid(r);
    }
    match url {
        "logo.svg" => return reply(r, include_str!("../logos/pulse.svg"), "image/svg+xml"),
        "" => return reply(r, include_str!("index.html"), "text/html; charset=utf-8"),
        "app.js" => return reply(r, include_str!("app.js"), "text/javascript; charset=utf-8"),
        "gpu" => {
            let out = hidden("nvidia-smi")
                .args([
                    "--query-gpu=utilization.gpu,memory.used,memory.total",
                    "--format=csv,noheader,nounits",
                    "-i",
                    "0",
                ])
                .output()?;
            return reply(r, out.stdout, "text/plain");
        }
        "history" => {
            let mut list = vec![];
            for e in fs::read_dir(&jobs)?.flatten() {
                if let Ok(s) = fs::read(e.path().join("meta.json")) {
                    if let Ok(v) = serde_json::from_slice::<Value>(&s) {
                        list.push(v)
                    }
                }
            }
            return reply(r, json!(list).to_string(), jsonmime);
        }
        "new" if post => {
            let get = |key: &'static str| {
                r.headers()
                    .iter()
                    .find(|h| h.field.equiv(key))
                    .map(|h| h.value.to_string())
                    .unwrap_or_default()
            };
            let meeting = if get("X-Meeting")=="1" {"1"} else {"0"};
            let name = get("X-Name");
            let mode = get("X-Mode");
            let profile = get("X-Profile");
            if !matches!(mode.as_str(), "fast" | "accurate")
                || !matches!(profile.as_str(), "general" | "medical")
                || busy.load(Ordering::SeqCst)
            {
                return invalid(r);
            }
            let id = random();
            let job = jobs.join(&id);
            fs::create_dir(&job)?;
            io::copy(r.as_reader(), &mut File::create(job.join("source"))?)?;
            let meta=json!({"id":id,"name":name,"mode":mode,"profile":profile,"time":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs()}).to_string();
            fs::write(job.join("meta.json"), &meta)?;
            fs::write(job.join("status.json"), r#"{"stage":"Starting","pct":0}"#)?;
            let mut child = task(root, &job)
                .args([mode, profile,meeting.into()])
                .stderr(Stdio::from(File::create(job.join("worker.log"))?))
                .spawn()?;
            let flag = busy.clone();
            flag.store(true, Ordering::SeqCst);
            std::thread::spawn(move || {
                if !child.wait().is_ok_and(|s| s.success())
                    && !fs::read_to_string(job.join("status.json"))
                        .unwrap_or_default()
                        .contains("error")
                {
                    let _ = fs::write(
                        job.join("status.json"),
                        r#"{"stage":"Error","error":"Worker stopped. See worker.log","pct":0}"#,
                    );
                }
                flag.store(false, Ordering::SeqCst);
            });
            return reply(r, meta, jsonmime);
        }
        _ => {}
    }
    let Some((id, action)) = url.split_once('/') else {
        return invalid(r);
    };
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return invalid(r);
    }
    let job = jobs.join(id);
    match action {
        "voices" if post && job.join("meta.json").is_file() => {
            let mut bytes=Vec::new();
            r.as_reader().take(4096).read_to_end(&mut bytes)?;
            let mut child=hidden(root.join(".venv/Scripts/python.exe"))
                .arg(root.join("euphline/speakers.py")).current_dir(job)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
            child.stdin.take().unwrap().write_all(&bytes)?;
            let out=child.wait_with_output()?;
            if !out.status.success(){return invalid(r);}
            reply(r,out.stdout,jsonmime)
        }
        "audio" => {
            let file = File::open(job.join("audio.wav"))?;
            std::thread::spawn(move || {
                let _ = r.respond(
                    Response::from_file(file)
                        .with_header(header("Content-Type", "audio/wav"))
                        .with_header(header("Cache-Control", "no-store")),
                );
            });
            Ok(())
        }
        "status" | "segments" => reply(r, fs::read(job.join(format!("{action}.json")))?, jsonmime),
        "save" if post => {
            let mut bytes = vec![];
            r.as_reader().take(32_000_000).read_to_end(&mut bytes)?;
            let _: Vec<Value> = serde_json::from_slice(&bytes)?;
            fs::write(job.join("edit.tmp"), bytes)?;
            fs::rename(job.join("edit.tmp"), job.join("segments.json"))?;
            reply(r, "{} ", jsonmime)
        }
        "word" if post => {
            if !task(root, &job).arg("docx").status()?.success() {
                return invalid(r);
            }
            reply(
                r,
                fs::read(job.join("export.docx"))?,
                "application/octet-stream",
            )
        }
        _ => invalid(r),
    }
}
fn main() -> Result<()> {
    let root = env::var_os("EUPHLINE_HOME").or_else(|| env::var_os("AVA_HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| env::current_exe().unwrap().parent().unwrap().to_owned());
    fs::create_dir_all(root.join("studio"))?;
    let server = Server::http("127.0.0.1:0")?;
    let addr = server.server_addr().to_string();
    let prefix = format!("/{}/", random());
    let url = format!("http://{addr}{prefix}");
    if env::args().any(|s| s == "--test") {
        fs::write(root.join("euphline/test.url"), &url)?;
    } else {
        let local = env::var("LOCALAPPDATA")?;
        let browser = [
            format!(r"{local}\BraveSoftware\Brave-Browser\Application\brave.exe"),
            r"C:\Program Files\imput\Helium\Application\chrome.exe".into(),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".into(),
            r"C:\Program Files\Google\Chrome\Application\chrome.exe".into(),
        ]
        .into_iter()
        .find(|s| Path::new(s).exists());
        if let Some(b) = browser {
            Command::new(b).arg(format!("--app={url}")).spawn()?;
        } else {
            Command::new("explorer.exe").arg(url).spawn()?;
        }
    }
    let busy = Arc::new(AtomicBool::new(false));
    let mut last = Instant::now();
    loop {
        if let Some(r) = server.recv_timeout(Duration::from_secs(3))? {
            if !r
                .headers()
                .iter()
                .any(|h| h.field.equiv("Host") && h.value.as_str() == addr)
            {
                invalid(r)?;
                continue;
            }
            let Some(path) = r.url().strip_prefix(&prefix).map(str::to_owned) else {
                invalid(r)?;
                continue;
            };
            last = Instant::now();
            if let Err(e) = dispatch(r, &path, &root, &busy) {
                let _ = fs::write(root.join("euphline/error.log"), e.to_string());
            }
        } else if last.elapsed().as_secs() > 180 && !busy.load(Ordering::SeqCst) {
            break;
        }
    }
    Ok(())
}

