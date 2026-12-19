import { describe, expect, it } from "vitest";
import { removeShadows, toneCurve } from "./shadowRemoval";

// a page whose right half sits in a soft shadow, with dark "ink" lines on both halves
function page(W: number, H: number) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const shade = x < W / 2 ? 1 : Math.max(0.45, 1 - (x - W / 2) / (W * 0.15) * 0.55);
    const ink = y % 40 < 4 && x % 120 > 10;
    const base = ink ? 40 : 225;
    const i = (y * W + x) * 4;
    d[i] = base * shade; d[i + 1] = base * shade * 0.97; d[i + 2] = base * shade * 0.9; d[i + 3] = 255;
  }
  return d;
}
const lumAt = (d: Uint8ClampedArray, W: number, x: number, y: number) => {
  const i = (y * W + x) * 4;
  return d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
};

describe("removeShadows", () => {
  const W = 800, H = 600;
  it("makes paper white in both the lit and the shadowed half", () => {
    const d = page(W, H);
    expect(lumAt(d, W, 700, 20)).toBeLessThan(120); // shadowed before
    removeShadows(d, W, H);
    expect(lumAt(d, W, 100, 20)).toBeGreaterThan(245);
    expect(lumAt(d, W, 700, 20)).toBeGreaterThan(245);
  });
  it("keeps the ink dark on both halves", () => {
    const d = page(W, H);
    removeShadows(d, W, H);
    expect(lumAt(d, W, 100, 81)).toBeLessThan(80);
    expect(lumAt(d, W, 700, 81)).toBeLessThan(80);
  });
  it("leaves alpha alone", () => {
    const d = page(W, H);
    removeShadows(d, W, H);
    expect(d[3]).toBe(255);
  });
  it("keeps faint ballpoint ink readable (B-02-03 feedback)", () => {
    // ink only 20% darker than the paper must come out clearly grey, not white
    expect(toneCurve(0.8)).toBeLessThan(170);
    expect(toneCurve(0.95)).toBe(255);
    expect(toneCurve(0.5)).toBeLessThan(40);
  });
});
