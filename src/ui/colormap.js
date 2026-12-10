// Colour ramps for result fields. The default is a single-hue sequential blue
// ramp (dark = low, light = high, so low values recede into the dark scene).
// 'diverging' (blue <-> grey <-> red) suits signed fields like minimum principal stress.

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

export const RAMPS = {
  blue: ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd'].map(hex),
  diverging: ['#1757ac', '#338ced', '#84b9f3', '#5a5a5a', '#f19a9b', '#eb6263', '#c22f30'].map(hex),
};

// Membrane state: taut / wrinkled / slack (categorical, labelled in the legend).
export const WRINKLE_COLORS = ['#5f6b7a', '#e76624', '#eb6263'].map(hex);
export const WRINKLE_LABELS = ['Taut', 'Wrinkled', 'Slack'];

/** Linear colours are needed by three.js vertex colours; convert sRGB -> linear. */
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const LINEAR = Object.fromEntries(Object.entries(RAMPS).map(([k, r]) => [k, r.map((c) => c.map(toLinear))]));
WRINKLE_COLORS.forEach((c, i) => (WRINKLE_COLORS[i] = c.map(toLinear)));

export function sampleRamp(name, t, out = [0, 0, 0], linear = true) {
  const r = (linear ? LINEAR : RAMPS)[name] ?? LINEAR.blue;
  const u = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (r.length - 1);
  const i = Math.min(r.length - 2, Math.floor(u));
  const f = u - i;
  for (let k = 0; k < 3; k++) out[k] = r[i][k] + (r[i + 1][k] - r[i][k]) * f;
  return out;
}

export function drawRamp(canvas, name) {
  const ctx = canvas.getContext('2d');
  const c = [0, 0, 0];
  for (let x = 0; x < canvas.width; x++) {
    sampleRamp(name, x / (canvas.width - 1), c, false);
    ctx.fillStyle = `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
    ctx.fillRect(x, 0, 1, canvas.height);
  }
}
