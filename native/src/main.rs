mod image;
mod jpeg;
mod protocol;
mod shm;
mod wayland;

use std::io::{self, BufReader, BufWriter};
use std::process::ExitCode;

use crate::image::FrameProcessor;
use crate::protocol::{RequestRead, read_request, write_failure_response, write_jpeg_response};
use crate::wayland::{CaptureError, WaylandCapturer};

fn run() -> Result<(), ()> {
    let mut capturer = WaylandCapturer::connect().map_err(|_| ())?;
    let mut processor = FrameProcessor::new().map_err(|_| ())?;

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());
    let mut line_buf = Vec::with_capacity(128);

    loop {
        let req = match read_request(&mut reader, &mut line_buf) {
            Ok(RequestRead::Eof) => return Ok(()),
            Ok(RequestRead::Invalid) => {
                if write_failure_response(&mut writer).is_err() {
                    return Ok(());
                }
                continue;
            }
            Ok(RequestRead::Valid(req)) => req,
            Err(_) => return Err(()),
        };

        match capturer.capture_jpeg(&req, &mut processor) {
            Ok(jpeg) => {
                if write_jpeg_response(&mut writer, jpeg).is_err() {
                    return Ok(());
                }
            }
            Err(CaptureError::Rejected) => {
                if write_failure_response(&mut writer).is_err() {
                    return Ok(());
                }
            }
            Err(CaptureError::Disconnected) => {
                let _ = write_failure_response(&mut writer);
                return Err(());
            }
        }
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(()) => ExitCode::FAILURE,
    }
}
