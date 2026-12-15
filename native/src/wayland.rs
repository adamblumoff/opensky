use std::collections::HashMap;

use wayland_client::protocol::{
    wl_buffer::WlBuffer,
    wl_output::{self, WlOutput},
    wl_registry::{self, WlRegistry},
    wl_shm::{self, WlShm},
    wl_shm_pool::WlShmPool,
};
use wayland_client::{Connection, Dispatch, EventQueue, QueueHandle, WEnum, delegate_noop};
use wayland_protocols::xdg::xdg_output::zv1::client::{
    zxdg_output_manager_v1::ZxdgOutputManagerV1,
    zxdg_output_v1::{self, ZxdgOutputV1},
};
use wayland_protocols_wlr::screencopy::v1::client::{
    zwlr_screencopy_frame_v1::{self, ZwlrScreencopyFrameV1},
    zwlr_screencopy_manager_v1::ZwlrScreencopyManagerV1,
};

use crate::image::{FrameProcessor, PixelFormat};
use crate::protocol::CaptureRequest;
use crate::shm::{ShmBuffer, ShmBufferSpec};

const MAX_SYNC_ROUNDTRIPS: usize = 3;

#[derive(Debug)]
pub enum CaptureError {
    /// Recoverable per-request failure (unknown output, mismatched transform/size,
    /// unsupported buffer format, compositor rejected capture). Caller emits 0-length.
    Rejected,
    /// Fatal Wayland transport error; process should exit so parent can restart/fallback.
    Disconnected,
}

#[derive(Debug, Clone, Default)]
struct OutputMeta {
    wl_output_version: u32,
    name: Option<String>,
    /// True only when the latest `wl_output::geometry` reported `Transform::Normal` (0).
    normal_transform: Option<bool>,
    /// Physical mode dimensions from `wl_output::mode` with `Mode::Current`.
    current_mode: Option<(u32, u32)>,
    done: bool,
}

impl OutputMeta {
    fn is_ready(&self) -> bool {
        self.wl_output_version < 2 || self.done
    }

    fn matches_request(&self, req: &CaptureRequest) -> bool {
        self.is_ready()
            && self.name.as_deref() == Some(req.name.as_str())
            && self.normal_transform == Some(true)
            && self.current_mode == Some((req.physical_width, req.physical_height))
    }
}

struct OutputInfo {
    wl_output: WlOutput,
    xdg_output: Option<ZxdgOutputV1>,
    meta: OutputMeta,
}

