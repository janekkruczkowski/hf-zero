//! Subprocess API. Accepts non-UTF8 input paths and never invokes a shell.
use std::{io, path::Path, process::Command};
pub fn run(
    cli: &Path,
    engine: &Path,
    input: &Path,
    command: &str,
    output: Option<&Path>,
    args: &[&str],
) -> io::Result<Vec<u8>> {
    let mut cmd = Command::new("node");
    cmd.arg(cli)
        .env("HFZ_ENGINE", engine)
        .arg(input)
        .arg(command)
        .arg("--json");
    if let Some(dest) = output {
        cmd.arg(dest);
    }
    let result = cmd.args(args).output()?;
    if result.status.success() {
        Ok(result.stdout)
    } else {
        Err(io::Error::other(
            String::from_utf8_lossy(&result.stderr).to_string(),
        ))
    }
}

use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// Encode exactly one packed, row-major RGB24 frame with the installed FFmpeg.
pub fn encode_png(rgb24: &[u8], width: u32, height: u32) -> io::Result<Vec<u8>> {
    if !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || rgb24.len() != width as usize * height as usize * 3
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid RGB24 dimensions",
        ));
    }
    let mut task = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            &format!("{width}x{height}"),
            "-i",
            "pipe:0",
            "-frames:v",
            "1",
            "-c:v",
            "png",
            "-f",
            "image2pipe",
            "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut input = task.stdin.take().unwrap();
    std::thread::scope(|scope| {
        let feed = scope.spawn(move || input.write_all(rgb24));
        let output = task.wait_with_output()?;
        feed.join()
            .map_err(|_| io::Error::other("RGB write failed"))??;
        if !output.status.success() || !output.stdout.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(io::Error::other(
                String::from_utf8_lossy(&output.stderr).to_string(),
            ));
        }
        Ok(output.stdout)
    })
}

struct ScratchFrame(PathBuf);
impl ScratchFrame {
    fn create() -> io::Result<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        for _ in 0..256 {
            let tmp = std::env::temp_dir().join(format!(
                "hfzero-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let mut dir = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                dir.mode(0o700);
            }
            match dir.create(&tmp) {
                Ok(()) => return Ok(Self(tmp)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other("No scratch directory available"))
    }
}
impl Drop for ScratchFrame {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.0.join("frame.rgb"));
        let _ = std::fs::remove_dir(&self.0);
    }
}

/// Runtime, CLI and rendering engine are explicit, with no shell interpolation.
pub struct Renderer {
    pub runtime: PathBuf,
    pub cli: PathBuf,
    pub engine: PathBuf,
}
#[derive(Clone, Debug)]
pub struct Composition {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_in_frames: u32,
    pub variables: Value,
}
impl Composition {
    fn parse(value: &Value) -> io::Result<Self> {
        let bad = || io::Error::new(io::ErrorKind::InvalidData, "Invalid composition metadata");
        let u = |field: &str| {
            value[field]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())
                .ok_or_else(bad)
        };
        Ok(Self {
            id: value["id"].as_str().ok_or_else(bad)?.into(),
            width: u("width")?,
            height: u("height")?,
            fps: value["fps"].as_f64().ok_or_else(bad)?,
            duration_in_frames: u("durationInFrames")?,
            variables: value["vars"].clone(),
        })
    }
}
#[derive(Default, Clone)]
pub struct Options {
    pub asset_root: Option<PathBuf>,
    pub id: Option<String>,
    pub props: Option<Value>,
    pub fps: Option<f64>,
    pub frame: Option<u32>,
    /// Half-open frame range, in composition frames.
    pub range: Option<std::ops::Range<u32>>,
    pub codec: Option<String>,
    pub concurrency: Option<u8>,
    pub scale: Option<f64>,
    pub mute: bool,
    pub backend: Option<String>,
}
impl Options {
    fn apply(&self, c: &mut Command) {
        let mut set = |k: &str, v: String| {
            c.arg(format!("--{}={}", k, v));
        };
        if let Some(id) = &self.id {
            set("comp", id.clone())
        }
        if let Some(v) = &self.props {
            set("props", v.to_string())
        }
        if let Some(f) = self.fps {
            set("fps", f.to_string())
        }
        if let Some(t) = self.frame {
            set("frame", t.to_string())
        }
        if let Some(r) = &self.range {
            set("frame-range", format!("{}-{}", r.start, r.end))
        }
        if let Some(v) = &self.codec {
            set("codec", v.clone())
        }
        if let Some(v) = self.concurrency {
            set("concurrency", v.to_string())
        }
        if let Some(v) = self.scale {
            set("scale", v.to_string())
        }
        if let Some(v) = &self.backend {
            set("backend", v.clone())
        }
        if let Some(root) = &self.asset_root {
            c.arg("--asset-root").arg(root);
        }
        if self.mute {
            c.arg("--mute");
        }
    }
}
impl Renderer {
    pub fn render_still_with_dims(
        &self,
        source: &Path,
        opts: &Options,
    ) -> io::Result<(Vec<u8>, u32, u32)> {
        let scratch = ScratchFrame::create()?;
        let target = scratch.0.join("frame.rgb");
        let result = self.render_still(source, &target, opts)?;
        let size = |name: &str| {
            result[name]
                .as_u64()
                .filter(|n| (1..=8192).contains(n))
                .ok_or_else(|| io::Error::other("Missing output dimensions"))
        };
        let (width, height) = (size("width")? as u32, size("height")? as u32);
        let bytes = std::fs::read(target)?;
        if bytes.len() != width as usize * height as usize * 3 {
            return Err(io::Error::other("Incomplete RGB frame"));
        }
        Ok((bytes, width, height))
    }

