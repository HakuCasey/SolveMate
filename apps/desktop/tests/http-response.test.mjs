import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import test from "node:test";
import { desktopHttpResponse } from "../src/http-response.mjs";

function transport(statusCode = 200) {
  const request = new EventEmitter();
  const response = Object.assign(new EventEmitter(), { statusCode });
  let options;
  request.end = () => queueMicrotask(() => request.emit("response", response));
  request.abort = () => request.emit("abort");
  return {
    request,
    response,
    create(input) {
      options = input;
      return request;
    },
    get options() {
      return options;
    },
  };
}
test("receives split UTF-8 JSON without constructing global fetch types", async () => {
  const t = transport();
  const controller = new AbortController();
  const pending = desktopHttpResponse(t.create, "http://127.0.0.1/healthz", {
    signal: controller.signal,
    cache: "no-store",
  });
  await Promise.resolve();
  const bytes = Buffer.from('{"name":"资料"}');
  t.response.emit("data", bytes.subarray(0, 11));
  t.response.emit("data", bytes.subarray(11));
  t.response.emit("end");
  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(await result.json(), { name: "资料" });
  assert.equal(t.options.cache, "no-store");
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
test("preserves HEAD, redirect and headers for installer checks", async () => {
  const t = transport(404);
  const pending = desktopHttpResponse(
    t.create,
    "https://example.test/installer",
    {
      method: "HEAD",
      redirect: "error",
      headers: { "Cache-Control": "no-cache" },
    },
  );
  await Promise.resolve();
  t.response.emit("end");
  assert.equal((await pending).ok, false);
  assert.equal(t.options.method, "HEAD");
  assert.equal(t.options.redirect, "error");
  assert.equal(t.options.headers["Cache-Control"], "no-cache");
});
for (const phase of ["before", "response", "body"])
  test(`aborts ${phase} without retaining listeners or accepting late data`, async () => {
    const t = transport();
    const controller = new AbortController();
    const error = new Error("cancelled");
    if (phase === "before") controller.abort(error);
    const pending = desktopHttpResponse(t.create, "http://127.0.0.1/healthz", {
      signal: controller.signal,
    });
    if (phase === "body") {
      await Promise.resolve();
      t.response.emit("data", Buffer.from("{"));
    }
    controller.abort(error);
    await assert.rejects(pending, error);
    t.response.emit("data", Buffer.from("{}"));
    t.response.emit("end");
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });
test("rejects transport failure, interrupted response and invalid JSON", async () => {
  for (const where of ["request", "response", "aborted", "json"]) {
    const t = transport();
    const pending = desktopHttpResponse(t.create, "http://127.0.0.1/healthz");
    await Promise.resolve();
    if (where === "json") {
      t.response.emit("data", Buffer.from("invalid"));
      t.response.emit("end");
      await assert.rejects((await pending).json(), SyntaxError);
    } else {
      if (where === "aborted") t.response.emit("aborted");
      else t[where].emit("error", new Error("offline"));
      await assert.rejects(pending);
    }
  }
});
