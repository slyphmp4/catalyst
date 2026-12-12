import { isVelocityVersion } from "@shared/velocity-policy";
import { sanitizeDownloadFileName } from "./safety";

const BASE = "https://fill.papermc.io/v3/projects/velocity";
const USER_AGENT = "Catalyst/1.3.0 (https://github.com/slyphmp4/catalyst)";
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Velocity build metadata");
  return value as Record<string, unknown>;
}
export type VelocityArtifact = {
  url: string; filename: string; jarFile: string; hashes: { sha256: string };
  build: number; channel: string;
};
export function selectVelocityArtifact(version: string, raw: unknown): VelocityArtifact {
  if (!isVelocityVersion(version) || !Array.isArray(raw) || raw.length > 20000) throw new Error("Invalid Velocity build catalog");
  const snapshot = version.endsWith("-SNAPSHOT");
  const builds = raw.map(record).filter(build => Number.isSafeInteger(build.id) && Number(build.id) > 0 &&
    (snapshot ? ["ALPHA","BETA","EXPERIMENTAL","STABLE","RECOMMENDED"].includes(String(build.channel)) : ["STABLE","RECOMMENDED"].includes(String(build.channel))))
    .sort((a,b) => Number(b.id)-Number(a.id));
  for (const build of builds) {
    const downloads = record(build.downloads);
    const rawArtifact = downloads["server:default"] ?? downloads["proxy:default"];
    if (!rawArtifact) continue;
    const artifact = record(rawArtifact);
    const sha256 = record(artifact.checksums).sha256;
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256) ||
        typeof artifact.name !== "string" || typeof artifact.url !== "string") throw new Error("Invalid Velocity artifact");
    const filename = sanitizeDownloadFileName(artifact.name);
    const url = new URL(artifact.url);
    if (!filename.toLowerCase().endsWith(".jar") || url.origin !== "https://fill-data.papermc.io" ||
        url.username || url.password || url.search || url.hash ||
        url.pathname !== "/v1/objects/" + sha256.toLowerCase() + "/" + encodeURIComponent(filename)) {
      throw new Error("Untrusted Velocity artifact URL");
    }
    return { url: url.href, filename, jarFile: "velocity.jar", hashes: {sha256}, build: Number(build.id), channel: String(build.channel) };
  }
  throw new Error("No suitable build for Velocity " + version);
}
export async function resolveVelocityDownload(version: string, fetcher: typeof fetch = fetch): Promise<VelocityArtifact> {
  if (!isVelocityVersion(version)) throw new Error("Invalid Velocity release");
  const response = await fetcher(BASE + "/versions/" + encodeURIComponent(version) + "/builds", {
    signal: AbortSignal.timeout(15000), redirect: "error", headers: {Accept:"application/json","User-Agent":USER_AGENT},
  });
  if (!response.ok) throw new Error("Velocity builds HTTP " + response.status);
  return selectVelocityArtifact(version, await response.json());
}
