// Feed a complete trusted HFZ1 stream to the same raster module as the native CLI.
// Host callbacks synchronously read and present chunks. The output buffer is reused.
#[link(wasm_import_module = "hfz")]
extern "C" {
    fn read(ptr:*mut u8,len:usize);
    fn present(ptr:*const u8,len:usize);
}
fn receive(buf:&mut [u8]) { unsafe { read(buf.as_mut_ptr(),buf.len()) } }
fn send(buf:&[u8]) { unsafe { present(buf.as_ptr(),buf.len()) } }
#[cfg(not(any(hfz_mesh,hfz_image,hfz_dsp)))]
#[path="../build/audio.rs"]
mod audio;
#[cfg(not(any(hfz_mesh,hfz_image,hfz_dsp)))]
#[path="../build/raster.rs"]
mod raster;
#[cfg(hfz_image)]
#[path = "../build/png.rs"]
mod png;
#[cfg(hfz_image)]
#[path = "../build/jpeg.rs"]
mod jpeg;
#[cfg(hfz_image)]
#[path = "../build/gif.rs"]
mod gif;
#[cfg(hfz_image)]
#[path = "../build/image.rs"]
mod raster;
#[cfg(hfz_dsp)]
mod lanes;
#[cfg(hfz_dsp)]
use lanes::{Lanes,Levels};
#[cfg(hfz_dsp)]
#[path = "../build/dsp.rs"]
mod raster;
#[cfg(hfz_mesh)]
#[path="../build/mesh.rs"]
mod raster;
#[no_mangle]
pub extern "C" fn render() { raster::render() }
#[no_mangle]
pub extern "C" fn rational_fps_q16(n:u32,d:u32)->u32 {
    if d==0 {return 0}
    (((n as u64)*65536+(d as u64)/2)/d as u64).min(u32::MAX as u64) as u32
}
