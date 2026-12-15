const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.google.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome", "chrome.exe"],
  slack: ["Slack", "slack:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
};
function local(input) {
  const text = input.trim();
  let match = /^open (?:my )?([a-z]+)$/i.exec(text);
  if (match && Object.hasOwn(programs, match[1].toLowerCase()))
    return { action: "open", text: match[1].toLowerCase() };
  if ((match = /^scroll (up|down)(?: (\d+))?$/i.exec(text)))
    return {
      action: "scroll",
      dy: (match[1].toLowerCase() === "up" ? -1 : 1) * Number(match[2] || 600),
    };
  if ((match = /^(type|press|label) ([\s\S]+)$/i.exec(text)))
    return {
      action: match[1].toLowerCase(),
      text: match[2],
      ...(/^label /i.test(text) ? { x: 500, y: 400 } : {}),
    };
  if (/^click$/i.test(text)) return { action: "click" };
  if (/^screenshot$/i.test(text))
    return { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 };
  if ((match = /^record (\d+)(?: seconds?)?$/i.exec(text)))
    return { action: "record", seconds: +match[1] };
}
const actions = [
  "open",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
];
const number = { type: "number", minimum: 0, maximum: 1000 };
const tool = {
  type: "function",
  name: "desktop",
  description:
    "Perform ordered actions on the screen in the latest image. All positions and dimensions use 0 to 1000 on each axis. Return to inspect the new screen after a change.",
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "Literal typing, label, shortcut or app name: " +
                Object.keys(programs).join(", "),
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
          },
        },
      },
    },
  },
};
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 8)
    throw Error("Expected 1–8 actions");
  for (const s of steps) {
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      ["open", "type", "press", "label"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (a === "open" && !Object.hasOwn(programs, s.text))
      throw Error("Unsupported app");
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    )
      throw Error("Invalid region");
  }
  return steps;
}
module.exports = { local, programs, validate, tool };
