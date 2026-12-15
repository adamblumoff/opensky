use std::ffi::c_void;
use std::ptr;

use libc::{c_int, c_uchar, c_ulong};

pub const JPEG_QUALITY: i32 = 78;

const TJSAMP_420: c_int = 2;
const TJFLAG_BOTTOMUP: c_int = 2;
const TJFLAG_NOREALLOC: c_int = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum TjPixelFormat {
    Rgb = 0,
    Bgr = 1,
    Rgbx = 2,
    Bgrx = 3,
    Xbgr = 4,
    Xrgb = 5,
}

impl TjPixelFormat {
    pub const fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Rgb | Self::Bgr => 3,
            Self::Rgbx | Self::Bgrx | Self::Xbgr | Self::Xrgb => 4,
        }
    }
}

unsafe extern "C" {
    fn tjInitCompress() -> *mut c_void;
    fn tjDestroy(handle: *mut c_void) -> c_int;
    fn tjBufSize(width: c_int, height: c_int, jpeg_subsamp: c_int) -> c_ulong;
    fn tjCompress2(
        handle: *mut c_void,
        src_buf: *const c_uchar,
        width: c_int,
        pitch: c_int,
        height: c_int,
        pixel_format: c_int,
        jpeg_buf: *mut *mut c_uchar,
        jpeg_size: *mut c_ulong,
        jpeg_subsamp: c_int,
        jpeg_qual: c_int,
        flags: c_int,
    ) -> c_int;
}

pub struct JpegEncoder {
    handle: *mut c_void,
    out_buf: Vec<u8>,
}

impl JpegEncoder {
    pub fn new() -> Result<Self, &'static str> {
        // SAFETY: tjInitCompress takes no pointers and returns null on failure.
        let handle = unsafe { tjInitCompress() };
        if handle.is_null() {
            return Err("tjInitCompress failed");
        }
        Ok(Self {
            handle,
            out_buf: Vec::new(),
        })
    }

    pub fn encode(
        &mut self,
        src: &[u8],
        width: u32,
        height: u32,
        pitch: usize,
        pixel_format: TjPixelFormat,
        bottom_up: bool,
    ) -> Result<&[u8], &'static str> {
        if width == 0 || height == 0 {
            return Err("empty image dimensions");
        }
        let bpp = pixel_format.bytes_per_pixel();
        let min_row_bytes = (width as usize)
            .checked_mul(bpp)
            .ok_or("row size overflow")?;
        if pitch < min_row_bytes {
            return Err("pitch smaller than row width");
        }
        let required_src = (height as usize - 1)
            .checked_mul(pitch)
            .and_then(|v| v.checked_add(min_row_bytes))
            .ok_or("source buffer size overflow")?;
        if src.len() < required_src {
            return Err("source buffer too small");
        }

        let w = c_int::try_from(width).map_err(|_| "width overflow")?;
        let h = c_int::try_from(height).map_err(|_| "height overflow")?;
        let pitch_i = c_int::try_from(pitch).map_err(|_| "pitch overflow")?;

        // SAFETY: w, h are validated positive i32 values and TJSAMP_420 is a valid enum constant.
        let max_size = unsafe { tjBufSize(w, h, TJSAMP_420) };
        if max_size == c_ulong::MAX || max_size == 0 {
            return Err("tjBufSize failed");
        }
        let needed = usize::try_from(max_size).map_err(|_| "jpeg buffer size overflow")?;
        if self.out_buf.len() < needed {
            self.out_buf.resize(needed, 0);
        }

        let mut jpeg_ptr = self.out_buf.as_mut_ptr();
        let mut jpeg_size: c_ulong = 0;
        let flags = TJFLAG_NOREALLOC | if bottom_up { TJFLAG_BOTTOMUP } else { 0 };

        // SAFETY:
        // - `self.handle` is a live compressor handle created by `tjInitCompress`.
        // - `src` has at least `(height - 1) * pitch + width * bpp` readable bytes.
        // - `self.out_buf` has at least `tjBufSize(w, h, TJSAMP_420)` writable bytes and
        //   `TJFLAG_NOREALLOC` prevents libturbojpeg from reallocating or freeing `jpeg_ptr`.
        let rc = unsafe {
            tjCompress2(
                self.handle,
                src.as_ptr(),
                w,
                pitch_i,
                h,
                pixel_format as c_int,
                &mut jpeg_ptr,
                &mut jpeg_size,
                TJSAMP_420,
                JPEG_QUALITY,
                flags,
            )
        };
        if rc != 0 {
            return Err("tjCompress2 failed");
        }
        let written = usize::try_from(jpeg_size).map_err(|_| "jpeg size overflow")?;
        if written == 0 || written > self.out_buf.len() || u32::try_from(written).is_err() {
            return Err("invalid jpeg output size");
        }
        Ok(&self.out_buf[..written])
    }
}

impl Drop for JpegEncoder {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: handle was created by tjInitCompress and is destroyed once here.
            unsafe {
                tjDestroy(self.handle);
            }
            self.handle = ptr::null_mut();
        }
    }
}

#[cfg(test)]
pub mod test_support {
    use super::*;

    unsafe extern "C" {
        fn tjInitDecompress() -> *mut c_void;
        fn tjDecompressHeader2(
            handle: *mut c_void,
            jpeg_buf: *const c_uchar,
            jpeg_size: c_ulong,
            width: *mut c_int,
            height: *mut c_int,
            jpeg_subsamp: *mut c_int,
        ) -> c_int;
        fn tjDecompress2(
            handle: *mut c_void,
            jpeg_buf: *const c_uchar,
            jpeg_size: c_ulong,
            dst_buf: *mut c_uchar,
            width: c_int,
            pitch: c_int,
            height: c_int,
            pixel_format: c_int,
            flags: c_int,
        ) -> c_int;
    }

    pub fn decode_jpeg_rgb(jpeg: &[u8]) -> Result<(u32, u32, Vec<u8>), &'static str> {
        let handle = unsafe { tjInitDecompress() };
        if handle.is_null() {
            return Err("tjInitDecompress failed");
        }
        let mut width: c_int = 0;
        let mut height: c_int = 0;
        let mut subsamp: c_int = 0;
        let header_rc = unsafe {
            tjDecompressHeader2(
                handle,
                jpeg.as_ptr(),
                jpeg.len() as c_ulong,
                &mut width,
                &mut height,
                &mut subsamp,
            )
        };
        if header_rc != 0 || width <= 0 || height <= 0 {
            unsafe {
                tjDestroy(handle);
            }
            return Err("tjDecompressHeader2 failed");
        }
        let w = width as u32;
        let h = height as u32;
        let mut rgb = vec![0u8; (w as usize) * (h as usize) * 3];
        let decode_rc = unsafe {
            tjDecompress2(
                handle,
                jpeg.as_ptr(),
                jpeg.len() as c_ulong,
                rgb.as_mut_ptr(),
                width,
                width * 3,
                height,
                TjPixelFormat::Rgb as c_int,
                0,
            )
        };
        unsafe {
            tjDestroy(handle);
        }
        if decode_rc != 0 {
            return Err("tjDecompress2 failed");
        }
        Ok((w, h, rgb))
    }
}