impl OutputInfo {
    fn release(self) {
        if let Some(xdg) = self.xdg_output {
            xdg.destroy();
        }
        if self.meta.wl_output_version >= 3 {
            self.wl_output.release();
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct BufferOffer {
    shm_format: wl_shm::Format,
    pixel_format: PixelFormat,
    width: u32,
    height: u32,
    stride: u32,
}

struct ActiveCapture {
    offers: Vec<BufferOffer>,
    buffers_done: bool,
    y_invert: bool,
    ready: bool,
    failed: bool,
}

impl ActiveCapture {
    fn new() -> Self {
        Self {
            offers: Vec::with_capacity(4),
            buffers_done: false,
            y_invert: false,
            ready: false,
            failed: false,
        }
    }
}

struct WaylandState {
    wl_shm: Option<WlShm>,
    screencopy_manager: Option<(ZwlrScreencopyManagerV1, u32)>,
    xdg_output_manager: Option<ZxdgOutputManagerV1>,
    outputs: HashMap<u32, OutputInfo>,
    needs_extra_roundtrip: bool,
    active_capture: Option<ActiveCapture>,
}

impl WaylandState {
    fn new() -> Self {
        Self {
            wl_shm: None,
            screencopy_manager: None,
            xdg_output_manager: None,
            outputs: HashMap::new(),
            needs_extra_roundtrip: false,
            active_capture: None,
        }
    }

    fn find_matching_output(&self, req: &CaptureRequest) -> Option<(u32, WlOutput)> {
        let global_name =
            select_output_global(self.outputs.iter().map(|(&id, info)| (id, &info.meta)), req)?;
        let info = self.outputs.get(&global_name)?;
        Some((global_name, info.wl_output.clone()))
    }
}

impl Dispatch<WlRegistry, ()> for WaylandState {
    fn event(
        state: &mut Self,
        registry: &WlRegistry,
        event: wl_registry::Event,
        _: &(),
        _: &Connection,
        qh: &QueueHandle<Self>,
    ) {
        match event {
            wl_registry::Event::Global {
                name,
                interface,
                version,
            } => match interface.as_str() {
                "wl_shm" if state.wl_shm.is_none() => {
                    state.wl_shm = Some(registry.bind::<WlShm, _, _>(name, 1, qh, ()));
                }
                "zwlr_screencopy_manager_v1" if state.screencopy_manager.is_none() => {
                    let bound_ver = version.min(3);
                    let mgr =
                        registry.bind::<ZwlrScreencopyManagerV1, _, _>(name, bound_ver, qh, ());
                    state.screencopy_manager = Some((mgr, bound_ver));
                }
                "zxdg_output_manager_v1" if state.xdg_output_manager.is_none() => {
                    let bound_ver = version.min(3);
                    let mgr = registry.bind::<ZxdgOutputManagerV1, _, _>(name, bound_ver, qh, ());
                    for (&out_global, info) in &mut state.outputs {
                        if info.meta.wl_output_version < 4 && info.xdg_output.is_none() {
                            info.xdg_output =
                                Some(mgr.get_xdg_output(&info.wl_output, qh, out_global));
                            state.needs_extra_roundtrip = true;
                        }
                    }
                    state.xdg_output_manager = Some(mgr);
                }
                "wl_output" => {
                    let bound_ver = version.min(4);
                    let wl_output = registry.bind::<WlOutput, _, _>(name, bound_ver, qh, name);
                    let xdg_output = if bound_ver < 4 {
                        state
                            .xdg_output_manager
                            .as_ref()
                            .map(|mgr| mgr.get_xdg_output(&wl_output, qh, name))
                    } else {
                        None
                    };
                    state.outputs.insert(
                        name,
                        OutputInfo {
                            wl_output,
                            xdg_output,
                            meta: OutputMeta {
                                wl_output_version: bound_ver,
                                name: None,
                                normal_transform: None,
                                current_mode: None,
                                done: false,
                            },
                        },
                    );
                    state.needs_extra_roundtrip = true;
                }
                _ => {}
            },
            wl_registry::Event::GlobalRemove { name } => {
                if let Some(removed) = state.outputs.remove(&name) {
                    removed.release();
                }
            }
            _ => {}
        }
    }
}

impl Dispatch<WlOutput, u32> for WaylandState {
    fn event(
        state: &mut Self,
        _: &WlOutput,
        event: wl_output::Event,
        global_name: &u32,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let Some(info) = state.outputs.get_mut(global_name) else {
            return;
        };
        match event {
            wl_output::Event::Geometry { transform, .. } => {
                info.meta.normal_transform = Some(matches!(
                    transform,
                    WEnum::Value(wl_output::Transform::Normal)
                ));
            }
            wl_output::Event::Mode {
                flags,
                width,
                height,
                ..
            } => {
                let raw_flags = u32::from(flags);
                let current_bit = u32::from(wl_output::Mode::Current);
                if (raw_flags & current_bit) != 0 && width > 0 && height > 0 {
                    info.meta.current_mode = Some((width as u32, height as u32));
                }
            }
            wl_output::Event::Name { name } => {
                info.meta.name = Some(name);
            }
            wl_output::Event::Done => {
                info.meta.done = true;
            }
            _ => {}
        }
    }
}

impl Dispatch<ZxdgOutputV1, u32> for WaylandState {
    fn event(
        state: &mut Self,
        _: &ZxdgOutputV1,
        event: zxdg_output_v1::Event,
        global_name: &u32,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let Some(info) = state.outputs.get_mut(global_name) else {
            return;
        };
        if let zxdg_output_v1::Event::Name { name } = event
            && info.meta.name.is_none()
        {
            info.meta.name = Some(name);
        }
    }
}

impl Dispatch<ZwlrScreencopyFrameV1, ()> for WaylandState {
    fn event(
        state: &mut Self,
        _: &ZwlrScreencopyFrameV1,
        event: zwlr_screencopy_frame_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let Some(capture) = state.active_capture.as_mut() else {
            return;
        };
        match event {
            zwlr_screencopy_frame_v1::Event::Buffer {
                format,
                width,
                height,
                stride,
            } => {
                if let WEnum::Value(shm_format) = format
                    && let Some(pixel_format) = PixelFormat::from_wl_shm(shm_format)
                {
                    capture.offers.push(BufferOffer {
                        shm_format,
                        pixel_format,
                        width,
                        height,
                        stride,
                    });
                }
            }
            zwlr_screencopy_frame_v1::Event::BufferDone => {
                capture.buffers_done = true;
            }
            zwlr_screencopy_frame_v1::Event::Flags { flags } => {
                let raw_flags = u32::from(flags);
                let y_invert_bit = u32::from(zwlr_screencopy_frame_v1::Flags::YInvert);
                capture.y_invert = (raw_flags & y_invert_bit) != 0;
            }
            zwlr_screencopy_frame_v1::Event::Ready { .. } => {
                capture.ready = true;
            }
            zwlr_screencopy_frame_v1::Event::Failed => {
                capture.failed = true;
            }
            _ => {}
        }
    }
}

delegate_noop!(WaylandState: ignore WlShm);
delegate_noop!(WaylandState: WlShmPool);
delegate_noop!(WaylandState: ignore WlBuffer);
delegate_noop!(WaylandState: ZwlrScreencopyManagerV1);
delegate_noop!(WaylandState: ZxdgOutputManagerV1);

pub struct WaylandCapturer {
    event_queue: EventQueue<WaylandState>,
    qh: QueueHandle<WaylandState>,
    _registry: WlRegistry,
    state: WaylandState,
    shm_buffer: Option<ShmBuffer>,
}

impl WaylandCapturer {
    pub fn connect() -> Result<Self, &'static str> {
        let conn = Connection::connect_to_env().map_err(|_| "wayland connect failed")?;
        let mut event_queue = conn.new_event_queue::<WaylandState>();
        let qh = event_queue.handle();
        let display = conn.display();
        let registry = display.get_registry(&qh, ());
        let mut state = WaylandState::new();

        // Initial discovery: globals, then output properties (name/geometry/mode/done).
        event_queue
            .roundtrip(&mut state)
            .map_err(|_| "wayland initial roundtrip failed")?;
        if state.needs_extra_roundtrip {
            state.needs_extra_roundtrip = false;
            event_queue
                .roundtrip(&mut state)
                .map_err(|_| "wayland output sync failed")?;
        }

        if state.wl_shm.is_none() || state.screencopy_manager.is_none() {
            return Err("required wayland globals (wl_shm / zwlr_screencopy_manager_v1) missing");
        }

        Ok(Self {
            event_queue,
            qh,
            _registry: registry,
            state,
            shm_buffer: None,
        })
    }

    fn sync_outputs(&mut self) -> Result<(), CaptureError> {
        for _ in 0..MAX_SYNC_ROUNDTRIPS {
            self.state.needs_extra_roundtrip = false;
            self.event_queue
                .roundtrip(&mut self.state)
                .map_err(|_| CaptureError::Disconnected)?;
            if !self.state.needs_extra_roundtrip {
                break;
            }
        }
        Ok(())
    }

    pub fn capture_jpeg<'a>(
        &mut self,
        req: &CaptureRequest,
        processor: &'a mut FrameProcessor,
    ) -> Result<&'a [u8], CaptureError> {
        // Sync any pending output hotplug/mode/transform updates before capture.
        self.sync_outputs()?;

        let (output_global, wl_output) = self
            .state
            .find_matching_output(req)
            .ok_or(CaptureError::Rejected)?;

        let wl_shm = self
            .state
            .wl_shm
            .clone()
            .ok_or(CaptureError::Disconnected)?;
        let (screencopy_mgr, screencopy_ver) = self
            .state
            .screencopy_manager
            .clone()
            .ok_or(CaptureError::Disconnected)?;

        self.state.active_capture = Some(ActiveCapture::new());
        // overlay_cursor = 0 (matches grim default).
        let frame = screencopy_mgr.capture_output(0, &wl_output, &self.qh, ());
        if self.event_queue.flush().is_err() {
            self.state.active_capture = None;
            frame.destroy();
            return Err(CaptureError::Disconnected);
        }

        // Wait for compositor to advertise SHM buffer parameters.
        loop {
            let done = {
                let cap = self
                    .state
                    .active_capture
                    .as_ref()
                    .expect("active capture exists");
                if cap.failed {
                    true
                } else if screencopy_ver >= 3 {
                    cap.buffers_done
                } else {
                    !cap.offers.is_empty()
                }
            };
            if done {
                break;
            }
            if self.event_queue.blocking_dispatch(&mut self.state).is_err() {
                self.state.active_capture = None;
                frame.destroy();
                return Err(CaptureError::Disconnected);
            }
        }

        let selected_offer = {
            let cap = self
                .state
                .active_capture
                .as_ref()
                .expect("active capture exists");
            if cap.failed {
                None
            } else {
                select_best_offer(&cap.offers, req)
            }
        };

        let Some(offer) = selected_offer else {
            self.state.active_capture = None;
            frame.destroy();
            let _ = self.event_queue.flush();
            return Err(CaptureError::Rejected);
        };

        // Re-check output metadata hasn't changed while waiting for buffer offers.
        if !self
            .state
            .outputs
            .get(&output_global)
            .is_some_and(|info| info.meta.matches_request(req))
        {
            self.state.active_capture = None;
            frame.destroy();
            let _ = self.event_queue.flush();
            return Err(CaptureError::Rejected);
        }

        let spec = ShmBufferSpec {
            format: offer.shm_format,
            width: offer.width,
            height: offer.height,
            stride: offer.stride,
        };

        let need_new_buffer = self
            .shm_buffer
            .as_ref()
            .is_none_or(|buf| !buf.matches(spec));
        if need_new_buffer {
            // Drop old buffer before allocating new one so we hold at most one SHM buffer.
            self.shm_buffer = None;
            match ShmBuffer::new(&wl_shm, &self.qh, spec) {
                Ok(buf) => self.shm_buffer = Some(buf),
                Err(_) => {
                    self.state.active_capture = None;
                    frame.destroy();
                    let _ = self.event_queue.flush();
                    return Err(CaptureError::Rejected);
                }
            }
        }

        let wl_buffer = self
            .shm_buffer
            .as_ref()
            .expect("shm buffer initialized")
            .wl_buffer()
            .clone();
        frame.copy(&wl_buffer);
        if self.event_queue.flush().is_err() {
            self.state.active_capture = None;
            self.shm_buffer = None;
            frame.destroy();
            return Err(CaptureError::Disconnected);
        }

        // Wait for compositor copy completion (`ready` or `failed`).
        loop {
            let done = {
                let cap = self
                    .state
                    .active_capture
                    .as_ref()
                    .expect("active capture exists");
                cap.ready || cap.failed
            };
            if done {
                break;
            }
            if self.event_queue.blocking_dispatch(&mut self.state).is_err() {
                self.state.active_capture = None;
                self.shm_buffer = None;
                frame.destroy();
                return Err(CaptureError::Disconnected);
            }
        }

        let capture_result = self.state.active_capture.take();
        frame.destroy();
        let _ = self.event_queue.flush();

        let Some(cap) = capture_result else {
            self.shm_buffer = None;
            return Err(CaptureError::Rejected);
        };
        if cap.failed || !cap.ready {
            // Do not reuse a buffer after a failed capture.
            self.shm_buffer = None;
            return Err(CaptureError::Rejected);
        }

        // Final verification that the output did not change or vanish mid-capture.
        if !self
            .state
            .outputs
            .get(&output_global)
            .is_some_and(|info| info.meta.matches_request(req))
        {
            return Err(CaptureError::Rejected);
        }

        let shm_buffer = self.shm_buffer.as_ref().expect("shm buffer still live");
        // SAFETY: `zwlr_screencopy_frame_v1::ready` was received and `frame.destroy()` was
        // called, so the compositor is no longer writing to `shm_buffer`. The slice borrow
        // ends before this method returns.
        let pixels = unsafe { shm_buffer.as_slice() };

        processor
            .process_to_jpeg(
                pixels,
                offer.width,
                offer.height,
                offer.stride as usize,
                offer.pixel_format,
                cap.y_invert,
            )
            .map_err(|_| CaptureError::Rejected)
    }
}

