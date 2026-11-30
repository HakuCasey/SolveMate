import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  localRequest,
  readStartupState,
  isRecordUpgradeFailure,
  publishStorageStatus,
  userStorageStatus,
} from "./local-client";

afterEach(() => {
  vi.unstubAllGlobals();
  publishStorageStatus({
    online: true,
    upgrading: false,
    warning: "",
    loadFailure: null,
  });
});

describe("local storage service availability", () => {
  it("explains an empty proxy failure and recovers after the service starts", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ revision: 1 })));
    vi.stubGlobal("fetch", fetcher);
    await expect(localRequest("/state")).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("npm start"),
    });
    expect(userStorageStatus.snapshot().online).toBe(false);
    expect(await (await localRequest("/state")).json()).toEqual({
      revision: 1,
    });
    expect(userStorageStatus.snapshot().online).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("preserves a reachable service's storage error instead of treating it as disconnected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: "local_storage_failed",
            detail: "磁盘空间不足，请清理后重新读取。",
          }),
          { status: 503 },
        ),
      ),
    );
    await expect(localRequest("/state")).rejects.toMatchObject({
      code: "local_storage_failed",
      message: "磁盘空间不足，请清理后重新读取。",
    });
    expect(userStorageStatus.snapshot().online).toBe(true);
  });
});

describe("local record format upgrade", () => {
  const supported = { storeId: "store", revision: 8, value: null };
  const pending = () =>
    Response.json({ code: "record_upgrade_required" }, { status: 409 });

  it("shows progress while the service finishes the conversion", async () => {
    let resolve!: (value: Response) => void;
    const promise = new Promise<Response>((accept) => {
      resolve = accept;
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(pending())
      .mockReturnValueOnce(promise);
    vi.stubGlobal("fetch", fetcher);
    const reading = readStartupState();
    await vi.waitFor(() =>
      expect(userStorageStatus.snapshot().upgrading).toBe(true),
    );
    expect(fetcher).toHaveBeenLastCalledWith(
      "/local-api/v1/user/state/upgrade",
      expect.objectContaining({ method: "POST", body: "{}" }),
    );
    resolve(Response.json(supported));
    await expect(reading).resolves.toEqual(supported);
    expect(userStorageStatus.snapshot().upgrading).toBe(false);
  });

  it("keeps the specific upgrade failure and succeeds on retry", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(pending())
      .mockResolvedValueOnce(
        Response.json(
          { code: "record_upgrade_failed", detail: "磁盘空间不足" },
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(pending())
      .mockResolvedValueOnce(Response.json(supported));
    vi.stubGlobal("fetch", fetcher);
    await expect(readStartupState()).rejects.toSatisfy(isRecordUpgradeFailure);
    expect(userStorageStatus.snapshot().upgrading).toBe(false);
    await expect(readStartupState()).resolves.toEqual(supported);
  });
});
