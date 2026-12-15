const SVG_NS = "http://www.w3.org/2000/svg";
const MARGIN = 8;
const LABEL_OFFSET = 32;
const CAPTION_GAP = 8;
const LINE_GAP = 10;

const layer = document.getElementById("layer") || document.body;
const placedRects = [];

function makeSvgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

// Pre-build the dual-stroke connector SVG once and clone per line mark (no innerHTML).
const lineTemplate = (() => {
  const svg = makeSvgEl("svg", { "aria-hidden": "true" });
  svg.append(
    makeSvgEl("line", {
      "data-role": "casing",
      x1: 0,
      y1: 0,
      stroke: "rgba(10, 18, 36, 0.58)",
      "stroke-width": 5.5,
      "stroke-linecap": "round",
    }),
    makeSvgEl("line", {
      "data-role": "stroke",
      x1: 0,
      y1: 0,
      stroke: "#267bff",
      "stroke-width": 3,
      "stroke-linecap": "round",
    }),
    makeSvgEl("circle", {
      "data-role": "start-casing",
      cx: 0,
      cy: 0,
      r: 4.5,
      fill: "rgba(10, 18, 36, 0.58)",
    }),
    makeSvgEl("circle", {
      "data-role": "start-dot",
      cx: 0,
      cy: 0,
      r: 2.8,
      fill: "#ffffff",
      stroke: "#1d68f2",
      "stroke-width": 1.5,
    }),
    makeSvgEl("circle", {
      "data-role": "end-casing",
      r: 4.5,
      fill: "rgba(10, 18, 36, 0.58)",
    }),
    makeSvgEl("circle", {
      "data-role": "end-dot",
      r: 2.8,
      fill: "#ffffff",
      stroke: "#1d68f2",
      "stroke-width": 1.5,
    }),
  );
  return svg;
})();

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(value, max));
}

function overlapsPlaced(left, top, w, h) {
  const pad = 4;
  for (const r of placedRects) {
    if (
      left < r.right + pad &&
      left + w > r.left - pad &&
      top < r.bottom + pad &&
      top + h > r.top - pad
    )
      return true;
  }
  return false;
}

function recordRect(left, top, w, h) {
  placedRects.push({ left, top, right: left + w, bottom: top + h });
}

function createCaption(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}

function buildLineSvg(pw, ph) {
  const svg = lineTemplate.cloneNode(true);
  svg.setAttribute("width", String(Math.max(1, pw)));
  svg.setAttribute("height", String(Math.max(1, ph)));
  const [casing, stroke, , , endCasing, endDot] = svg.children;
  casing.setAttribute("x2", String(pw));
  casing.setAttribute("y2", String(ph));
  stroke.setAttribute("x2", String(pw));
  stroke.setAttribute("y2", String(ph));
  endCasing.setAttribute("cx", String(pw));
  endCasing.setAttribute("cy", String(ph));
  endDot.setAttribute("cx", String(pw));
  endDot.setAttribute("cy", String(ph));
  return svg;
}

function placeLabelOverlay(el, text, x, y, vw, vh) {
  const span = createCaption(text);
  el.append(span);
  const w = span.offsetWidth;
  const h = span.offsetHeight;
  const below = y < h + LABEL_OFFSET + MARGIN && y < vh / 2;
  el.classList.toggle("below", below);
  const absX = clamp(Math.round(x - w / 2), MARGIN, vw - w - MARGIN);
  const rawY = below ? y + LABEL_OFFSET : y - LABEL_OFFSET - h;
  const absY = clamp(Math.round(rawY), MARGIN, vh - h - MARGIN);
  span.style.left = absX - x + "px";
  span.style.top = absY - y + "px";
  recordRect(absX, absY, w, h);
}

function placeBoxCaption(el, text, x, y, pw, ph, vw, vh) {
  const span = createCaption(text);
  el.append(span);
  const w = span.offsetWidth;
  const h = span.offsetHeight;
  const absX = clamp(x, MARGIN, vw - w - MARGIN);
  const candidates = [];
  if (y - h - CAPTION_GAP >= MARGIN) candidates.push(y - h - CAPTION_GAP);
  if (y + ph + CAPTION_GAP + h <= vh - MARGIN)
    candidates.push(y + ph + CAPTION_GAP);
  if (!candidates.length)
    candidates.push(clamp(y + CAPTION_GAP, MARGIN, vh - h - MARGIN));
  const absY =
    candidates.find((top) => !overlapsPlaced(absX, top, w, h)) ?? candidates[0];
  span.style.left = Math.round(absX - x - el.clientLeft) + "px";
  span.style.top = Math.round(absY - y - el.clientTop) + "px";
  recordRect(absX, absY, w, h);
}

function placeLineCaption(el, text, x, y, pw, ph, vw, vh) {
  const span = createCaption(text);
  el.append(span);
  const w = span.offsetWidth;
  const h = span.offsetHeight;
  const midX = x + pw / 2;
  const midY = y + ph / 2;
  // Line always slopes from top-left to bottom-right: above-right and below-left stay off the stroke.
  const candidates = [
    [
      clamp(Math.round(midX + LINE_GAP), MARGIN, vw - w - MARGIN),
      clamp(Math.round(midY - h - LINE_GAP), MARGIN, vh - h - MARGIN),
    ],
    [
      clamp(Math.round(midX - w - LINE_GAP), MARGIN, vw - w - MARGIN),
      clamp(Math.round(midY + LINE_GAP), MARGIN, vh - h - MARGIN),
    ],
  ];
  const [absX, absY] =
    candidates.find(([cx, cy]) => !overlapsPlaced(cx, cy, w, h)) ??
    candidates[0];
  span.style.left = absX - x + "px";
  span.style.top = absY - y + "px";
  recordRect(absX, absY, w, h);
}

function renderMark(s) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = Math.round((s.x * vw) / 1000);
  const y = Math.round((s.y * vh) / 1000);

  const el = document.createElement("div");
  el.className = "mark " + s.action;
  el.style.left = x + "px";
  el.style.top = y + "px";

  if (s.action === "label") {
    layer.append(el);
    placeLabelOverlay(el, s.text, x, y, vw, vh);
    return;
  }

  const pw = Math.max(1, Math.round(((s.w || 0) * vw) / 1000));
  const ph = Math.max(1, Math.round(((s.h || 0) * vh) / 1000));
  el.style.width = pw + "px";
  el.style.height = ph + "px";

  if (s.action === "box") {
    const radius = Math.min(10, Math.max(4, Math.floor(Math.min(pw, ph) / 4)));
    el.style.borderRadius = radius + "px";
    layer.append(el);
    if (s.text) placeBoxCaption(el, s.text, x, y, pw, ph, vw, vh);
    return;
  }

  if (s.action === "line") {
    el.append(buildLineSvg(pw, ph));
    layer.append(el);
    if (s.text) placeLineCaption(el, s.text, x, y, pw, ph, vw, vh);
  }
}

sky.on("clear", () => {
  placedRects.length = 0;
  layer.replaceChildren();
});
sky.on("mark", renderMark);
