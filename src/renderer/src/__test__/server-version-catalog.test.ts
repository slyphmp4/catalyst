// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { createServerVersionCatalog, parseServerVersions } from "../../../main/lib/server-version-catalog";

describe("server version catalogs", () => {
  test("normalizes Paper groups, de-duplicates and sorts calendar and legacy releases", () => {
    expect(parseServerVersions("Paper", {versions: {"1.21": ["1.21.9", "1.21.10", "1.21.10"], "26": ["26.4-rc-1", "26.4", "26.10"]}}))
      .toEqual(["26.10", "26.4", "1.21.10", "1.21.9"]);
  });
  test("filters Vanilla snapshots and obsolete releases", () => {
    expect(parseServerVersions("Vanilla", {versions: [{id:"26.4",type:"release"},{id:"26.5",type:"snapshot"},{id:"1.6.4",type:"release"},{id:"1.7.10",type:"release"}]})).toEqual(["26.4","1.7.10"]);
  });
  test("Fabric uses its own stable games and Purpur its own published versions", () => {
    expect(parseServerVersions("Fabric", [{version:"26.4",stable:true},{version:"26.5",stable:false}])).toEqual(["26.4"]);
    expect(parseServerVersions("Purpur", {versions:["26.3","1.20.1"]})).toEqual(["26.3","1.20.1"]);
  });
  test("fails closed for malformed or empty provider catalogs", () => {
    expect(() => parseServerVersions("Paper", {versions:{"26":"26.4"}})).toThrow();
    expect(() => parseServerVersions("Purpur", {versions:[]})).toThrow();
  });
  test("coalesces requests, isolates providers and retains stale data on failure", async () => {
    let now = 0;
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => new Response(JSON.stringify([{version:"26.4",stable:true}])))
      .mockImplementationOnce(async () => new Response(JSON.stringify({versions:["26.3"]})))
      .mockRejectedValue(new Error("offline"));
    const list = createServerVersionCatalog(fetcher, () => now);
    expect(await Promise.all([list("Fabric"), list("Fabric")])).toEqual([{versions:["26.4"],stale:false},{versions:["26.4"],stale:false}]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await list("Purpur")).toEqual({versions:["26.3"],stale:false});
    expect(await list("Fabric")).toEqual({versions:["26.4"],stale:false});
    now = 6 * 60 * 1000;
    expect(await list("Fabric")).toEqual({versions:["26.4"],stale:true});
    await expect(list("Vanilla")).rejects.toThrow("offline");
    await expect(list("__proto__")).rejects.toThrow("Unsupported");
  });
});
