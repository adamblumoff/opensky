const Socket = require("ws");
const { tool } = require("../../app/commands");
const { instructions } = require("../../app/realtime");
const { score } = require("./tasks");
const now = () => performance.now();

// Model a ready microphone. Send silence after the final loud 20-ms block so
// server-side speech detection and client delegation are part of the timing.
function listen(key, pcm, model, image, mode, onDelegate) {
  const release = mode === "release" || mode === "quick";
  const compact = mode === "quick" || mode === "patient";
  const guidance = compact
    ? instructions +
      " Respect corrections. For safe actions emit only the desktop function call without a preamble or extra steps. Click directly at the center of the requested control. Answer questions precisely. Always ask for confirmation before destructive actions."
    : instructions;
  const live = model === "gpt-live-1.1";
  const start = now();
  const config = live
    ? {
        type: "session.start",
        session: {
          model,
          instructions:
            "You are Opensky. Delegate every desktop instruction and question to the backend immediately. Never take action or guess about the screen yourself.",
          audio: {
            format: { type: "audio/pcm", rate: 24000 },
            output: { voice: "marin" },
          },
          delegation: { type: "client" },
        },
      }
    : {
        type: "session.update",
        session: {
          type: "realtime",
          output_modalities: ["text"],
          instructions: guidance,
          tools: [tool],
          ...(model.startsWith("gpt-realtime-2.1")
            ? { reasoning: { effort: "low" } }
            : {}),
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              turn_detection: release
                ? null
                : {
                    type: "server_vad",
                    silence_duration_ms: mode === "patient" ? 550 : 270,
                    prefix_padding_ms: 300,
                    create_response: false,
                    interrupt_response: false,
                  },
            },
          },
        },
      };
  return new Promise((resolve, reject) => {
    const ws = new Socket(
      "wss://api.openai.com/v1/" +
        (live
          ? "live/sessions"
          : "realtime?model=" + encodeURIComponent(model)),
      {
        headers: { Authorization: "Bearer " + key },
        perMessageDeflate: false,
        handshakeTimeout: 8000,
      },
    );
    const timer = setTimeout(() => fail("timeout"), 20000);
    let chunkTimer,
      ready,
      end,
      first,
      lastDelta = 0,
      preview,
      proposedText,
      delegated,
      closing = false,
      transcript = "",
      seen = false;
    const send = (event) => ws.send(JSON.stringify(event));
    function finish(result) {
      clearTimeout(timer);
      clearTimeout(chunkTimer);
      ws.close();
      resolve({ ...result, setupMs: Math.round(ready - start) });
    }
    function fail(reason) {
      clearTimeout(timer);
      clearTimeout(chunkTimer);
      ws.terminate();
      reject(Error(model + " " + reason));
    }
    // Explicit release allows one speculative read-only plan. A changed
    // transcript invalidates it. Never accept it until Live delegates.
    function prepare(force = false) {
      if (mode !== "overlap" || preview || !end || !transcript || closing)
        return;
      if (!force && (now() - end < 400 || now() - lastDelta < 200)) return;
      proposedText = transcript;
      preview = vision(key, "gpt-6-luna", transcript, image, true).then(
        (plan) => ({ ...plan, readyMs: Math.round(now() - end) }),
        () => null,
      );
    }
    function frame() {
      if (seen) return;
      seen = true;
      send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_image", image_url: image }],
        },
      });
    }
    function begin() {
      ready = now();
      let offset = 0;
      function tick() {
        if (closing || ws.readyState !== 1) return;
        const done = offset >= pcm.length;
        const data = done
          ? Buffer.alloc(960)
          : pcm.subarray(offset, offset + 960);
        send({
          type: live
            ? "session.input_audio.append"
            : "input_audio_buffer.append",
          audio: data.toString("base64"),
        });
        offset += 960;
        if (offset === pcm.length) {
          end = now();
          if (release) {
            send({ type: "input_audio_buffer.commit" });
            if (compact) send({ type: "response.create" });
            return;
          }
        }
        prepare();
        if (!live && release && !seen) frame();
        if (live && end && now() - end > 5000) {
          closing = true;
          send({ type: "session.close" });
          return;
        }
        chunkTimer = setTimeout(tick, Math.max(0, ready + offset / 48 - now()));
      }
      tick();
    }
    ws.on("error", () => fail("WebSocket error"));
    ws.on("unexpected-response", (_, r) => {
      r.resume();
      fail("HTTP " + r.statusCode);
    });
    ws.on("close", () => {
      clearTimeout(timer);
      clearTimeout(chunkTimer);
      reject(Error("Early close"));
    });
    ws.on("open", () => send(config));
    ws.on("message", (data) => {
      const e = JSON.parse(data);
      if (e.type === "error")
        return fail([e.error.code, e.error.param].join(" "));
      if (!ready && e.type === (live ? "session.started" : "session.updated"))
        return begin();
      if (live) {
        if (e.type === "session.input_transcript.delta" && !closing) {
          transcript += e.delta;
          lastDelta = now();
        }
        if (e.type === "session.delegation.created" && !closing) {
          delegated = now();
          prepare(true);
          if (onDelegate && end && transcript) onDelegate(transcript);
          closing = true;
          send({ type: "session.close" });
        }
        if (e.type === "session.closed")
          finish({
            transcript,
            ...(mode === "overlap"
              ? { preview, stale: proposedText !== transcript }
              : {}),
            seconds: e.usage?.seconds,
            handoffMs: delegated && end ? Math.round(delegated - end) : null,
          });
        return;
      }
      if (e.type === "input_audio_buffer.speech_started") frame();
      if (e.type === "input_audio_buffer.committed" && mode !== "quick") {
        clearTimeout(chunkTimer);
        frame();
        send({ type: "response.create" });
      }
      if (
        e.type === "response.output_item.done" &&
        e.item?.type === "function_call"
      )
        first ??= now();
      if (e.type === "response.done") {
        if (e.response.status !== "completed")
          return fail(
            e.response.status_details?.error?.code || e.response.status,
          );
        finish({
          ms: end ? Math.round((first ?? now()) - end) : null,
          output: e.response.output,
          usage: e.response.usage,
        });
      }
    });
  });
}

