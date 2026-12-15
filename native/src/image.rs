use wayland_client::protocol::wl_shm;

use crate::jpeg::{JpegEncoder, TjPixelFormat};

pub const MAX_FRAME_DIM: u32 = 1440;

const WEIGHT_SHIFT: u32 = 14;
const WEIGHT_SUM: u64 = 1 << WEIGHT_SHIFT; // 16384

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelFormat {
    /// [B, G, R, X/A] in memory (WL_SHM_FORMAT_ARGB8888 / XRGB8888)
    Bgrx,
    /// [R, G, B, X/A] in memory (WL_SHM_FORMAT_ABGR8888 / XBGR8888)
    Rgbx,
    /// [X/A, R, G, B] in memory (WL_SHM_FORMAT_BGRA8888 / BGRX8888)
    Xrgb,
    /// [X/A, B, G, R] in memory (WL_SHM_FORMAT_RGBA8888 / RGBX8888)
    Xbgr,
    /// [B, G, R] in memory (WL_SHM_FORMAT_RGB888)
    Bgr24,
    /// [R, G, B] in memory (WL_SHM_FORMAT_BGR888)
    Rgb24,
    /// Little-endian u32 [31:0] = x:R:G:B 2:10:10:10
    Xrgb2101010,
    /// Little-endian u32 [31:0] = x:B:G:R 2:10:10:10
    Xbgr2101010,
    /// Little-endian u32 [31:0] = R:G:B:x 10:10:10:2
    Rgbx1010102,
    /// Little-endian u32 [31:0] = B:G:R:x 10:10:10:2
    Bgrx1010102,
}

impl PixelFormat {
    pub fn from_wl_shm(format: wl_shm::Format) -> Option<Self> {
        match format {
            wl_shm::Format::Argb8888 | wl_shm::Format::Xrgb8888 => Some(Self::Bgrx),
            wl_shm::Format::Abgr8888 | wl_shm::Format::Xbgr8888 => Some(Self::Rgbx),
            wl_shm::Format::Bgra8888 | wl_shm::Format::Bgrx8888 => Some(Self::Xrgb),
            wl_shm::Format::Rgba8888 | wl_shm::Format::Rgbx8888 => Some(Self::Xbgr),
            wl_shm::Format::Rgb888 => Some(Self::Bgr24),
            wl_shm::Format::Bgr888 => Some(Self::Rgb24),
            wl_shm::Format::Xrgb2101010 | wl_shm::Format::Argb2101010 => Some(Self::Xrgb2101010),
            wl_shm::Format::Xbgr2101010 | wl_shm::Format::Abgr2101010 => Some(Self::Xbgr2101010),
            wl_shm::Format::Rgbx1010102 | wl_shm::Format::Rgba1010102 => Some(Self::Rgbx1010102),
            wl_shm::Format::Bgrx1010102 | wl_shm::Format::Bgra1010102 => Some(Self::Bgrx1010102),
            _ => None,
        }
    }

    /// Preference score when a compositor advertises multiple SHM formats.
    /// Prefer direct 32-bit 8bpc formats over 10bpc or 24-bit formats.
    pub const fn priority(self) -> u8 {
        match self {
            Self::Bgrx | Self::Rgbx | Self::Xrgb | Self::Xbgr => 3,
            Self::Bgr24 | Self::Rgb24 => 2,
            Self::Xrgb2101010 | Self::Xbgr2101010 | Self::Rgbx1010102 | Self::Bgrx1010102 => 1,
        }
    }

    pub const fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Bgr24 | Self::Rgb24 => 3,
            _ => 4,
        }
    }

    /// Returns the matching libturbojpeg format if pixels can be fed directly
    /// (without bit-unpacking).
    pub const fn direct_tj_format(self) -> Option<TjPixelFormat> {
        match self {
            Self::Bgrx => Some(TjPixelFormat::Bgrx),
            Self::Rgbx => Some(TjPixelFormat::Rgbx),
            Self::Xrgb => Some(TjPixelFormat::Xrgb),
            Self::Xbgr => Some(TjPixelFormat::Xbgr),
            Self::Bgr24 => Some(TjPixelFormat::Bgr),
            Self::Rgb24 => Some(TjPixelFormat::Rgb),
            Self::Xrgb2101010 | Self::Xbgr2101010 | Self::Rgbx1010102 | Self::Bgrx1010102 => None,
        }
    }

    pub const fn is_direct_rgba4(self) -> bool {
        matches!(self, Self::Bgrx | Self::Rgbx | Self::Xrgb | Self::Xbgr)
    }
}

