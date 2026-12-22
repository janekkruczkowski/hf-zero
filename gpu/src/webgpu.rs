use super::{Backend, Result};
use std::{env, fs, io::Write};
use wgpu::util::DeviceExt;
use wgpu::{Buffer, BufferUsages as U};
pub struct Device {
    gpu: wgpu::Device,
    queue: wgpu::Queue,
    compute: wgpu::ComputePipeline,
    dummy: Buffer,
    profile: serde_json::Value,
    custom: bool,
}
impl Device {
    pub fn open() -> Result<Self> {
        let backend = match env::var("HFZ_GPU_API").as_deref() {
            Ok("vulkan") => wgpu::Backends::VULKAN,
            Ok("metal") => wgpu::Backends::METAL,
            Ok("dx12") => wgpu::Backends::DX12,
            Ok("auto") | Err(_) => wgpu::Backends::PRIMARY,
            _ => return Err("Use HFZ_GPU_API=vulkan, metal, dx12, opencl or auto".into()),
        };
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: backend,
            ..Default::default()
        });
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            force_fallback_adapter: false,
        }))
        .ok_or("No compatible adapter available")?;
        let info = adapter.get_info();
        let physical = matches!(
            info.device_type,
            wgpu::DeviceType::IntegratedGpu | wgpu::DeviceType::DiscreteGpu
        );
        if env::var_os("HFZ_GPU_HARDWARE").is_some() && !physical {
            return Err(format!("Requested a physical GPU, found {}", info.name).into());
        }
        let limits = adapter.limits();
        let profile = serde_json::json!({"name":info.name,"backend":format!("{:?}",info.backend),
            "deviceType":format!("{:?}",info.device_type),"driver":info.driver,"hardware":physical,
            "maxStorage":limits.max_storage_buffer_binding_size});
        let (gpu, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("HF Zero"),
                required_features: wgpu::Features::empty(),
                required_limits: limits,
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))?;
        let shader = env::var_os("HFZ_SHADER")
            .map(fs::read_to_string)
            .transpose()?;
        let source = include_str!("hfz.wgsl").replace(
            "//__EFFECT__",
            shader.as_deref().unwrap_or(
                "fn hfz(pixel:vec4f, uv:vec2f, time:f32, frame:u32)->vec4f{return pixel;}",
            ),
        );
        gpu.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = gpu.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("HFZ compute"),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        });
        let compute = gpu.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("HFZ raster"),
            module: &module,
            layout: None,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        if let Some(err) = pollster::block_on(gpu.pop_error_scope()) {
            return Err(err.into());
        }
        let dummy = gpu.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: 16,
            usage: U::STORAGE,
            mapped_at_creation: false,
        });
        Ok(Self {
            gpu,
            queue,
            compute,
            dummy,
            profile,
            custom: shader.is_some(),
        })
    }
    fn new_buffer(&self, size: u64, usage: U, label: &str) -> Buffer {
        self.gpu.create_buffer(&wgpu::BufferDescriptor {
            label: Some(label),
            size,
            usage,
            mapped_at_creation: false,
        })
    }
}
impl Backend for Device {
    type B = Buffer;
    type Commands = wgpu::CommandEncoder;
    fn profile(&self) -> &serde_json::Value {
        &self.profile
    }
    fn custom(&self) -> bool {
        self.custom
    }
    fn limit(&self) -> u64 {
        self.gpu.limits().max_storage_buffer_binding_size as u64
    }
    fn begin(&self) -> Self::Commands {
        self.gpu.create_command_encoder(&Default::default())
    }
    fn allocate(&self, n: u64, read: bool) -> Result<Self::B> {
        Ok(self.new_buffer(
            n,
            if read {
                U::MAP_READ | U::COPY_DST
            } else {
                U::STORAGE | U::COPY_DST | U::COPY_SRC
            },
            "HFZ surface",
        ))
    }
    fn upload(&self, data: &[u8]) -> Result<Self::B> {
        Ok(self
            .gpu
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("HFZ upload"),
                contents: data,
                usage: U::STORAGE | U::COPY_SRC | U::COPY_DST,
            }))
    }
    fn copy(&self, cmd: &mut Self::Commands, from: &Buffer, to: &Buffer, n: u64) -> Result<()> {
        cmd.copy_buffer_to_buffer(from, 0, to, 0, n);
        Ok(())
    }
    fn clear(&self, cmd: &mut Self::Commands, dst: &Buffer) -> Result<()> {
        cmd.clear_buffer(dst, 0, None);
        Ok(())
    }
    fn blank(&self) -> &Buffer {
        &self.dummy
    }
    fn raster(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        storage: [&Buffer; 4],
        words: &[u32],
        w: u32,
        h: u32,
    ) -> Result<()> {
        if w == 0 || h == 0 {
            return Ok(());
        }
        let params = self
            .gpu
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("HFZ instruction"),
                contents: bytemuck::cast_slice(words),
                usage: U::STORAGE,
            });
        let [dst, src, other, accum] = storage;
        let items = [dst, src, other, accum, &params];
        let entries: Vec<_> = items
            .iter()
            .enumerate()
            .map(|(i, b)| wgpu::BindGroupEntry {
                binding: i as u32,
                resource: b.as_entire_binding(),
            })
            .collect();
        let bg = self.gpu.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("HFZ stream"),
            layout: &self.compute.get_bind_group_layout(0),
            entries: &entries,
        });
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
        pass.set_pipeline(&self.compute);
        pass.set_bind_group(0, &bg, &[]);
        pass.dispatch_workgroups(w.div_ceil(8), h.div_ceil(8), 1);
        Ok(())
    }
    fn finish(
        &self,
        encoder: Self::Commands,
        stage: &Buffer,
        mut output: impl Write,
    ) -> Result<()> {
        self.queue.submit(Some(encoder.finish()));
        let slice = stage.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |success| {
            let _ = tx.send(success);
        });
        self.gpu.poll(wgpu::Maintain::Wait);
        rx.recv()??;
        output.write_all(&slice.get_mapped_range())?;
        stage.unmap();
        Ok(())
    }
}
