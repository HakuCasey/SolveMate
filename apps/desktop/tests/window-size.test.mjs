import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  initialWindowBounds,
  preferredWindowSize,
  readWindowSize,
  saveWindowSize,
  WindowSizeWriter,
} from "../src/window-size.mjs";

const workArea = { x: -1600, y: 32, width: 1600, height: 900 };

test("centers the first window and restores the last saved size", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "solvemate-window-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "window-size.json");
  const launch = () => initialWindowBounds(workArea, readWindowSize(file));
  assert.deepEqual(launch(), {
    x: -1440,
    y: 102,
    width: 1280,
    height: 760,
    minWidth: 1024,
    minHeight: 680,
  });
  saveWindowSize(file, { width: 1184, height: 704 });
  assert.deepEqual(launch(), {
    x: -1392,
    y: 130,
    width: 1184,
    height: 704,
    minWidth: 1024,
    minHeight: 680,
  });
});

test("keeps the preferred size when a small display limits the initial window", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "solvemate-window-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "window-size.json");
  const preferred = { width: 1800, height: 1000 };
  saveWindowSize(file, preferred);
  const small = initialWindowBounds(
    { x: 0, y: 33, width: 1512, height: 882 },
    readWindowSize(file),
  );
  assert.equal(small.width, 1512);
  assert.equal(small.height, 882);
  assert.deepEqual(preferredWindowSize(readWindowSize(file)), preferred);
  assert.deepEqual(preferredWindowSize(null), { width: 1280, height: 760 });
  assert.deepEqual(preferredWindowSize({ width: 0, height: "760" }), {
    width: 1280,
    height: 760,
  });
});

test("fits both initial and restored windows inside a small work area", () => {
  const small = { x: 12, y: 40, width: 960, height: 640 };
  for (const saved of [null, { width: 1500, height: 1000 }]) {
    assert.deepEqual(initialWindowBounds(small, saved), {
      ...small,
      minWidth: 960,
      minHeight: 640,
    });
  }
});

test("reports a failed size write and allows retry after the directory recovers", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "solvemate-window-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const parent = join(folder, "missing");
  const file = join(parent, "window-size.json");
  const size = { width: 1200, height: 720 };
  const writer = new WindowSizeWriter(file, { width: 1280, height: 760 });
  t.mock.method(console, "warn", () => {});
  assert.equal(writer.save(size), false);
  assert.equal(readWindowSize(file), null);
  mkdirSync(parent);
  assert.equal(writer.save(size), true);
  assert.deepEqual(readWindowSize(file), size);
});