fn select_output_global<'a>(
    outputs: impl Iterator<Item = (u32, &'a OutputMeta)>,
    req: &CaptureRequest,
) -> Option<u32> {
    let mut matched: Option<(u32, &OutputMeta)> = None;
    for (global_name, meta) in outputs {
        if meta.name.as_deref() == Some(req.name.as_str()) {
            // Reject ambiguous duplicate names rather than guessing.
            if matched.is_some() {
                return None;
            }
            matched = Some((global_name, meta));
        }
    }
    let (global_name, meta) = matched?;
    if !meta.matches_request(req) {
        return None;
    }
    Some(global_name)
}

fn select_best_offer(offers: &[BufferOffer], req: &CaptureRequest) -> Option<BufferOffer> {
    offers
        .iter()
        .copied()
        .filter(|o| {
            if o.width != req.physical_width || o.height != req.physical_height {
                return false;
            }
            let min_row = match (o.width as usize).checked_mul(o.pixel_format.bytes_per_pixel()) {
                Some(v) => v,
                None => return false,
            };
            if (o.stride as usize) < min_row {
                return false;
            }
            i32::try_from(o.stride)
                .ok()
                .zip(i32::try_from(o.height).ok())
                .and_then(|(s, h)| s.checked_mul(h))
                .is_some_and(|total| total > 0)
        })
        .max_by_key(|o| o.pixel_format.priority())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(name: &str, w: u32, h: u32) -> CaptureRequest {
        CaptureRequest {
            name: name.to_owned(),
            physical_width: w,
            physical_height: h,
        }
    }

    #[test]
    fn offer_selection_rejects_mismatched_dimensions_and_bad_stride() {
        let r = req("DP-1", 2560, 1440);
        let offers = [
            BufferOffer {
                shm_format: wl_shm::Format::Xrgb8888,
                pixel_format: PixelFormat::Bgrx,
                width: 1920,
                height: 1080,
                stride: 1920 * 4,
            },
            BufferOffer {
                shm_format: wl_shm::Format::Xrgb8888,
                pixel_format: PixelFormat::Bgrx,
                width: 2560,
                height: 1440,
                stride: 2560 * 3, // too small for 4bpp
            },
        ];
        assert!(select_best_offer(&offers, &r).is_none());
    }

    #[test]
    fn offer_selection_prefers_direct_8bit_over_10bit() {
        let r = req("eDP-1", 2880, 1920);
        let offers = [
            BufferOffer {
                shm_format: wl_shm::Format::Xrgb2101010,
                pixel_format: PixelFormat::Xrgb2101010,
                width: 2880,
                height: 1920,
                stride: 2880 * 4,
            },
            BufferOffer {
                shm_format: wl_shm::Format::Xrgb8888,
                pixel_format: PixelFormat::Bgrx,
                width: 2880,
                height: 1920,
                stride: 2880 * 4,
            },
        ];
        let best = select_best_offer(&offers, &r).expect("should select offer");
        assert_eq!(best.pixel_format, PixelFormat::Bgrx);
    }

    fn meta(
        name: &str,
        normal_transform: Option<bool>,
        mode: Option<(u32, u32)>,
        done: bool,
    ) -> OutputMeta {
        OutputMeta {
            wl_output_version: 4,
            name: Some(name.to_owned()),
            normal_transform,
            current_mode: mode,
            done,
        }
    }

    #[test]
    fn output_selection_enforces_name_normal_transform_and_dimensions() {
        let dp1 = meta("DP-1", Some(true), Some((2560, 1440)), true);
        let rotated = meta("DP-2", Some(false), Some((2560, 1440)), true);
        let not_done = meta("HDMI-A-1", Some(true), Some((1920, 1080)), false);
        let entries = [(10, &dp1), (11, &rotated), (12, &not_done)];

        assert_eq!(
            select_output_global(entries.iter().copied(), &req("DP-1", 2560, 1440)),
            Some(10)
        );
        // Reject unknown output (never fall back to DP-1).
        assert_eq!(
            select_output_global(entries.iter().copied(), &req("eDP-1", 2560, 1440)),
            None
        );
        // Reject mismatched physical dimensions.
        assert_eq!(
            select_output_global(entries.iter().copied(), &req("DP-1", 1920, 1080)),
            None
        );
        // Reject non-normal transform.
        assert_eq!(
            select_output_global(entries.iter().copied(), &req("DP-2", 2560, 1440)),
            None
        );
        // Reject output before wl_output::done.
        assert_eq!(
            select_output_global(entries.iter().copied(), &req("HDMI-A-1", 1920, 1080)),
            None
        );
    }

    #[test]
    fn output_selection_rejects_duplicate_names() {
        let a = meta("DP-1", Some(true), Some((2560, 1440)), true);
        let b = meta("DP-1", Some(true), Some((2560, 1440)), true);
        let entries = [(1, &a), (2, &b)];
        assert_eq!(
            select_output_global(entries.iter().copied(), &req("DP-1", 2560, 1440)),
            None
        );
    }
}
