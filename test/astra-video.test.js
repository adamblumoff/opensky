const { test } = require("node:test");
const assert = require("node:assert/strict");
const { check } = require("../scripts/check-astra-video");
test("stateless video probe responds with synthetic frames, including the prior call in history", async () => {
  const metadata = { type: "video_metadata_call", call_id: "meta" };
  const clip = {
    type: "video_read_call",
    call_id: "clip",
    start_seconds: 0,
    end_seconds: 2,
    frames: { fps: 2, size: { width: 320, height: 180 } },
  };
  const message = {
    type: "message",
    content: [{ type: "output_text", text: "LEFT" }],
  };
  const requests = [];
  const replies = [[metadata], [clip], [message]];
  const count = await check("fake", async (_, opts) => {
    requests.push(JSON.parse(opts.body));
    return Response.json({ output: replies.shift() });
  });
  assert.equal(count, 4);
  assert.equal(requests[0].store, false);
  assert.deepEqual(
    requests.map((r) => r.tool_choice),
    ["required", "required", "auto"],
  );
  assert.equal(requests[1].input.at(-1).output.has_audio, false);
  const history = requests[2].input;
  assert.deepEqual(history.at(-2), clip);
  assert.equal(history.at(-1).call_id, "clip");
  const frames = history.at(-1).output.frames;
  assert.deepEqual(
    frames.map((f) => f.timestamp_seconds),
    [0, 0.5, 1, 1.5],
  );
  assert.equal(new Set(frames.map((f) => f.image_url)).size, 4);
});
test("a guess without frames and an authentication failure both fail the video check", async () => {
  await assert.rejects(
    check("fake", async () =>
      Response.json({
        output: [{ type: "message", content: [{ text: "LEFT" }] }],
      }),
    ),
    /verified/,
  );
  await assert.rejects(
    check("fake", async () => new Response("private", { status: 401 })),
    { message: "OpenAI API returned HTTP 401" },
  );
});
