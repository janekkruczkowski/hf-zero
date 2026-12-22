//! HFZ1 streaming compute backend. Rattle and this renderer consume identical commands.
//! Never select software automatically in hardware-required mode.
use std::env;
use std::io::{self, Read, Write};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Source<R>(R);
impl<R: Read> Source<R> {
    fn word(&mut self) -> Result<u32> {
        let mut b = [0; 4];
        self.0.read_exact(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }
    fn words(&mut self, count: usize) -> Result<Vec<u32>> {
        (0..count).map(|_| self.word()).collect()
    }
    fn dimension(&mut self) -> Result<u32> {
        let v = self.word()?;
        if !(1..=8192).contains(&v) {
            return Err("dimension outside [1,8192]".into());
        }
        Ok(v)
    }
}

mod compute;
mod webgpu;

struct Texture<B> {
    w: u32,
    h: u32,
    buffer: B,
}
trait Backend: Sized {
    type B;
    type Commands;
    fn profile(&self) -> &serde_json::Value;
    fn custom(&self) -> bool;
    fn limit(&self) -> u64;
    fn begin(&self) -> Self::Commands;
    fn allocate(&self, n: u64, read: bool) -> Result<Self::B>;
    fn upload(&self, data: &[u8]) -> Result<Self::B>;
    fn copy(&self, cmd: &mut Self::Commands, from: &Self::B, to: &Self::B, n: u64) -> Result<()>;
    fn clear(&self, cmd: &mut Self::Commands, dst: &Self::B) -> Result<()>;
    fn blank(&self) -> &Self::B;
    fn raster(
        &self,
        cmd: &mut Self::Commands,
        buffers: [&Self::B; 4],
        p: &[u32],
        w: u32,
        h: u32,
    ) -> Result<()>;
    fn finish(&self, encoder: Self::Commands, stage: &Self::B, output: impl Write) -> Result<()>;
    fn run(&self, mut input: Source<impl Read>, mut output: impl Write) -> Result<()> {
        if input.word()? != 0x315a4648 {
            return Err("expected HFZ1".into());
        }
        let w = input.dimension()?;
        let h = input.dimension()?;
        let count = input.word()?;
        if count == 0 {
            return Err("empty stream".into());
        }
        let bytes = w as u64 * h as u64 * 4;
        let max = self.limit();
        if bytes > max {
            return Err("Frame exceeds adapter memory limit".into());
        }
        let surface = || self.allocate(bytes, false);
        let stage = self.allocate(bytes, true)?;
        let mut textures: Vec<Texture<Self::B>> = vec![];
        let mut layers: Vec<Self::B> = vec![];
        let mut spare: Vec<Self::B> = vec![];
        let mut frame = surface()?;
        let mut accum = self.allocate(16, false)?;
        let mut temporal = false;
        let blank = self.blank();
        let mut used = 0usize;
        let mut total = 0;
        let fps = env::var("HFZ_FPS").unwrap_or("30".into()).parse::<f32>()?;
        let start = env::var("HFZ_START").unwrap_or("0".into()).parse::<f32>()?;
        if !fps.is_finite() || fps <= 0.0 || !start.is_finite() {
            return Err("Invalid timeline".into());
        }
        for index in 0..count {
            let mut encoder = self.begin();
            self.clear(&mut encoder, &frame)?;
            loop {
                let op = input.word()?;
                let mut p = vec![
                    op,
                    w,
                    h,
                    index + (start * fps).round() as u32,
                    (start + index as f32 / fps).to_bits(),
                ];
                match op {
                    1 => {
                        let x = input.dimension()?;
                        let y = input.dimension()?;
                        let n = x as usize * y as usize * 4;
                        used += n;
                        if n as u64 > max || used > 268435456 || textures.len() >= 65536 {
                            return Err("texture budget".into());
                        }
                        textures.push(Texture {
                            w: x,
                            h: y,
                            buffer: {
                                let mut data = vec![0u8; n];
                                input.0.read_exact(&mut data)?;
                                self.upload(&data)?
                            },
                        });
                    }
                    6 => {
                        let id = input.word()?;
                        let tex = textures
                            .get(id.wrapping_sub(1) as usize)
                            .ok_or("invalid update")?;
                        let mut data = vec![0u8; tex.w as usize * tex.h as usize * 4];
                        input.0.read_exact(&mut data)?;
                        let buf = self.upload(&data)?;
                        self.copy(&mut encoder, &buf, &tex.buffer, data.len() as u64)?;
                    }
                    2 | 13 => {
                        let cmd = input.words(16)?;
                        if cmd[2] < cmd[0]
                            || cmd[3] < cmd[1]
                            || cmd[2] > w
                            || cmd[3] > h
                            || cmd[4] == 0
                            || cmd[5] == 0
                            || cmd[7] > 255
                        {
                            return Err("invalid layer".into());
                        }
                        p.extend(&cmd);
                        let src = if cmd[9] == 0 {
                            p.extend([0, 0]);
                            blank
                        } else {
                            let tex = textures
                                .get((cmd[9] - 1) as usize)
                                .ok_or("unknown texture")?;
                            p.extend([tex.w, tex.h]);
                            &tex.buffer
                        };
                        self.raster(
                            &mut encoder,
                            [&frame, src, blank, &accum],
                            &p,
                            cmd[2] - cmd[0],
                            cmd[3] - cmd[1],
                        )?;
                    }
                    4 => {
                        p.push(input.word()?);
                        self.raster(&mut encoder, [&frame, blank, blank, &accum], &p, w, h)?
                    }
                    7 | 12 => {
                        if layers.len() >= 32 || bytes * (layers.len() + 1) as u64 > 536870912 {
                            return Err("layer budget".into());
                        }
                        let dst = match spare.pop() {
                            Some(buf) => buf,
                            None => surface()?,
                        };
                        if op == 7 {
                            self.clear(&mut encoder, &dst)?
                        } else {
                            self.copy(&mut encoder, &frame, &dst, bytes)?;
                        }
                        layers.push(frame);
                        frame = dst;
                    }
                    8 => {
                        let base = layers.pop().ok_or("unbalanced stack")?;
                        p.extend(input.words(2)?);
                        if p[5] > 18 || p[6] > 255 {
                            return Err("invalid composition mode or opacity".into());
                        }
                        self.raster(&mut encoder, [&base, &frame, blank, &accum], &p, w, h)?;
                        spare.push(frame);
                        frame = base;
                    }
                    14 => {
                        let base = layers.pop().ok_or("missing previous surface")?;
                        let result = match spare.pop() {
                            Some(buf) => buf,
                            None => surface()?,
                        };
                        p.extend(input.words(5)?);
                        if p[5] > 7 || p[6] > 7 || p[7] > 65536 {
                            return Err("invalid transition".into());
                        }
                        self.raster(&mut encoder, [&result, &base, &frame, &accum], &p, w, h)?;
                        spare.push(frame);
                        spare.push(base);
                        frame = result;
                    }
                    9 => {
                        let r = input.word()?;
                        if r > 128 {
                            return Err("kernel too wide".into());
                        }
                        let kernel = input.words((2 * r + 1) as usize)?;
                        if kernel.iter().map(|&x| x as u64).sum::<u64>() != 65536 {
                            return Err("kernel weights".into());
                        }
                        p.extend([r, 0]);
                        p.extend(kernel);
                        let tmp = match spare.pop() {
                            Some(buf) => buf,
                            None => surface()?,
                        };
                        self.raster(&mut encoder, [&tmp, &frame, blank, &accum], &p, w, h)?;
                        p[6] = 1;
                        self.raster(&mut encoder, [&frame, &tmp, blank, &accum], &p, w, h)?;
                        spare.push(tmp);
                    }
                    10 => {
                        p.extend(input.words(20)?);
                        self.raster(&mut encoder, [&frame, blank, blank, &accum], &p, w, h)?;
                    }
                    11 => {
                        if !temporal {
                            if 4 * bytes > max {
                                return Err("temporal buffer exceeds GPU limit".into());
                            }
                            accum = self.allocate(4 * bytes, false)?;
                            self.clear(&mut encoder, &accum)?;
                            temporal = true;
                        }
                        p.extend(input.words(2)?);
                        total = u32::checked_add(total, p[5]).ok_or("invalid shutter weight")?;
                        if !layers.is_empty() || p[5] == 0 || total > 65536 {
                            return Err("shutter weights".into());
                        }
                        p.push(total);
                        self.raster(&mut encoder, [&frame, blank, blank, &accum], &p, w, h)?;
                        if p[6] != 0 {
                            total = 0;
                        }
                    }
                    3 | 5 => {
                        if !layers.is_empty() || total != 0 {
                            return Err("unclosed group".into());
                        }
                        if op == 5 || self.custom() {
                            p.push(if self.custom() { 1 } else { 0 });
                            self.raster(&mut encoder, [&frame, blank, blank, &accum], &p, w, h)?;
                        }
                        self.copy(&mut encoder, &frame, &stage, bytes)?;
                        self.finish(encoder, &stage, &mut output)?;
                        break;
                    }
                    _ => return Err(format!("unknown op {op}").into()),
                }
            }
        }
        output.flush()?;
        Ok(())
    }
}

fn execute(d: impl Backend) -> Result<()> {
    if env::args().any(|s| s == "--info") {
        println!("{}", d.profile());
        return Ok(());
    }
    eprintln!("{}", d.profile());
    d.run(Source(io::stdin().lock()), io::stdout().lock())
}
fn main() {
    let result = if env::var("HFZ_GPU_API").as_deref() == Ok("opencl") {
        compute::Device::open().and_then(execute)
    } else {
        webgpu::Device::open().and_then(execute)
    };
    if let Err(e) = result {
        eprintln!("hfz-gpu: {e}");
        std::process::exit(1)
    }
}
