import crypto from "crypto";

const MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const METADATA_HOSTS = new Set(["piston-meta.mojang.com", "launchermeta.mojang.com"]);

/** Known offline compatibility baseline; do not assume future calendar releases use today's Java. */
export function offlineJavaRequirement(version: string): number | undefined {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version);
  if (!match) return undefined;
  const [, year, minorText, patchText = "0"] = match;
  const major = Number(year), minor = Number(minorText), patch = Number(patchText);
  if (major === 26 && minor >= 1 && minor <= 4) return 25;
  if (major !== 1 || minor < 0 || minor > 21) return undefined;
  // Preserve Catalyst's established legacy server baselines for this focused change.
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 17) return 17;
  if (minor >= 12) return 11;
  return 8;
}

export function createJavaRequirementResolver(fetcher: typeof fetch = fetch) {
  const cache = new Map<string, number>();
  const pending = new Map<string, Promise<number>>();

  async function resolve(version: string): Promise<number> {
    const baseline = offlineJavaRequirement(version);
    try {
      const signal = AbortSignal.timeout(6000);
      const manifestResponse = await fetcher(MANIFEST, { signal, redirect: "error" });
      if (!manifestResponse.ok) throw new Error("Cannot fetch Minecraft manifest");
      const manifest = await manifestResponse.json() as { versions?: Array<{ id: string; url: string; sha1?: string }> };
      const entry = manifest.versions?.find(item => item.id === version);
      if (!entry) throw new Error("Minecraft version not in manifest");
      const url = new URL(entry.url);
      if (url.protocol !== "https:" || !METADATA_HOSTS.has(url.hostname) || url.port || url.username || url.password) {
        throw new Error("Unexpected Minecraft metadata host");
      }
      const metadataResponse = await fetcher(url.href, { signal, redirect: "error" });
      if (!metadataResponse.ok) throw new Error("Cannot fetch Minecraft version metadata");
      const raw = Buffer.from(await metadataResponse.arrayBuffer());
      if (entry.sha1 && (!/^[0-9a-f]{40}$/i.test(entry.sha1) ||
          crypto.createHash("sha1").update(raw).digest("hex") !== entry.sha1.toLowerCase())) {
        throw new Error("Minecraft metadata checksum mismatch");
      }
      const metadata = JSON.parse(raw.toString("utf8")) as { id?: string; javaVersion?: { majorVersion?: number } };
      if (metadata.id !== version) throw new Error("Minecraft metadata version mismatch");
      const required = metadata.javaVersion?.majorVersion;
      if (typeof required !== "number" || !Number.isInteger(required) || required < 8 || required > 100) {
        throw new Error("Minecraft Java requirement missing or invalid");
      }
      // Existing legacy server policy may be higher than Mojang's minimum.
      const result = Math.max(required, baseline ?? required);
      cache.set(version, result);
      return result;
    } catch (error) {
      if (baseline !== undefined) return baseline;
      throw new Error(`Cannot determine Java requirement for Minecraft ${version}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return (version: string): Promise<number> => {
    const known = cache.get(version);
    if (known !== undefined) return Promise.resolve(known);
    const existing = pending.get(version);
    if (existing) return existing;
    const task = resolve(version).finally(() => pending.delete(version));
    pending.set(version, task);
    return task;
  };
}

export const getRequiredJavaVersion = createJavaRequirementResolver();
