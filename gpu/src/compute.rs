//! OpenCL 1.2 compute path for containers exposing NVIDIA CUDA / OpenCL
//! but no Vulkan ICD. Same stream verifier and allocator limits as wgpu.
use super::{Backend, Result};
use opencl3::{
    command_queue::CommandQueue,
    context::Context,
    device::{get_all_devices, Device as Adapter, CL_DEVICE_TYPE_GPU},
    kernel::{ExecuteKernel, Kernel},
    memory::{Buffer, CL_MEM_COPY_HOST_PTR, CL_MEM_READ_WRITE},
    program::Program,
    types::CL_BLOCKING,
};
use std::{cell::RefCell, env, fs, io::Write, ptr};

pub struct Storage {
    data: RefCell<Buffer<u8>>,
    bytes: usize,
}
impl Storage {
    fn new(ctx: &Context, bytes: usize, contents: Option<&[u8]>) -> Result<Self> {
        // CL_MEM_COPY_HOST_PTR copies synchronously. The driver never owns the
        // host slice, so it remains valid to release it immediately afterwards.
        let (flags, source) = match contents {
            Some(data) if data.len() == bytes => (
                CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR,
                data.as_ptr().cast_mut().cast(),
            ),
            None => (CL_MEM_READ_WRITE, ptr::null_mut()),
            _ => return Err("invalid uploaded buffer size".into()),
        };
        let data = unsafe { Buffer::create(ctx, flags, bytes, source)? };
        Ok(Self {
            data: RefCell::new(data),
            bytes,
        })
    }
}
pub struct Device {
    ctx: Context,
    queue: CommandQueue,
    kernel: Kernel,
    dummy: Storage,
    limit: u64,
    profile: serde_json::Value,
    custom: bool,
}
impl Device {
    pub fn open() -> Result<Self> {
        let id = get_all_devices(CL_DEVICE_TYPE_GPU)?
            .into_iter()
            .next()
            .ok_or("No physical OpenCL GPU. Install an OpenCL 1.2 ICD for the GPU driver.")?;
        let adapter = Adapter::new(id);
        if !adapter.endian_little()? {
            return Err("HFZ1 requires little endian OpenCL buffers".into());
        }
        let ctx = Context::from_device(&adapter)?;
        let queue = CommandQueue::create_default(&ctx, 0)?;
        let src = env::var_os("HFZ_SHADER")
            .map(fs::read_to_string)
            .transpose()?;
        let source = include_str!("hfz.cl").replace(
            "//__EFFECT__",
            src.as_deref().unwrap_or(
                "float4 hfz(float4 pixel,float2 uv,float time,uint frame){return pixel;}",
            ),
        );
        let program = Program::create_and_build_from_source(&ctx, &source, "-cl-std=CL1.2")?;
        let kernel = Kernel::create(&program, "raster")?;
        let limit = adapter.max_mem_alloc_size()?;
        let profile = serde_json::json!({"backend":"OpenCL","name":adapter.name()?,"driver":adapter.driver_version()?,"version":adapter.version()?,"deviceType":"Gpu","hardware":true,"maxStorage":limit});
        let dummy = Storage::new(&ctx, 16, Some(&[0; 16]))?;
        Ok(Self {
            ctx,
            queue,
            kernel,
            profile,
            limit,
            dummy,
            custom: src.is_some(),
        })
    }
}
impl Backend for Device {
    type B = Storage;
    type Commands = ();
    fn begin(&self) {}
    fn profile(&self) -> &serde_json::Value {
        &self.profile
    }
    fn custom(&self) -> bool {
        self.custom
    }
    fn limit(&self) -> u64 {
        self.limit
    }
    fn allocate(&self, n: u64, _read: bool) -> Result<Storage> {
        Storage::new(&self.ctx, n as usize, None)
    }
    fn upload(&self, data: &[u8]) -> Result<Storage> {
        Storage::new(&self.ctx, data.len(), Some(data))
    }
    fn blank(&self) -> &Storage {
        &self.dummy
    }
    fn copy(&self, _: &mut (), from: &Storage, to: &Storage, n: u64) -> Result<()> {
        if n > from.bytes as u64 || n > to.bytes as u64 {
            return Err("out of range buffer copy".into());
        }
        // All operations share an in-order queue. The driver retains enqueued
        // buffer references up to completion, including the ephemeral uploads.
        unsafe {
            self.queue.enqueue_copy_buffer(
                &from.data.borrow(),
                &mut to.data.borrow_mut(),
                0,
                0,
                n as usize,
                &[],
            )?;
        }
        Ok(())
    }
    fn clear(&self, _: &mut (), dst: &Storage) -> Result<()> {
        unsafe {
            self.queue
                .enqueue_fill_buffer(&mut dst.data.borrow_mut(), &[0], 0, dst.bytes, &[])?;
        }
        Ok(())
    }
    fn raster(&self, _: &mut (), buffers: [&Storage; 4], p: &[u32], w: u32, h: u32) -> Result<()> {
        if w == 0 || h == 0 {
            return Ok(());
        }
        let params = self.upload(bytemuck::cast_slice(p))?;
        let [dst, src, other, accum] = buffers;
        // The shared HFZ1 parser validates dimensions, group depth, texture
        // handles and parameter lengths before selecting a dispatch opcode.
        unsafe {
            ExecuteKernel::new(&self.kernel)
                .set_arg(&*dst.data.borrow())
                .set_arg(&*src.data.borrow())
                .set_arg(&*other.data.borrow())
                .set_arg(&*accum.data.borrow())
                .set_arg(&*params.data.borrow())
                .set_global_work_sizes(&[w as usize, h as usize])
                .enqueue_nd_range(&self.queue)?;
        }
        Ok(())
    }
    fn finish(&self, _: (), stage: &Storage, mut output: impl Write) -> Result<()> {
        let mut pixels = vec![0u8; stage.bytes];
        unsafe {
            self.queue.enqueue_read_buffer(
                &stage.data.borrow(),
                CL_BLOCKING,
                0,
                &mut pixels,
                &[],
            )?;
        }
        output.write_all(&pixels)?;
        Ok(())
    }
}