/// Computes target dimensions so the longest side is <= `MAX_FRAME_DIM`
/// while preserving aspect ratio and never upscaling.
pub fn target_dimensions(src_w: u32, src_h: u32) -> (u32, u32) {
    debug_assert!(src_w > 0 && src_h > 0);
    if src_w <= MAX_FRAME_DIM && src_h <= MAX_FRAME_DIM {
        return (src_w, src_h);
    }
    if src_w >= src_h {
        let dst_w = MAX_FRAME_DIM;
        let dst_h = ((src_h as u64 * MAX_FRAME_DIM as u64 + (src_w as u64 / 2)) / src_w as u64)
            .clamp(1, MAX_FRAME_DIM as u64) as u32;
        (dst_w, dst_h)
    } else {
        let dst_h = MAX_FRAME_DIM;
        let dst_w = ((src_w as u64 * MAX_FRAME_DIM as u64 + (src_h as u64 / 2)) / src_h as u64)
            .clamp(1, MAX_FRAME_DIM as u64) as u32;
        (dst_w, dst_h)
    }
}

#[derive(Clone, Copy)]
struct Span {
    start: u32,
    weight_offset: u32,
    len: u16,
}

struct FilterPlan {
    src_len: u32,
    dst_len: u32,
    spans: Vec<Span>,
    weights: Vec<u16>,
}

impl FilterPlan {
    fn new(src_len: u32, dst_len: u32) -> Self {
        debug_assert!(src_len >= dst_len && dst_len > 0);
        let mut spans = Vec::with_capacity(dst_len as usize);
        let mut weights = Vec::with_capacity(src_len as usize + dst_len as usize);
        let src_u64 = src_len as u64;
        let dst_u64 = dst_len as u64;

        for d in 0..dst_u64 {
            let start_num = d * src_u64;
            let end_num = (d + 1) * src_u64;
            let s_first = (start_num / dst_u64) as u32;
            let s_last = ((end_num - 1) / dst_u64) as u32;
            let weight_offset = weights.len() as u32;
            let len = (s_last - s_first + 1) as u16;

            let mut cum_overlap = 0u64;
            let mut prev_scaled = 0u64;

            for s in s_first..=s_last {
                let s_start = s as u64 * dst_u64;
                let s_end = (s as u64 + 1) * dst_u64;
                let overlap = end_num.min(s_end) - start_num.max(s_start);
                cum_overlap += overlap;
                let next_scaled = (cum_overlap * WEIGHT_SUM + (src_u64 / 2)) / src_u64;
                let w = (next_scaled - prev_scaled) as u16;
                prev_scaled = next_scaled;
                weights.push(w);
            }

            debug_assert_eq!(prev_scaled, WEIGHT_SUM);

            spans.push(Span {
                start: s_first,
                weight_offset,
                len,
            });
        }

        Self {
            src_len,
            dst_len,
            spans,
            weights,
        }
    }
}

pub struct FrameProcessor {
    encoder: JpegEncoder,
    x_plan: Option<FilterPlan>,
    y_plan: Option<FilterPlan>,
    /// Reusable downscaled or unpacked 4-byte-per-pixel output buffer.
    work_buf: Vec<u8>,
    /// Reusable single-row unpack buffer for 10-bit or 24-bit source rows.
    src_row_rgbx: Vec<u8>,
    /// L1-cache-resident horizontally filtered row (12-bit fixed point per channel).
    h_row: Vec<[u16; 4]>,
    /// L1-cache-resident vertical accumulator row.
    v_acc: Vec<[u32; 4]>,
}

