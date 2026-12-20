import { test } from "node:test";
import assert from "node:assert/strict";
import { fitSize, labelBox, cleanLabel, safeName, DEFAULT_LABEL } from "../public/image.js";

const tw = (px) => px * 9; // fake text measurer

test("fitSize caps the long edge and never upscales", () => {
  assert.deepEqual(fitSize(4000, 3000, 2000), { w: 2000, h: 1500 });
  assert.deepEqual(fitSize(1500, 3000, 2000), { w: 1000, h: 2000 });
  assert.deepEqual(fitSize(800, 600, 2000), { w: 800, h: 600 }); // still re-encoded by reencode(), just not scaled
});

test("unknown label options fall back, so there is always a label", () => {
  assert.deepEqual(cleanLabel({ kind: "none", size: "zero", pos: "off" }), DEFAULT_LABEL);
  assert.deepEqual(cleanLabel(), DEFAULT_LABEL);
});

test("badge sits inside the image in each corner", () => {
  for (const pos of ["bottom-left", "bottom-right", "top-left", "top-right"]) {
    const b = labelBox(2000, 1500, { kind: "badge", size: "small", pos }, tw);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 2000 && b.y + b.h <= 1500, pos);
    assert.equal(b.x < 1000, pos.endsWith("left"), pos);
    assert.equal(b.y < 750, pos.startsWith("top"), pos);
  }
});

test("large is bigger than small, and text is never under 14px", () => {
  const s = labelBox(2000, 1500, { size: "small" }, tw), l = labelBox(2000, 1500, { size: "large" }, tw);
  assert.ok(l.font > s.font);
  assert.equal(labelBox(300, 200, {}, tw).font, 14);
});

test("bar spans the full width at the bottom", () => {
  const b = labelBox(2000, 1500, { kind: "bar" }, tw);
  assert.equal(b.w, 2000); assert.equal(b.x, 0); assert.equal(b.y + b.h, 1500);
});

test("safeName makes a tidy filename", () => {
  assert.equal(safeName("My House (1).JPG", "coastal-1"), "my-house-1-coastal-1.jpg");
  assert.equal(safeName("../../etc", "x"), "etc-x.jpg");
});
