// Opt-in, billable Responses API probe. No desktop, audio, files or app settings.
const { Resvg } = require("@resvg/resvg-js");
const video = {
  duration_seconds: 2,
  width: 320,
  height: 180,
  source_fps: 4,
  has_audio: false,
};

function read(call) {
  const reply = {
    type: call.type + "_output",
    execution: "client",
    call_id: call.call_id,
  };
  if (call.type === "video_metadata_call") return { ...reply, output: video };
  const { start_seconds: start, end_seconds: end, frames } = call;
  const { width, height } = frames?.size ?? video;
  if (
    !Number.isFinite(start) ||
    start < 0 ||
    start >= video.duration_seconds ||
    !Number.isFinite(end) ||
    end <= start ||
    !Number.isFinite(frames?.fps) ||
    frames.fps <= 0 ||
    frames.fps > 8 ||
    frames.crop ||
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 512)
  )
    throw Error("Read exceeds the synthetic video test limits.");
  const result = [];
  for (let i = 0; i < 16; i++) {
    const t = start + i / frames.fps;
    if (t >= Math.min(end, video.duration_seconds)) break;
    const x = 260 - 32 * Math.floor(t * video.source_fps);
    const png = new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 320 180" preserveAspectRatio="none"><rect width="320" height="180" fill="white"/><rect x="${x}" y="70" width="40" height="40" fill="blue"/></svg>`,
      { font: { loadSystemFonts: false } },
    )
      .render()
      .asPng();
    result.push({
      timestamp_seconds: t,
      image_url: "data:image/png;base64," + png.toString("base64"),
    });
  }
  return { ...reply, status: "completed", output: { frames: result } };
}

async function check(key, request = fetch) {
  if (!key) throw Error("Missing OPENAI_API_KEY.");
  const input = [
    {
      role: "user",
      content: [
        {
          type: "input_video_reference",
          execution: "client",
          video_id: "sample",
        },
        {
          type: "input_text",
          text: "Read the entire two-second silent clip at 2 fps, original 320x180 size, no crop. Which way does the blue square move? Respond with LEFT or RIGHT only.",
        },
      ],
    },
  ];
  let count = 0;
  for (let round = 0; round < 4; round++) {
    const response = await request("https://api.openai.com/v1/responses", {
      method: "POST",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-6.3-astra",
        store: false,
        include: ["reasoning.encrypted_content"],
        tools: [{ type: "video_read", execution: "client" }],
        tool_choice: count < 2 ? "required" : "auto",
        reasoning: { effort: "low" },
        max_output_tokens: 512,
        input,
      }),
    });
    if (!response.ok)
      throw Error("OpenAI API returned HTTP " + response.status);
    const { output } = await response.json();
    const calls = output.filter((i) =>
      ["video_metadata_call", "video_read_call"].includes(i.type),
    );
    if (!calls.length) {
      const text = output
        .filter((i) => i.type === "message")
        .flatMap((i) => i.content)
        .map((i) => i.text)
        .join("")
        .trim();
      if (count < 2 || !/^left\.?$/i.test(text))
        throw Error("Motion could not be verified.");
      return count;
    }
    input.push(...output);
    for (const call of calls) {
      const result = read(call);
      count += result.output.frames?.length || 0;
      if (count > 16) throw Error("Frame budget reached.");
      input.push(result);
    }
  }
  throw Error("Request budget reached.");
}

if (require.main === module) {
  const start = performance.now();
  check(process.env.OPENAI_API_KEY)
    .then((n) =>
      console.log(
        "Astra confirmed leftward motion from",
        n,
        "frames in",
        Math.round(performance.now() - start),
        "ms",
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
module.exports = { check };