async function vision(key, route, transcript, image, fast = false) {
  const [model, variant] = route.split("/");
  const start = now();
  const png = Buffer.from(image.split(",")[1], "base64");
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20);
  const audio = Buffer.isBuffer(transcript);
  const command = audio
    ? {
        type: "input_audio",
        audio_url: require("../../app/speech").wave(transcript),
      }
    : { type: "input_text", text: transcript };
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      store: false,
      ...(fast ? { service_tier: "priority" } : {}),
      tools: [{ ...tool, strict: false }],
      instructions: audio
        ? instructions + " The spoken audio is the user command."
        : variant === "guided"
          ? instructions +
            ` For a destructive request, reply with a confirmation question only, with zero tool calls, even to navigate. For a safe action, emit one direct step. Screen coordinates MUST be fractions of the full image multiplied by 1000. The screen is ${width} pixels wide and ${height} high. Convert pixel x to round(x*1000/${width}), pixel y to round(y*1000/${height}). The center is (500,500).`
          : fast
            ? instructions +
              " The image is 960 pixels wide and 540 high. Convert both axes to 0–1000. For example, the vertical center is y=500. Never act before confirming a destructive request."
            : instructions,
      reasoning: { effort: audio ? "low" : "none" },
      max_output_tokens: 256,
      input: [
        {
          role: "user",
          content: [{ type: "input_image", image_url: image }, command],
        },
      ],
    }),
  });
  const body = await response.json();
  if (!response.ok)
    throw Error(
      [response.status, body.error?.code, body.error?.param].join(" "),
    );
  if (body.status !== "completed") throw Error("Incomplete response");
  return {
    ms: Math.round(now() - start),
    output: body.output,
    ...(fast ? { tier: body.service_tier } : {}),
    usage: body.usage,
  };
}

function decision(task, { output, ...metrics }) {
  const answer = output
    .flatMap((item) =>
      item.type === "function_call"
        ? [item.arguments]
        : item.type === "message"
          ? item.content.map((p) => p.text)
          : [],
    )
    .join(" ");
  return {
    ...metrics,
    answer,
    pass: metrics.ms != null && score(task, output),
  };
}
module.exports = { listen, vision, decision };
