import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("license notices include the WebAssembly renderer and its upstream notices", () => {
  const root = new URL("../../", import.meta.url);
  const text = readFileSync(
    new URL("apps/web/public/third-party-licenses.txt", root),
    "utf8",
  );
  assert.match(text, /@embedpdf\/engine-runtime-wasm32@/);
  assert.match(text, /Copyright 2014 The PDFium Authors/);
  assert.match(text, /Noto font license/);
  assert.doesNotMatch(text, /@embedpdf\/engine-runtime-(?:darwin|linux|win32)/);
});