    pub fn render_still_file(
        &self,
        source: &Path,
        file: &Path,
        opts: &Options,
    ) -> io::Result<Value> {
        self.render_still(source, file, opts)
    }

    pub fn render_media_with_asset_root(
        &self,
        source: &Path,
        file: &Path,
        root: &Path,
        opts: &Options,
    ) -> io::Result<Value> {
        let mut options = opts.clone();
        options.asset_root = Some(root.into());
        self.render_media(source, file, &options)
    }
    pub fn new(cli: impl Into<PathBuf>, engine: impl Into<PathBuf>) -> Self {
        Self {
            runtime: "node".into(),
            cli: cli.into(),
            engine: engine.into(),
        }
    }
    pub fn execute(
        &self,
        source: &Path,
        mode: &str,
        dest: Option<&Path>,
        opts: &Options,
        mut on_event: impl FnMut(&Value),
    ) -> io::Result<Value> {
        let mut cmd = Command::new(&self.runtime);
        cmd.arg(&self.cli)
            .arg(source)
            .arg(mode)
            .env("HFZ_ENGINE", &self.engine)
            .arg("--progress")
            .arg("--json");
        if let Some(dest) = dest {
            cmd.arg(dest);
        }
        opts.apply(&mut cmd);
        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(Stdio::null())
            .spawn()?;
        let mut stderr = child.stderr.take().unwrap();
        let log = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stderr.read_to_end(&mut bytes);
            bytes
        });
        let mut result = None;
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            let line = line?;
            match serde_json::from_str::<Value>(&line) {
                Ok(record) if record["type"] == "result" => result = Some(record["result"].clone()),
                Ok(record) => on_event(&record),
                Err(_) => continue,
            }
        }
        let status = child.wait()?;
        let details = log.join().unwrap_or_default();
        if !status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&details).into_owned(),
            ));
        }
        result.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Missing result"))
    }
    pub fn get_compositions(&self, source: &Path, opts: &Options) -> io::Result<Vec<Composition>> {
        let result = self.execute(source, "compositions", None, opts, |_| {})?;
        result
            .as_array()
            .ok_or_else(|| io::Error::other("Expected an array"))?
            .iter()
            .map(Composition::parse)
            .collect()
    }
    pub fn select_composition(&self, source: &Path, opts: &Options) -> io::Result<Composition> {
        Composition::parse(&self.execute(source, "inspect", None, opts, |_| {})?)
    }
    pub fn render_still(&self, source: &Path, file: &Path, opts: &Options) -> io::Result<Value> {
        self.execute(source, "still", Some(file), opts, |_| {})
    }
    pub fn render_frames(&self, source: &Path, dir: &Path, opts: &Options) -> io::Result<Value> {
        self.execute(source, "frames", Some(dir), opts, |_| {})
    }
    pub fn render_media(&self, source: &Path, file: &Path, opts: &Options) -> io::Result<Value> {
        self.execute(source, "render", Some(file), opts, |_| {})
    }
    pub fn render_audio(&self, source: &Path, file: &Path, opts: &Options) -> io::Result<Value> {
        self.execute(source, "audio", Some(file), opts, |_| {})
    }
    pub fn stitch_frames_to_video(
        &self,
        dir: &Path,
        file: &Path,
        opts: &Options,
    ) -> io::Result<Value> {
        self.execute(dir, "stitch", Some(file), opts, |_| {})
    }
    /// Stream a trusted HFZ1 program directly to the native binary without JS.
    /// Memory consumption on the host is one decoded frame plus the input.
    pub fn replay(&self, program: &[u8], mut present: impl FnMut(u32, &[u8])) -> io::Result<()> {
        if program.len() < 16 || &program[0..4] != b"HFZ1" {
            return Err(io::Error::other("Invalid HFZ1"));
        }
        let field = |i: usize| u32::from_le_bytes(program[i..i + 4].try_into().unwrap());
        let (w, h, count) = (field(4), field(8), field(12));
        if !(1..=8192).contains(&w) || !(1..=8192).contains(&h) || count == 0 {
            return Err(io::Error::other("Invalid dimensions"));
        }
        let mut child = Command::new(&self.engine)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        let result = std::thread::scope(|s| -> io::Result<()> {
            let writer = s.spawn(move || input.write_all(program));
            let mut bytes = vec![0u8; w as usize * h as usize * 4];
            for index in 0..count {
                output.read_exact(&mut bytes)?;
                present(index, &bytes)
            }
            writer
                .join()
                .map_err(|_| io::Error::other("Input writer failed"))?
        });
        drop(output);
        let status = child.wait()?;
        result?;
        if !status.success() {
            return Err(io::Error::other("Replay failed"));
        }
        Ok(())
    }
}
