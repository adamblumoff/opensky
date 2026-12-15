use std::io::{self, BufRead, Write};

pub const MAX_CAPTURE_DIM: u32 = 16_384;
const MAX_LINE_BYTES: usize = 4096;
const MAX_NAME_BYTES: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureRequest {
    pub name: String,
    pub physical_width: u32,
    pub physical_height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestRead {
    Eof,
    Invalid,
    Valid(CaptureRequest),
}

pub fn parse_request_line(raw: &[u8]) -> Option<CaptureRequest> {
    let line = raw
        .strip_suffix(b"\n")
        .unwrap_or(raw)
        .strip_suffix(b"\r")
        .unwrap_or_else(|| raw.strip_suffix(b"\n").unwrap_or(raw));

    let text = std::str::from_utf8(line).ok()?;
    let mut parts = text.split('\t');
    let name = parts.next()?;
    let width_str = parts.next()?;
    let height_str = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    if name.is_empty() || name.len() > MAX_NAME_BYTES || name.bytes().any(|b| b.is_ascii_control())
    {
        return None;
    }

    let physical_width = parse_dim(width_str)?;
    let physical_height = parse_dim(height_str)?;

    Some(CaptureRequest {
        name: name.to_owned(),
        physical_width,
        physical_height,
    })
}

fn parse_dim(s: &str) -> Option<u32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let val: u32 = s.parse().ok()?;
    if val == 0 || val > MAX_CAPTURE_DIM {
        return None;
    }
    Some(val)
}

/// Reads a single newline-delimited request line with a bounded buffer so
/// malformed unbounded input cannot exhaust memory or desync subsequent lines.
pub fn read_request<R: BufRead>(reader: &mut R, scratch: &mut Vec<u8>) -> io::Result<RequestRead> {
    scratch.clear();
    let mut overflowed = false;
    let mut saw_any = false;

    loop {
        let available = match reader.fill_buf() {
            Ok(buf) => buf,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if available.is_empty() {
            break;
        }
        saw_any = true;

        let (take, found_nl) = match available.iter().position(|&b| b == b'\n') {
            Some(pos) => (pos + 1, true),
            None => (available.len(), false),
        };

        if !overflowed {
            if scratch.len() + take <= MAX_LINE_BYTES {
                scratch.extend_from_slice(&available[..take]);
            } else {
                overflowed = true;
                scratch.clear();
            }
        }
        reader.consume(take);

        if found_nl {
            break;
        }
    }

    if !saw_any {
        return Ok(RequestRead::Eof);
    }
    if overflowed {
        return Ok(RequestRead::Invalid);
    }
    match parse_request_line(scratch) {
        Some(req) => Ok(RequestRead::Valid(req)),
        None => Ok(RequestRead::Invalid),
    }
}

/// Writes one binary u32 little-endian payload length followed by JPEG bytes and flushes.
pub fn write_jpeg_response<W: Write>(writer: &mut W, jpeg: &[u8]) -> io::Result<()> {
    let len = u32::try_from(jpeg.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "jpeg payload exceeds u32"))?;
    if len == 0 {
        return write_failure_response(writer);
    }
    writer.write_all(&len.to_le_bytes())?;
    writer.write_all(jpeg)?;
    writer.flush()
}

/// Writes a zero-length binary u32 little-endian failure marker and flushes.
pub fn write_failure_response<W: Write>(writer: &mut W) -> io::Result<()> {
    writer.write_all(&0u32.to_le_bytes())?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    #[test]
    fn parse_valid_and_invalid_request_lines() {
        assert_eq!(
            parse_request_line(b"DP-1\t2560\t1440\n"),
            Some(CaptureRequest {
                name: "DP-1".into(),
                physical_width: 2560,
                physical_height: 1440,
            })
        );
        assert_eq!(
            parse_request_line(b"eDP-1\t2880\t1920\r\n"),
            Some(CaptureRequest {
                name: "eDP-1".into(),
                physical_width: 2880,
                physical_height: 1920,
            })
        );

        // Invalid cases
        assert_eq!(parse_request_line(b"\t2560\t1440\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t0\t1440\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t2560\t0\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t-1\t1440\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t99999\t1440\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t2560\n"), None);
        assert_eq!(parse_request_line(b"DP-1\t2560\t1440\textra\n"), None);
        assert_eq!(parse_request_line(b"DP-1 2560 1440\n"), None);
        assert_eq!(parse_request_line(b"DP\x001\t2560\t1440\n"), None);
    }

    #[test]
    fn read_request_handles_oversized_line_and_resyncs() {
        let mut input = vec![b'A'; MAX_LINE_BYTES + 128];
        input.push(b'\n');
        input.extend_from_slice(b"DP-1\t2560\t1440\n");

        let mut reader = Cursor::new(input);
        let mut scratch = Vec::new();

        assert_eq!(
            read_request(&mut reader, &mut scratch).unwrap(),
            RequestRead::Invalid
        );
        assert_eq!(
            read_request(&mut reader, &mut scratch).unwrap(),
            RequestRead::Valid(CaptureRequest {
                name: "DP-1".into(),
                physical_width: 2560,
                physical_height: 1440,
            })
        );
        assert_eq!(
            read_request(&mut reader, &mut scratch).unwrap(),
            RequestRead::Eof
        );
    }

    #[test]
    fn binary_stdout_framing_is_u32_le_plus_payload() {
        let mut out = Vec::new();
        let payload = [0xFF, 0xD8, 0xAA, 0xBB, 0xFF, 0xD9];
        write_jpeg_response(&mut out, &payload).unwrap();
        assert_eq!(&out[..4], &(payload.len() as u32).to_le_bytes());
        assert_eq!(&out[4..], &payload);

        out.clear();
        write_failure_response(&mut out).unwrap();
        assert_eq!(out, [0, 0, 0, 0]);

        out.clear();
        write_jpeg_response(&mut out, &[]).unwrap();
        assert_eq!(out, [0, 0, 0, 0]);
    }
}
