// Local I/O adapter for machines without the Rattle compiler.
use std::io::{Read, Write};
fn receive(buf: &mut [u8]) { std::io::stdin().read_exact(buf).unwrap() }
fn send(buf: &[u8]) { std::io::stdout().write_all(buf).unwrap() }
#[cfg(not(any(hfz_mesh,hfz_image,hfz_dsp)))]
#[path = "../build/audio.rs"]
mod audio;
#[cfg(not(any(hfz_mesh,hfz_image,hfz_dsp)))]
#[path = "../build/raster.rs"]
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
#[path = "../build/mesh.rs"]
mod raster;
fn main() { raster::render() }
