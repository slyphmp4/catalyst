// @vitest-environment node
import { expect, test } from "vitest";
import { createServerVersionCatalog } from "../../../main/lib/server-version-catalog";

const live = process.env.CATALYST_CATALOG_LIVE_TEST === "1";
const catalog = createServerVersionCatalog();
for (const platform of ["Vanilla", "Fabric", "Paper", "Purpur"] as const) {
  test.skipIf(!live)("loads official " + platform + " catalog", async () => {
    const result = await catalog(platform);
    expect(result.stale).toBe(false);
    expect(result.versions.length).toBeGreaterThan(0);
    expect(new Set(result.versions).size).toBe(result.versions.length);
    expect(result.versions.every(version => /^\d+\.\d+(?:\.\d+)?$/.test(version))).toBe(true);
    expect(await catalog(platform)).toEqual(result);
    if (platform === "Vanilla" || platform === "Fabric") expect(result.versions).toContain("26.4");
    console.log("Verified official catalog:", platform, result.versions.length, "releases; newest:", result.versions[0]);
  }, 30_000);
}
