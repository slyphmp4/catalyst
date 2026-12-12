import fs from "fs/promises";
import crypto from "crypto";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

const MAX_BYTES = 2 * 1024 ** 3;
const ARCHIVE_HOSTS = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);

function archiveUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || !ARCHIVE_HOSTS.has(url.hostname) || url.username || url.password || url.port) {
    throw new Error("Unsafe Java archive URL");
  }
  return url;
}

/** Download only checksum-verified Temurin archives into a caller-owned private directory. */
export async function downloadRuntimeArchive(version: number, platform: string, arch: string, destination: string,
  report: (downloaded: number, total: number) => void, fetcher: typeof fetch = fetch): Promise<void> {
  const signal = AbortSignal.timeout(10 * 60_000);
  const api = new URL("https://api.adoptium.net/v3/assets/latest/" + version + "/hotspot");
  api.search = new URLSearchParams({ architecture: arch, image_type: "jdk", os: platform, vendor: "eclipse" }).toString();
  const response = await fetcher(api, { signal, redirect: "error", headers: { "User-Agent": "Catalyst/1.0" } });
  if (!response.ok) throw new Error("Adoptium metadata request failed: " + response.status);
  const metadata = await response.json() as Array<{ binary?: { package?: { link?: string; checksum?: string; size?: number } } }>;
  const pkg = metadata[0]?.binary?.package;
  if (!pkg || typeof pkg.link !== "string" || typeof pkg.checksum !== "string" ||
      !/^[0-9a-f]{64}$/i.test(pkg.checksum) || typeof pkg.size !== "number" ||
      !Number.isSafeInteger(pkg.size) || pkg.size <= 0 || pkg.size > MAX_BYTES) throw new Error("Invalid Adoptium package metadata");
  const size = pkg.size;
  let url = archiveUrl(pkg.link);
  if (url.hostname !== "github.com" ||
      !url.pathname.startsWith("/adoptium/temurin" + version + "-binaries/releases/download/") ||
      !url.pathname.endsWith(platform === "windows" ? ".zip" : ".tar.gz")) throw new Error("Unexpected Temurin archive location");
  let res: Response | undefined;
  for (let count = 0; count <= 5; count++) {
    res = await fetcher(url, { signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(res.status)) break;
    const location = res.headers.get("location");
    await res.body?.cancel();
    if (!location || count === 5) throw new Error("Invalid Java archive redirect");
    url = archiveUrl(new URL(location, url).href);
  }
  if (!res?.ok || !res.body) {
    await res?.body?.cancel();
    throw new Error("Java archive request failed: " + (res?.status ?? "no response"));
  }
  const hash = crypto.createHash("sha256");
  let bytes = 0;
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let stall: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const reset = () => {
    if (stall) clearTimeout(stall);
    stall = setTimeout(() => controller.abort(new Error("Java download stalled")), 30_000);
  };
  const transform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > size) { callback(new Error("Java archive exceeds expected size")); return; }
      hash.update(chunk);
      reset();
      report(bytes, size);
      callback(null, chunk);
    }
  });
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) abort();
    handle = await fs.open(destination, "wx");
    reset();
    await pipeline(Readable.fromWeb(res.body as any), transform, handle.createWriteStream(), { signal: controller.signal });
    if (bytes !== size || hash.digest("hex") !== pkg.checksum.toLowerCase()) throw new Error("Java archive integrity check failed");
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
      await fs.rm(destination, { force: true }).catch(() => {});
    }
    if (!res.body.locked) await res.body.cancel().catch(() => {});
    throw error;
  } finally {
    if (stall) clearTimeout(stall);
    signal.removeEventListener("abort", abort);
  }
}
