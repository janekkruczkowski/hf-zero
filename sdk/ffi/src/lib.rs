//! Safe Rust API plus a C ABI over the portable build of the Rattle raster module.
//! Trusted HFZ1 programs only. Buffers are owned and never retained across calls.
use std::cell::RefCell;
#[path = "../../../build/audio.rs"]
mod audio;
#[path = "../../../build/raster.rs"]
mod raster;
struct Job {
    bytes: Vec<u8>,
    pos: usize,
    index: u32,
    target: u32,
    rgba: Vec<u8>,
}
thread_local! {static JOB: RefCell<Option<Job>>=const { RefCell::new(None) };}
fn receive(buf: &mut [u8]) {
    JOB.with(|job| {
        let mut state = job.borrow_mut();
        let q = state.as_mut().unwrap();
        buf.copy_from_slice(&q.bytes[q.pos..q.pos + buf.len()]);
        q.pos += buf.len();
    });
}
fn send(buf: &[u8]) {
    JOB.with(|job| {
        let mut state = job.borrow_mut();
        let q = state.as_mut().unwrap();
        if q.target == q.index {
            q.rgba.extend_from_slice(buf);
        }
        q.index += 1;
    });
}
pub fn frame(src: &[u8], index: u32) -> Result<Vec<u8>, &'static str> {
    if src.len() < 16 || &src[..4] != b"HFZ1" || src.len() > 536870912 {
        return Err("invalid HFZ1 input");
    }
    let count = u32::from_le_bytes(src[12..16].try_into().unwrap());
    if index >= count {
        return Err("frame out of range");
    }
    JOB.with(|cell| {
        if cell.borrow().is_some() {
            return Err("recursive replay");
        }
        cell.replace(Some(Job {
            bytes: src.to_vec(),
            pos: 0,
            index: 0,
            target: index,
            rgba: Vec::new(),
        }));
        let result = std::panic::catch_unwind(raster::render);
        let q = cell.take().unwrap();
        if result.is_err() || q.pos != src.len() {
            return Err("invalid stream");
        }
        Ok(q.rgba)
    })
}
/// # Safety
/// Input and output must be valid disjoint buffers for the specified lengths.
#[no_mangle]
pub unsafe extern "C" fn hfz_frame(
    input: *const u8,
    len: usize,
    index: u32,
    out: *mut u8,
    capacity: usize,
) -> isize {
    if input.is_null() || out.is_null() || len > 536870912 {
        return -1;
    }
    let bytes = std::slice::from_raw_parts(input, len);
    match frame(bytes, index) {
        Err(_) => -1,
        Ok(data) if data.len() > capacity => -2,
        Ok(data) => {
            std::ptr::copy_nonoverlapping(data.as_ptr(), out, data.len());
            data.len() as isize
        }
    }
}
#[cfg(feature = "python")]
mod binding {
    use pyo3::{exceptions::PyValueError, prelude::*, types::PyBytes};
    #[pyfunction]
    fn replay<'py>(py: Python<'py>, data: &[u8], frame: u32) -> PyResult<Bound<'py, PyBytes>> {
        let rgba = super::frame(data, frame).map_err(PyValueError::new_err)?;
        Ok(PyBytes::new(py, &rgba))
    }
    #[pymodule]
    fn hfz_native(m: &Bound<'_, PyModule>) -> PyResult<()> {
        m.add_function(wrap_pyfunction!(replay, m)?)?;
        Ok(())
    }
}
