/** 主进程的 JSON/HEAD 请求直接使用 ClientRequest，不加载 Node fetch 的全局类型。 */
export function desktopHttpResponse(createRequest, url, options = {}) {
  return new Promise((resolve, reject) => {
    const { signal, ...requestOptions } = options;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const request = createRequest({ url, ...requestOptions });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => {
      finish(signal.reason);
      request.abort();
    };
    signal?.addEventListener("abort", abort, { once: true });
    request.on("error", (error) => finish(error));
    request.on("abort", () => finish(new Error("HTTP request was aborted.")));
    request.on("response", (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("error", (error) => finish(error));
      response.on("aborted", () =>
        finish(new Error("HTTP response was interrupted.")),
      );
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        finish(null, {
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode,
          json: async () => JSON.parse(body),
        });
      });
    });
    request.end();
  });
}
