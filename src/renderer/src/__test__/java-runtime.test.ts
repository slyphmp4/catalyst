// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import crypto from "crypto";
import { createJavaRequirementResolver, offlineJavaRequirement } from "../../../main/lib/java-requirements";
import { createRuntimeInstallCoordinator } from "../../../main/lib/runtime-install-coordinator";

describe("Minecraft Java requirements", () => {
  function mockMetadata(version: string, major: number, hash?: string, url = "https://piston-meta.mojang.com/test.json") {
    const metadata = JSON.stringify({id: version, javaVersion: {majorVersion: major}});
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => new Response(JSON.stringify({versions: [{id: version, url, sha1: hash ?? crypto.createHash("sha1").update(metadata).digest("hex")}]})))
      .mockImplementationOnce(async () => new Response(metadata));
    return fetcher;
  }
  test("preserves established offline versions and fixes 26.4", () => {
    expect(offlineJavaRequirement("1.16.5")).toBe(11);
    expect(offlineJavaRequirement("1.17.1")).toBe(17);
    expect(offlineJavaRequirement("1.20.4")).toBe(17);
    expect(offlineJavaRequirement("1.20.5")).toBe(21);
    expect(offlineJavaRequirement("26.4")).toBe(25);
    expect(offlineJavaRequirement("27.1")).toBeUndefined();
  });
  test("uses official metadata for a future release and caches it", async () => {
    const fetcher = mockMetadata("27.1", 29);
    const resolve = createJavaRequirementResolver(fetcher);
    expect(await Promise.all([resolve("27.1"), resolve("27.1")])).toEqual([29, 29]);
    expect(await resolve("27.1")).toBe(29);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  test("falls back offline for known versions but does not guess unknown requirements", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const resolve = createJavaRequirementResolver(fetcher);
    expect(await resolve("26.4")).toBe(25);
    await expect(resolve("27.1")).rejects.toThrow("Cannot determine Java requirement");
  });
  test("rejects corrupted metadata and unexpected hosts for unknown versions", async () => {
    await expect(createJavaRequirementResolver(mockMetadata("27.1", 29, "0".repeat(40)))("27.1")).rejects.toThrow("checksum");
    const external = mockMetadata("27.1", 29, undefined, "https://example.com/metadata.json");
    await expect(createJavaRequirementResolver(external)("27.1")).rejects.toThrow("host");
    expect(external).toHaveBeenCalledTimes(1);
  });
});

describe("Java runtime installation coordination", () => {
  test("shares one install and broadcasts progress to concurrent callers", async () => {
    const run = createRuntimeInstallCoordinator();
    const first = vi.fn(), second = vi.fn();
    const install = vi.fn(async (report: Parameters<Parameters<typeof run>[1]>[0]) => {
      report("downloading", 50);
      return "java.exe";
    });
    expect(await Promise.all([run(25, install, first), run(25, install, second)])).toEqual(["java.exe", "java.exe"]);
    expect(install).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith("downloading", 50);
    expect(second).toHaveBeenCalledWith("downloading", 50);
  });
  test("allows retry after failure and ignores a failed progress callback", async () => {
    const run = createRuntimeInstallCoordinator();
    await expect(run(25, async () => { throw new Error("network"); })).rejects.toThrow("network");
    await expect(run(25, async report => { report("discovering", 100); return "java"; }, () => { throw new Error("window closed"); })).resolves.toBe("java");
  });
});
