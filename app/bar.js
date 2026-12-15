const $ = (id) => document.getElementById(id);
const input = $("prompt");
let voice = false,
  busy = false,
  stream,
  context,
  recorder,
  display,
  opening,
  meter,
  version = 0;
const video = document.createElement("video");
video.muted = true;
new ResizeObserver(() =>
  sky.send("resize", document.querySelector("main").offsetHeight + 32),
).observe(document.querySelector("main"));
function refresh() {
  const text = !!input.value.trim();
  $("go").classList.toggle("text", text);
  $("go").classList.toggle("voice", voice);
  $("go").title = text ? "Run command" : voice ? "End voice" : "Start voice";
  $("go").setAttribute("aria-label", $("go").title);
  $("stop").hidden = !busy && !voice;
  $("state").textContent = voice
    ? prefs?.liveModels?.[prefs.provider] || prefs?.provider === "minicpm"
      ? "Sharing mic + screen"
      : "Listening"
    : busy
      ? "Working"
      : "";
  $("identity").classList.toggle("listening", voice);
  const sharing = voice && $("state").textContent.includes("screen");
  // Hyprland frames come from the monitor under the pointer, not the primary one.
  $("where").hidden = !(sharing && prefs?.hypr);
  $("where").textContent = "· under pointer";
  $("where").title = "Opensky shares the monitor under your pointer";
  document.querySelector("main").classList.toggle("busy", busy && !voice);
  input.placeholder = voice
    ? "Listening… or type instead"
    : busy
      ? "Working…"
      : "Type a command, or press Enter to talk";
  if (!voice) stopMeter();
}
// Drive the waveform from real microphone levels.
function startMeter(source) {
  stopMeter();
  const analyser = source.context.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.5;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const bars = [...document.querySelectorAll(".waves i")];
  const shape = [0.55, 0.85, 1, 0.8, 0.6];
  let level = 0,
    frame;
  const tick = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += (v - 128) ** 2;
    const rms = Math.sqrt(sum / data.length) / 128;
    level = Math.max(Math.min(1, rms * 5), level * 0.82);
    const t = performance.now() / 140;
    bars.forEach((bar, i) => {
      const wobble = 0.75 + 0.25 * Math.sin(t + i * 1.7);
      bar.style.transform = `scaleY(${Math.max(0.18, level * shape[i] * wobble).toFixed(3)})`;
    });
    frame = requestAnimationFrame(tick);
  };
  document.querySelector(".waves").classList.add("live");
  tick();
  meter = () => {
    cancelAnimationFrame(frame);
    analyser.disconnect();
  };
}
function stopMeter() {
  if (!meter) return;
  meter();
  meter = null;
  document.querySelector(".waves").classList.remove("live");
  document
    .querySelectorAll(".waves i")
    .forEach((i) => (i.style.transform = ""));
}
let dismissTimer;
function status(text, tone = "") {
  clearTimeout(dismissTimer);
  // The pill already shows the listening state.
  if (!text || text === "Listening…") text = "";
  $("response").hidden = !text;
  $("response").className =
    tone || (/^(Done|Screenshot copied|Copied|Saved)\b/.test(text) ? "ok" : "");
  $("answer").textContent = text;
  $("answer").scrollTop = $("answer").scrollHeight;
  if (text === "Done" || text.startsWith("Screenshot copied"))
    dismissTimer = setTimeout(() => status(""), 2600);
}
function fail(e) {
  status(message(e), "error");
}
input.oninput = () => {
  refresh();
  if (input.value.length === 1 && $("settings").hidden) {
    if (!busy) status("");
    sky.send("warm");
  }
};
$("dismiss").onclick = () => status("");
function release() {
  version++;
  if (recorder?.state === "recording") recorder.stop();
  display?.getTracks().forEach((t) => t.stop());
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  opening = null;
}
function reset() {
  release();
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = busy = false;
  refresh();
}
async function startVoice() {
  const v = version;
  const session = await sky.invoke("voice");
  if (v !== version || !session) return;
  voice = true;
  refresh();
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  stream.getAudioTracks()[0].onended = () => {
    if (stream === mic) sky.send("stop");
  };
  context = new AudioContext({ sampleRate: session.rate || 24000 });
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = (e) => {
    if (voice) sky.send("audio", e.data);
  };
  const source = context.createMediaStreamSource(stream);
  source.connect(processor).connect(context.destination);
  await context.resume();
  if (v === version && voice) startMeter(source);
  if (v === version && session.capture) await capture();
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (!$("settings").hidden) return;
  if (input.value.trim()) {
    sky.send("command", input.value);
    input.value = "";
    refresh();
  } else if (voice) sky.send("stop");
  else await beginVoice();
};
async function beginVoice() {
  try {
    if (!prefs?.onboarded) {
      await openSettings();
      return;
    }
    await startVoice();
  } catch (e) {
    sky.send("stop");
    setTimeout(() => fail(e), 60);
  }
}
$("stop").onclick = () => sky.send("stop");
document.onkeydown = (e) => {
  if (e.key === "," && (e.ctrlKey || e.metaKey) && $("settings").hidden) {
    e.preventDefault();
    $("gear").click();
  } else if (e.key === "Escape") {
    if (!$("settings").hidden) $("back").click();
    else sky.send("hide");
  }
};
function capture() {
  if (opening) return opening;
  const v = version;
  opening = (async () => {
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 24 },
      audio: false,
    });
    if (v !== version) {
      s.getTracks().forEach((t) => t.stop());
      throw Error("Cancelled");
    }
    display = s;
    s.getVideoTracks()[0].onended = () => sky.send("stop");
    video.srcObject = s;
    await video.play();
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
// The Wayland portal can offer the entire desktop. Record only frames
// from the output chosen by the main process when this command began.
async function recordOutput(seconds, id) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  const parts = [];
  const v = version;
  let current, source, done;
  try {
    let end;
    do {
      const started = performance.now();
      const bytes = await sky.invoke("recordFrame", id);
      const image = await createImageBitmap(
        new Blob([bytes], { type: "image/jpeg" }),
      );
      try {
        if (v !== version) throw Error("Cancelled");
        if (!current) {
          canvas.width = image.width;
          canvas.height = image.height;
          source = canvas.captureStream(12);
          current = recorder = new MediaRecorder(source, {
            mimeType: "video/webm",
          });
          current.ondataavailable = (e) => parts.push(e.data);
          done = new Promise((resolve) => {
            current.onstop = resolve;
          });
          current.start();
          end = performance.now() + seconds * 1000;
        }
        ctx.drawImage(image, 0, 0);
      } finally {
        image.close();
      }
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.max(0, 1000 / 12 - (performance.now() - started)),
        ),
      );
    } while (performance.now() < end && current.state === "recording");
    if (current.state !== "recording") throw Error("Recording interrupted.");
    current.stop();
    await done;
    const video = new Blob(parts);
    if (!video.size) throw Error("Recording failed.");
    return video.arrayBuffer();
  } finally {
    if (current?.state === "recording") current.stop();
    source?.getTracks().forEach((track) => track.stop());
    if (recorder === current) recorder = null;
  }
}
async function media(kind, arg, id) {
  if (kind === "record" && prefs?.hypr) return recordOutput(arg, id);
  await capture();
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  const { videoWidth: w, videoHeight: h } = video;
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, 1440 / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  return kind === "crop" ? c.toDataURL() : c.toDataURL("image/jpeg", 0.78);
}
sky.on("ui", async (name, data) => {
  switch (name) {
    case "talk":
      if (voice || busy) sky.send("stop");
      else if ($("settings").hidden) beginVoice();
      break;
    case "setup":
      input.value = data;
      refresh();
      if ($("settings").hidden) $("gear").click();
      break;
    case "reconnect":
      if ($("settings").hidden) openSettings(null, true);
      break;
    case "model":
      displayModel(prefs.provider, data);
      break;
    case "focus":
      input.focus();
      break;
    case "status":
      status(data);
      break;
    case "busy":
      busy = data;
      refresh();
      break;
    case "reset":
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      if (recorder?.state === "recording") recorder.stop();
      break;
    case "media":
      try {
        sky.send("result", data.id, await media(data.kind, data.arg, data.id));
      } catch (e) {
        sky.send("result", data.id, null, message(e));
      }
  }
});
input.focus();