impl FrameProcessor {
    pub fn new() -> Result<Self, &'static str> {
        Ok(Self {
            encoder: JpegEncoder::new()?,
            x_plan: None,
            y_plan: None,
            work_buf: Vec::new(),
            src_row_rgbx: Vec::new(),
            h_row: Vec::new(),
            v_acc: Vec::new(),
        })
    }

    pub fn process_to_jpeg(
        &mut self,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        stride: usize,
        format: PixelFormat,
        y_invert: bool,
    ) -> Result<&[u8], &'static str> {
        if src_w == 0 || src_h == 0 {
            return Err("empty source frame");
        }
        let bpp = format.bytes_per_pixel();
        let min_row = (src_w as usize)
            .checked_mul(bpp)
            .ok_or("row bytes overflow")?;
        if stride < min_row {
            return Err("stride smaller than row width");
        }
        let required_len = (src_h as usize - 1)
            .checked_mul(stride)
            .and_then(|v| v.checked_add(min_row))
            .ok_or("source frame size overflow")?;
        if src.len() < required_len {
            return Err("source buffer truncated");
        }

        let (dst_w, dst_h) = target_dimensions(src_w, src_h);

        // Zero-copy fast path: no downscale and format supported directly by libturbojpeg.
        if dst_w == src_w && dst_h == src_h {
            if let Some(tj_fmt) = format.direct_tj_format() {
                return self
                    .encoder
                    .encode(src, src_w, src_h, stride, tj_fmt, y_invert);
            }

            // 10-bit format without downscaling: unpack full frame into work_buf as RGBX.
            let dst_stride = (dst_w as usize) * 4;
            let dst_len = dst_stride * (dst_h as usize);
            if self.work_buf.len() < dst_len {
                self.work_buf.resize(dst_len, 0);
            }
            for dy in 0..dst_h as usize {
                let sy = if y_invert {
                    src_h as usize - 1 - dy
                } else {
                    dy
                };
                let src_row = &src[sy * stride..sy * stride + min_row];
                let dst_row = &mut self.work_buf[dy * dst_stride..(dy + 1) * dst_stride];
                unpack_row_to_rgbx(src_row, dst_row, src_w as usize, format);
            }
            return self.encoder.encode(
                &self.work_buf[..dst_len],
                dst_w,
                dst_h,
                dst_stride,
                TjPixelFormat::Rgbx,
                false,
            );
        }

        // Downscaling path.
        let dst_stride = (dst_w as usize) * 4;
        let dst_len = dst_stride * (dst_h as usize);
        if self.work_buf.len() < dst_len {
            self.work_buf.resize(dst_len, 0);
        }

        let tj_fmt = if let Some(direct) = format.direct_tj_format()
            && format.is_direct_rgba4()
        {
            if src_w == dst_w * 2 && src_h == dst_h * 2 {
                downscale_2x_rgba4(
                    src,
                    stride,
                    src_h as usize,
                    &mut self.work_buf[..dst_len],
                    dst_w as usize,
                    dst_h as usize,
                    y_invert,
                );
            } else {
                self.downscale_area_rgba4(src, src_w, src_h, stride, dst_w, dst_h, y_invert);
            }
            direct
        } else {
            self.downscale_area_unpacked(src, src_w, src_h, stride, dst_w, dst_h, format, y_invert);
            TjPixelFormat::Rgbx
        };

        self.encoder.encode(
            &self.work_buf[..dst_len],
            dst_w,
            dst_h,
            dst_stride,
            tj_fmt,
            false,
        )
    }

    fn ensure_plans(&mut self, src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) {
        let need_x = self
            .x_plan
            .as_ref()
            .is_none_or(|p| p.src_len != src_w || p.dst_len != dst_w);
        if need_x {
            self.x_plan = Some(FilterPlan::new(src_w, dst_w));
        }
        let need_y = self
            .y_plan
            .as_ref()
            .is_none_or(|p| p.src_len != src_h || p.dst_len != dst_h);
        if need_y {
            self.y_plan = Some(FilterPlan::new(src_h, dst_h));
        }
        if self.h_row.len() < dst_w as usize {
            self.h_row.resize(dst_w as usize, [0; 4]);
        }
        if self.v_acc.len() < dst_w as usize {
            self.v_acc.resize(dst_w as usize, [0; 4]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn downscale_area_rgba4(
        &mut self,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        stride: usize,
        dst_w: u32,
        dst_h: u32,
        y_invert: bool,
    ) {
        self.ensure_plans(src_w, src_h, dst_w, dst_h);
        let x_plan = self.x_plan.as_ref().expect("x_plan initialized");
        let y_plan = self.y_plan.as_ref().expect("y_plan initialized");

        let dst_w_usize = dst_w as usize;
        let dst_stride = dst_w_usize * 4;
        let src_row_bytes = (src_w as usize) * 4;
        let h_row = &mut self.h_row[..dst_w_usize];
        let v_acc = &mut self.v_acc[..dst_w_usize];
        let mut cached_sy: Option<usize> = None;

        for dy in 0..dst_h as usize {
            v_acc.fill([0; 4]);
            let y_span = y_plan.spans[dy];
            let y_weights = &y_plan.weights[y_span.weight_offset as usize
                ..y_span.weight_offset as usize + y_span.len as usize];

            for (offset, &wy) in y_weights.iter().enumerate() {
                let sy_logical = y_span.start as usize + offset;
                let sy = if y_invert {
                    src_h as usize - 1 - sy_logical
                } else {
                    sy_logical
                };
                if cached_sy != Some(sy) {
                    let src_row = &src[sy * stride..sy * stride + src_row_bytes];
                    filter_row_horizontal_rgba4(src_row, x_plan, h_row);
                    cached_sy = Some(sy);
                }
                accumulate_vertical_row(v_acc, h_row, wy as u32);
            }

            let dst_row = &mut self.work_buf[dy * dst_stride..(dy + 1) * dst_stride];
            finalize_vertical_row(v_acc, dst_row);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn downscale_area_unpacked(
        &mut self,
        src: &[u8],
        src_w: u32,
        src_h: u32,
        stride: usize,
        dst_w: u32,
        dst_h: u32,
        format: PixelFormat,
        y_invert: bool,
    ) {
        self.ensure_plans(src_w, src_h, dst_w, dst_h);
        let src_row_rgbx_len = (src_w as usize) * 4;
        if self.src_row_rgbx.len() < src_row_rgbx_len {
            self.src_row_rgbx.resize(src_row_rgbx_len, 0);
        }

        let x_plan = self.x_plan.as_ref().expect("x_plan initialized");
        let y_plan = self.y_plan.as_ref().expect("y_plan initialized");

        let dst_w_usize = dst_w as usize;
        let dst_stride = dst_w_usize * 4;
        let src_min_row = (src_w as usize) * format.bytes_per_pixel();
        let h_row = &mut self.h_row[..dst_w_usize];
        let v_acc = &mut self.v_acc[..dst_w_usize];
        let src_row_rgbx = &mut self.src_row_rgbx[..src_row_rgbx_len];
        let mut cached_sy: Option<usize> = None;

        for dy in 0..dst_h as usize {
            v_acc.fill([0; 4]);
            let y_span = y_plan.spans[dy];
            let y_weights = &y_plan.weights[y_span.weight_offset as usize
                ..y_span.weight_offset as usize + y_span.len as usize];

            for (offset, &wy) in y_weights.iter().enumerate() {
                let sy_logical = y_span.start as usize + offset;
                let sy = if y_invert {
                    src_h as usize - 1 - sy_logical
                } else {
                    sy_logical
                };
                if cached_sy != Some(sy) {
                    let raw_row = &src[sy * stride..sy * stride + src_min_row];
                    unpack_row_to_rgbx(raw_row, src_row_rgbx, src_w as usize, format);
                    filter_row_horizontal_rgba4(src_row_rgbx, x_plan, h_row);
                    cached_sy = Some(sy);
                }
                accumulate_vertical_row(v_acc, h_row, wy as u32);
            }

            let dst_row = &mut self.work_buf[dy * dst_stride..(dy + 1) * dst_stride];
            finalize_vertical_row(v_acc, dst_row);
        }
    }
}

/// Fast path for exact 2x2 area downscale (e.g. 2880x1920 -> 1440x960 on Surface).
fn downscale_2x_rgba4(
    src: &[u8],
    stride: usize,
    src_h: usize,
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    y_invert: bool,
) {
    let dst_stride = dst_w * 4;
    let src_row_bytes = dst_w * 8;
    for dy in 0..dst_h {
        let (sy0, sy1) = if y_invert {
            (src_h - 1 - dy * 2, src_h - 2 - dy * 2)
        } else {
            (dy * 2, dy * 2 + 1)
        };
        let row0 = &src[sy0 * stride..sy0 * stride + src_row_bytes];
        let row1 = &src[sy1 * stride..sy1 * stride + src_row_bytes];
        let out = &mut dst[dy * dst_stride..(dy + 1) * dst_stride];

        for ((p0, p1), dst_px) in row0
            .as_chunks::<8>()
            .0
            .iter()
            .zip(row1.as_chunks::<8>().0.iter())
            .zip(out.as_chunks_mut::<4>().0.iter_mut())
        {
            dst_px[0] =
                ((p0[0] as u16 + p0[4] as u16 + p1[0] as u16 + p1[4] as u16 + 2) >> 2) as u8;
            dst_px[1] =
                ((p0[1] as u16 + p0[5] as u16 + p1[1] as u16 + p1[5] as u16 + 2) >> 2) as u8;
            dst_px[2] =
                ((p0[2] as u16 + p0[6] as u16 + p1[2] as u16 + p1[6] as u16 + 2) >> 2) as u8;
            dst_px[3] =
                ((p0[3] as u16 + p0[7] as u16 + p1[3] as u16 + p1[7] as u16 + 2) >> 2) as u8;
        }
    }
}

/// Horizontally filters one 4-byte-per-pixel row into 12-bit fixed-point values
/// (max `255 * 16 = 4080`), preserving 4 fractional bits for the vertical pass.
#[inline]
fn filter_row_horizontal_rgba4(src_row: &[u8], x_plan: &FilterPlan, h_row: &mut [[u16; 4]]) {
    for (dst_px, span) in h_row.iter_mut().zip(x_plan.spans.iter()) {
        let mut s0 = 0u32;
        let mut s1 = 0u32;
        let mut s2 = 0u32;
        let mut s3 = 0u32;

        let base = span.start as usize * 4;
        let weights = &x_plan.weights
            [span.weight_offset as usize..span.weight_offset as usize + span.len as usize];
        let src_slice = &src_row[base..base + span.len as usize * 4];

        for (px, &w) in src_slice.as_chunks::<4>().0.iter().zip(weights.iter()) {
            let w = w as u32;
            s0 += px[0] as u32 * w;
            s1 += px[1] as u32 * w;
            s2 += px[2] as u32 * w;
            s3 += px[3] as u32 * w;
        }

        // Shift right by 10 (14 - 4) with rounding -> 0..=4080.
        dst_px[0] = ((s0 + 512) >> 10) as u16;
        dst_px[1] = ((s1 + 512) >> 10) as u16;
        dst_px[2] = ((s2 + 512) >> 10) as u16;
        dst_px[3] = ((s3 + 512) >> 10) as u16;
    }
}

#[inline]
fn accumulate_vertical_row(v_acc: &mut [[u32; 4]], h_row: &[[u16; 4]], wy: u32) {
    for (acc, px) in v_acc.iter_mut().zip(h_row.iter()) {
        acc[0] += px[0] as u32 * wy;
        acc[1] += px[1] as u32 * wy;
        acc[2] += px[2] as u32 * wy;
        acc[3] += px[3] as u32 * wy;
    }
}

#[inline]
fn finalize_vertical_row(v_acc: &[[u32; 4]], dst_row: &mut [u8]) {
    // 4 fractional bits from horizontal + 14 from vertical = 18 fractional bits.
    const HALF: u32 = 1 << 17;
    for (acc, dst_px) in v_acc.iter().zip(dst_row.as_chunks_mut::<4>().0.iter_mut()) {
        dst_px[0] = ((acc[0] + HALF) >> 18) as u8;
        dst_px[1] = ((acc[1] + HALF) >> 18) as u8;
        dst_px[2] = ((acc[2] + HALF) >> 18) as u8;
        dst_px[3] = ((acc[3] + HALF) >> 18) as u8;
    }
}

#[inline]
fn scale_10_to_8(v: u32) -> u8 {
    ((v * 255 + 511) / 1023) as u8
}

fn unpack_row_to_rgbx(src_row: &[u8], dst_row: &mut [u8], width: usize, format: PixelFormat) {
    match format {
        PixelFormat::Bgr24 => {
            for (s, d) in src_row
                .as_chunks::<3>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                d[0] = s[2];
                d[1] = s[1];
                d[2] = s[0];
                d[3] = 255;
            }
        }
        PixelFormat::Rgb24 => {
            for (s, d) in src_row
                .as_chunks::<3>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                d[0] = s[0];
                d[1] = s[1];
                d[2] = s[2];
                d[3] = 255;
            }
        }
        PixelFormat::Xrgb2101010 => {
            for (s, d) in src_row
                .as_chunks::<4>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                let v = u32::from_le_bytes(*s);
                d[0] = scale_10_to_8((v >> 20) & 0x3ff);
                d[1] = scale_10_to_8((v >> 10) & 0x3ff);
                d[2] = scale_10_to_8(v & 0x3ff);
                d[3] = 255;
            }
        }
        PixelFormat::Xbgr2101010 => {
            for (s, d) in src_row
                .as_chunks::<4>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                let v = u32::from_le_bytes(*s);
                d[0] = scale_10_to_8(v & 0x3ff);
                d[1] = scale_10_to_8((v >> 10) & 0x3ff);
                d[2] = scale_10_to_8((v >> 20) & 0x3ff);
                d[3] = 255;
            }
        }
        PixelFormat::Rgbx1010102 => {
            for (s, d) in src_row
                .as_chunks::<4>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                let v = u32::from_le_bytes(*s);
                d[0] = scale_10_to_8((v >> 22) & 0x3ff);
                d[1] = scale_10_to_8((v >> 12) & 0x3ff);
                d[2] = scale_10_to_8((v >> 2) & 0x3ff);
                d[3] = 255;
            }
        }
        PixelFormat::Bgrx1010102 => {
            for (s, d) in src_row
                .as_chunks::<4>()
                .0
                .iter()
                .take(width)
                .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
            {
                let v = u32::from_le_bytes(*s);
                d[0] = scale_10_to_8((v >> 2) & 0x3ff);
                d[1] = scale_10_to_8((v >> 12) & 0x3ff);
                d[2] = scale_10_to_8((v >> 22) & 0x3ff);
                d[3] = 255;
            }
        }
        PixelFormat::Bgrx | PixelFormat::Rgbx | PixelFormat::Xrgb | PixelFormat::Xbgr => {
            unreachable!("4-byte 8bpc formats use direct path")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jpeg::test_support::decode_jpeg_rgb;

    fn pack_pixel(fmt: PixelFormat, r: u8, g: u8, b: u8) -> Vec<u8> {
        let to10 = |c: u8| -> u32 { ((c as u32) * 1023 + 127) / 255 };
        match fmt {
            PixelFormat::Bgrx => vec![b, g, r, 0xFF],
            PixelFormat::Rgbx => vec![r, g, b, 0xFF],
            PixelFormat::Xrgb => vec![0xFF, r, g, b],
            PixelFormat::Xbgr => vec![0xFF, b, g, r],
            PixelFormat::Bgr24 => vec![b, g, r],
            PixelFormat::Rgb24 => vec![r, g, b],
            PixelFormat::Xrgb2101010 => {
                let v = (3u32 << 30) | (to10(r) << 20) | (to10(g) << 10) | to10(b);
                v.to_le_bytes().to_vec()
            }
            PixelFormat::Xbgr2101010 => {
                let v = (3u32 << 30) | (to10(b) << 20) | (to10(g) << 10) | to10(r);
                v.to_le_bytes().to_vec()
            }
            PixelFormat::Rgbx1010102 => {
                let v = (to10(r) << 22) | (to10(g) << 12) | (to10(b) << 2) | 3;
                v.to_le_bytes().to_vec()
            }
            PixelFormat::Bgrx1010102 => {
                let v = (to10(b) << 22) | (to10(g) << 12) | (to10(r) << 2) | 3;
                v.to_le_bytes().to_vec()
            }
        }
    }

    fn make_solid_frame(
        w: u32,
        h: u32,
        extra_stride: usize,
        fmt: PixelFormat,
        r: u8,
        g: u8,
        b: u8,
    ) -> (Vec<u8>, usize) {
        let px = pack_pixel(fmt, r, g, b);
        let row_bytes = (w as usize) * fmt.bytes_per_pixel();
        let stride = row_bytes + extra_stride;
        let mut buf = vec![0x5Au8; stride * (h as usize)];
        for y in 0..h as usize {
            let row = &mut buf[y * stride..y * stride + row_bytes];
            for chunk in row.chunks_exact_mut(px.len()) {
                chunk.copy_from_slice(&px);
            }
        }
        (buf, stride)
    }

    fn make_top_bottom_frame(
        w: u32,
        h: u32,
        extra_stride: usize,
        fmt: PixelFormat,
        top: (u8, u8, u8),
        bottom: (u8, u8, u8),
    ) -> (Vec<u8>, usize) {
        let top_px = pack_pixel(fmt, top.0, top.1, top.2);
        let bot_px = pack_pixel(fmt, bottom.0, bottom.1, bottom.2);
        let row_bytes = (w as usize) * fmt.bytes_per_pixel();
        let stride = row_bytes + extra_stride;
        let mut buf = vec![0xA5u8; stride * (h as usize)];
        for y in 0..h as usize {
            let px = if y < (h as usize) / 2 {
                &top_px
            } else {
                &bot_px
            };
            let row = &mut buf[y * stride..y * stride + row_bytes];
            for chunk in row.chunks_exact_mut(px.len()) {
                chunk.copy_from_slice(px);
            }
        }
        (buf, stride)
    }

    fn assert_rgb_close(actual: &[u8], expected: (u8, u8, u8), tol: i32) {
        assert!(
            (actual[0] as i32 - expected.0 as i32).abs() <= tol,
            "R mismatch: {actual:?} vs {expected:?}"
        );
        assert!(
            (actual[1] as i32 - expected.1 as i32).abs() <= tol,
            "G mismatch: {actual:?} vs {expected:?}"
        );
        assert!(
            (actual[2] as i32 - expected.2 as i32).abs() <= tol,
            "B mismatch: {actual:?} vs {expected:?}"
        );
    }

    #[test]
    fn target_dimensions_scales_longest_side_without_upscaling() {
        assert_eq!(target_dimensions(2880, 1920), (1440, 960));
        assert_eq!(target_dimensions(2304, 1536), (1440, 960));
        assert_eq!(target_dimensions(2560, 1440), (1440, 810));
        assert_eq!(target_dimensions(1920, 1080), (1440, 810));
        assert_eq!(target_dimensions(3840, 2160), (1440, 810));
        assert_eq!(target_dimensions(3440, 1440), (1440, 603));
        assert_eq!(target_dimensions(1080, 1920), (810, 1440));
        assert_eq!(target_dimensions(1440, 900), (1440, 900));
        assert_eq!(target_dimensions(1280, 720), (1280, 720));
        assert_eq!(target_dimensions(800, 600), (800, 600));
        assert_eq!(target_dimensions(2000, 1), (1440, 1));
    }

    #[test]
    fn filter_plan_weights_sum_exactly_to_scale() {
        for &(src, dst) in &[
            (2560, 1440),
            (2880, 1440),
            (2304, 1440),
            (3440, 1440),
            (3840, 1440),
            (1440, 1440),
            (1920, 1440),
            (2000, 1),
        ] {
            let plan = FilterPlan::new(src, dst);
            assert_eq!(plan.spans.len(), dst as usize);
            for span in &plan.spans {
                assert!(span.start + span.len as u32 <= src);
                let weights = &plan.weights
                    [span.weight_offset as usize..span.weight_offset as usize + span.len as usize];
                let sum: u64 = weights.iter().map(|&w| w as u64).sum();
                assert_eq!(sum, WEIGHT_SUM, "src={src} dst={dst}");
            }
        }
    }

    #[test]
    fn all_pixel_formats_encode_exact_colors_with_libturbojpeg() {
        let formats = [
            PixelFormat::Bgrx,
            PixelFormat::Rgbx,
            PixelFormat::Xrgb,
            PixelFormat::Xbgr,
            PixelFormat::Bgr24,
            PixelFormat::Rgb24,
            PixelFormat::Xrgb2101010,
            PixelFormat::Xbgr2101010,
            PixelFormat::Rgbx1010102,
            PixelFormat::Bgrx1010102,
        ];
        let mut proc = FrameProcessor::new().unwrap();

        for fmt in formats {
            // Distinct asymmetric color so any R/G/B channel swap fails immediately.
            let color = (220, 40, 15);
            let (buf, stride) = make_solid_frame(64, 48, 16, fmt, color.0, color.1, color.2);
            let jpeg = proc
                .process_to_jpeg(&buf, 64, 48, stride, fmt, false)
                .unwrap();
            assert!(jpeg.starts_with(&[0xFF, 0xD8]));
            assert!(jpeg.ends_with(&[0xFF, 0xD9]));
            let (w, h, rgb) = decode_jpeg_rgb(jpeg).unwrap();
            assert_eq!((w, h), (64, 48));
            let center = ((24 * 64 + 32) * 3) as usize;
            assert_rgb_close(&rgb[center..center + 3], color, 8);
        }
    }

    #[test]
    fn downscale_paths_and_y_invert_and_buffer_reuse() {
        let mut proc = FrameProcessor::new().unwrap();
        let top = (220, 30, 20);
        let bot = (20, 40, 220);

        // 1. Exact 2x downscale (2880x1920 -> 1440x960) with y_invert = true and extra stride.
        let (buf_2x, stride_2x) =
            make_top_bottom_frame(2880, 1920, 64, PixelFormat::Bgrx, top, bot);
        let jpeg_2x = proc
            .process_to_jpeg(&buf_2x, 2880, 1920, stride_2x, PixelFormat::Bgrx, true)
            .unwrap();
        let (w, h, rgb) = decode_jpeg_rgb(jpeg_2x).unwrap();
        assert_eq!((w, h), (1440, 960));
        // y_invert swaps top and bottom halves.
        let top_sample = ((120 * 1440 + 720) * 3) as usize;
        let bot_sample = ((840 * 1440 + 720) * 3) as usize;
        assert_rgb_close(&rgb[top_sample..top_sample + 3], bot, 10);
        assert_rgb_close(&rgb[bot_sample..bot_sample + 3], top, 10);

        // 2. General area downscale (2560x1440 -> 1440x810) with y_invert = false.
        let (buf_area, stride_area) =
            make_top_bottom_frame(2560, 1440, 32, PixelFormat::Rgbx, top, bot);
        let jpeg_area = proc
            .process_to_jpeg(&buf_area, 2560, 1440, stride_area, PixelFormat::Rgbx, false)
            .unwrap();
        let (w, h, rgb) = decode_jpeg_rgb(jpeg_area).unwrap();
        assert_eq!((w, h), (1440, 810));
        let top_sample = ((120 * 1440 + 720) * 3) as usize;
        let bot_sample = ((700 * 1440 + 720) * 3) as usize;
        assert_rgb_close(&rgb[top_sample..top_sample + 3], top, 10);
        assert_rgb_close(&rgb[bot_sample..bot_sample + 3], bot, 10);

        // 3. 10-bit format downscale (1920x1080 -> 1440x810) with y_invert = true.
        let (buf_10b, stride_10b) =
            make_top_bottom_frame(1920, 1080, 0, PixelFormat::Xrgb2101010, top, bot);
        let jpeg_10b = proc
            .process_to_jpeg(
                &buf_10b,
                1920,
                1080,
                stride_10b,
                PixelFormat::Xrgb2101010,
                true,
            )
            .unwrap();
        let (w, h, rgb) = decode_jpeg_rgb(jpeg_10b).unwrap();
        assert_eq!((w, h), (1440, 810));
        let top_sample = ((120 * 1440 + 720) * 3) as usize;
        let bot_sample = ((700 * 1440 + 720) * 3) as usize;
        assert_rgb_close(&rgb[top_sample..top_sample + 3], bot, 10);
        assert_rgb_close(&rgb[bot_sample..bot_sample + 3], top, 10);

        // 4. Small frame without upscaling (800x600 -> 800x600) with y_invert = true.
        let (buf_sm, stride_sm) = make_top_bottom_frame(800, 600, 16, PixelFormat::Bgrx, top, bot);
        let jpeg_sm = proc
            .process_to_jpeg(&buf_sm, 800, 600, stride_sm, PixelFormat::Bgrx, true)
            .unwrap();
        let (w, h, rgb) = decode_jpeg_rgb(jpeg_sm).unwrap();
        assert_eq!((w, h), (800, 600));
        let top_sample = ((100 * 800 + 400) * 3) as usize;
        let bot_sample = ((500 * 800 + 400) * 3) as usize;
        assert_rgb_close(&rgb[top_sample..top_sample + 3], bot, 10);
        assert_rgb_close(&rgb[bot_sample..bot_sample + 3], top, 10);
    }
}
