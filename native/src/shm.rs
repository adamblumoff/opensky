use std::ffi::CStr;
use std::os::fd::{AsFd, AsRawFd, FromRawFd, OwnedFd};
use std::ptr::{self, NonNull};

use wayland_client::QueueHandle;
use wayland_client::protocol::{wl_buffer::WlBuffer, wl_shm, wl_shm_pool::WlShmPool};

const MEMFD_NAME: &CStr = c"opensky-capture-shm";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShmBufferSpec {
    pub format: wl_shm::Format,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
}

/// Ephemeral RAM-backed Wayland shared memory buffer (`memfd_create` + `mmap`).
/// Never creates files on disk and is safely reusable across serialized captures
/// when the buffer specification matches.
pub struct ShmBuffer {
    spec: ShmBufferSpec,
    pool: WlShmPool,
    buffer: WlBuffer,
    ptr: NonNull<u8>,
    len: usize,
}

impl ShmBuffer {
    pub fn new<D>(
        shm: &wl_shm::WlShm,
        qh: &QueueHandle<D>,
        spec: ShmBufferSpec,
    ) -> Result<Self, &'static str>
    where
        D: wayland_client::Dispatch<WlShmPool, ()>
            + wayland_client::Dispatch<WlBuffer, ()>
            + 'static,
    {
        let width_i32 = i32::try_from(spec.width).map_err(|_| "shm width overflow")?;
        let height_i32 = i32::try_from(spec.height).map_err(|_| "shm height overflow")?;
        let stride_i32 = i32::try_from(spec.stride).map_err(|_| "shm stride overflow")?;
        let size_i32 = stride_i32
            .checked_mul(height_i32)
            .ok_or("shm buffer size overflow")?;
        if size_i32 <= 0 {
            return Err("invalid shm buffer size");
        }
        let len = size_i32 as usize;

        // Create an anonymous RAM-only file descriptor (never touches filesystem).
        // SAFETY: MEMFD_NAME is a valid NUL-terminated C string.
        let raw_fd = unsafe { libc::memfd_create(MEMFD_NAME.as_ptr(), libc::MFD_CLOEXEC) };
        if raw_fd < 0 {
            return Err("memfd_create failed");
        }
        // SAFETY: raw_fd is a newly created valid fd owned exclusively here.
        let fd = unsafe { OwnedFd::from_raw_fd(raw_fd) };

        // SAFETY: fd is a valid open memfd and len fits in off_t.
        let trunc_rc = unsafe { libc::ftruncate(fd.as_raw_fd(), len as libc::off_t) };
        if trunc_rc != 0 {
            return Err("ftruncate on memfd failed");
        }

        // SAFETY: fd is sized to `len` bytes; MAP_SHARED allows the Wayland compositor
        // to write captured pixels into the shared pages.
        let mapped = unsafe {
            libc::mmap(
                ptr::null_mut(),
                len,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                fd.as_raw_fd(),
                0,
            )
        };
        if mapped == libc::MAP_FAILED || mapped.is_null() {
            return Err("mmap on memfd failed");
        }
        let ptr = NonNull::new(mapped.cast::<u8>()).ok_or("null mmap pointer")?;

        let pool = shm.create_pool(fd.as_fd(), size_i32, qh, ());
        let buffer = pool.create_buffer(0, width_i32, height_i32, stride_i32, spec.format, qh, ());

        // `fd` is dropped here; the mapping and Wayland socket SCM_RIGHTS dup keep the backing RAM alive.
        Ok(Self {
            spec,
            pool,
            buffer,
            ptr,
            len,
        })
    }

    pub fn matches(&self, spec: ShmBufferSpec) -> bool {
        self.spec == spec
    }

    pub fn wl_buffer(&self) -> &WlBuffer {
        &self.buffer
    }

    /// Returns a read-only slice over the shared memory buffer.
    ///
    /// # Safety
    /// The caller must ensure the Wayland compositor is not concurrently writing to
    /// this buffer (i.e. only call after `zwlr_screencopy_frame_v1::ready` and before
    /// issuing any subsequent `copy` using this buffer).
    pub unsafe fn as_slice(&self) -> &[u8] {
        // SAFETY: `self.ptr` points to a valid `MAP_SHARED` mapping of `self.len` bytes
        // that lives for the lifetime of `self`, and the caller guarantees exclusive read access.
        unsafe { std::slice::from_raw_parts(self.ptr.as_ptr(), self.len) }
    }
}

impl Drop for ShmBuffer {
    fn drop(&mut self) {
        self.buffer.destroy();
        self.pool.destroy();
        // SAFETY: `self.ptr` and `self.len` come from a successful `libc::mmap` call.
        unsafe {
            libc::munmap(self.ptr.as_ptr().cast(), self.len);
        }
    }
}
