// Shadow removal for paper photos (19 Dec 2026, Dr. Yadav — trial): when a
// register page is photographed from above, the phone and the hand throw a
// shadow on the page. Like a scanner app, we estimate how bright the bare
// paper is in every part of the photo (the "lighting"), divide it out so the
// paper comes out evenly white everywhere, and then darken the ink a little.
// Works on raw RGBA pixels so it runs the same on every phone (iPhone Safari
// does not support canvas filters) and can be unit-tested.

export function removeShadows(d: Uint8ClampedArray, W: number, H: number): void {
  // 1. split the page into small cells (~28 px on an A4 page) and find how
  //    bright the bare paper is in each one: the average colour of its
  //    brightest quarter of pixels (ink is darker, so it is left out)
  const CELL = Math.max(8, Math.round(Math.min(W, H) / 60));
  const sw = Math.ceil(W / CELL), sh = Math.ceil(H / CELL);
  const n = sw * sh;
  const BINS = 32;
  const colCell = new Int32Array(W);
  for (let x = 0; x < W; x++) colCell[x] = (x / CELL) | 0;

  const bin = new Uint8Array(W * H); // brightness bin of every pixel
  const hist = new Uint32Array(n * BINS);
  const cnt = new Uint32Array(n);
  for (let y = 0, p = 0; y < H; y++) {
    const row = ((y / CELL) | 0) * sw;
    for (let x = 0; x < W; x++, p++) {
      const i = p << 2;
      const b = (d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 11; // 0..31
      bin[p] = b;
      const c = row + colCell[x];
      hist[c * BINS + b]++;
      cnt[c]++;
    }
  }
  const cut = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    let need = Math.max(1, Math.round(cnt[c] * 0.25));
    let b = BINS - 1;
    for (; b > 0; b--) { need -= hist[c * BINS + b]; if (need <= 0) break; }
    cut[c] = b;
  }
  const sum = new Float64Array(n * 3);
  const got = new Uint32Array(n);
  for (let y = 0, p = 0; y < H; y++) {
    const row = ((y / CELL) | 0) * sw;
    for (let x = 0; x < W; x++, p++) {
      const c = row + colCell[x];
      if (bin[p] < cut[c]) continue;
      const i = p << 2, s = c * 3;
      sum[s] += d[i]; sum[s + 1] += d[i + 1]; sum[s + 2] += d[i + 2];
      got[c]++;
    }
  }
  const raw = new Float32Array(n * 3);
  for (let c = 0; c < n; c++) {
    const g = Math.max(1, got[c]);
    raw[c * 3] = sum[c * 3] / g; raw[c * 3 + 1] = sum[c * 3 + 1] / g; raw[c * 3 + 2] = sum[c * 3 + 2] / g;
  }

  // 2. smooth a little so the lighting has no steps between cells
  const bg = new Float32Array(n * 3);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let r = 0, g = 0, b = 0, m = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(sh - 1, y + 1); yy++)
      for (let xx = Math.max(0, x - 1); xx <= Math.min(sw - 1, x + 1); xx++) {
        const s = (yy * sw + xx) * 3;
        r += raw[s]; g += raw[s + 1]; b += raw[s + 2]; m++;
      }
    const o = (y * sw + x) * 3;
    bg[o] = Math.max(16, r / m); bg[o + 1] = Math.max(16, g / m); bg[o + 2] = Math.max(16, b / m);
  }

  // 3. divide each pixel by the lighting at its spot (blended between cell
  //    centres): paper comes out 1.0, ink below it. Then a tone curve turns
  //    paper (and its grain) white and makes even thin, light ballpoint
  //    writing clearly dark (19 Dec trial feedback: B-02-03 came out too
  //    faint), and a little colour cast is taken out.
  const x0s = new Int32Array(W), x1s = new Int32Array(W), fxs = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let gx = (x + 0.5) / CELL - 0.5; if (gx < 0) gx = 0; if (gx > sw - 1) gx = sw - 1;
    x0s[x] = gx | 0; x1s[x] = Math.min(sw - 1, (gx | 0) + 1); fxs[x] = gx - (gx | 0);
  }
  const LUT_N = 1024, LUT_MAX = 1.25;
  const lut = new Float32Array(LUT_N + 1);
  for (let j = 0; j <= LUT_N; j++) lut[j] = toneCurve((j / LUT_N) * LUT_MAX);
  const tone = (v: number, L: number) => {
    let j = ((v / L) * (LUT_N / LUT_MAX)) | 0;
    if (j > LUT_N) j = LUT_N;
    return lut[j];
  };
  for (let y = 0, p = 0; y < H; y++) {
    let gy = (y + 0.5) / CELL - 0.5; if (gy < 0) gy = 0; if (gy > sh - 1) gy = sh - 1;
    const y0 = (gy | 0) * sw, y1 = Math.min(sh - 1, (gy | 0) + 1) * sw, fy = gy - (gy | 0);
    for (let x = 0; x < W; x++, p++) {
      const fx = fxs[x];
      const a = (y0 + x0s[x]) * 3, b = (y0 + x1s[x]) * 3, c = (y1 + x0s[x]) * 3, e = (y1 + x1s[x]) * 3;
      const w00 = (1 - fx) * (1 - fy), w01 = fx * (1 - fy), w10 = (1 - fx) * fy, w11 = fx * fy;
      const i = p << 2;
      const R = tone(d[i], bg[a] * w00 + bg[b] * w01 + bg[c] * w10 + bg[e] * w11);
      const G = tone(d[i + 1], bg[a + 1] * w00 + bg[b + 1] * w01 + bg[c + 1] * w10 + bg[e + 1] * w11);
      const B = tone(d[i + 2], bg[a + 2] * w00 + bg[b + 2] * w01 + bg[c + 2] * w10 + bg[e + 2] * w11);
      const lum = (R * 0.3 + G * 0.59 + B * 0.11) * 0.2;
      d[i] = R * 0.8 + lum; d[i + 1] = G * 0.8 + lum; d[i + 2] = B * 0.8 + lum; // Uint8Clamped clamps
    }
  }
}

// r = pixel / paper brightness (1 = bare paper). At or above PAPER it is
// white; below it the value falls steeply, so faint ink (r about 0.75-0.85)
// lands mid-to-dark grey instead of near white.
const PAPER = 0.92, INK = 0.25, GAMMA = 2.2;
export function toneCurve(r: number): number {
  if (r >= PAPER) return 255;
  if (r <= INK) return 0;
  return 255 * Math.pow((r - INK) / (PAPER - INK), GAMMA);
}
