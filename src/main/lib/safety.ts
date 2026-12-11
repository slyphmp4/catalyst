import crypto from "crypto";
import path from "path";
import { lstatSync } from "fs";

type HashAlgorithm = "sha1" | "sha256" | "sha512";

export function getSafeExternalUrl(input: string): string | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function isPathWithin(targetPath: string, rootPath: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return relative === "" || (!!relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function resolveSafeServerPath(
  serverRoot: string,
  relativePath: string,
  options: { allowRoot?: boolean } = {}
): string {
  if (relativePath.includes("\0")) {
    throw new Error("Invalid path");
  }

  if (path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) || /^[a-z]:/i.test(relativePath)) {
    throw new Error("Absolute paths are not allowed");
  }

  const resolvedRoot = path.resolve(serverRoot);
  const parts = relativePath.split(/[\\/]/);
  for (const part of parts) {
    if (part === "..") throw new Error("Path resolves outside the server directory");
    if (part && part !== ".") sanitizeDownloadFileName(part);
  }
  const resolvedTarget = path.resolve(resolvedRoot, ...parts);

  if (!isPathWithin(resolvedTarget, resolvedRoot)) {
    throw new Error("Path resolves outside the server directory");
  }

  if (!options.allowRoot && resolvedTarget === resolvedRoot) {
    throw new Error("Refusing to operate on the server root");
  }

  // Reject existing links/junctions, including a dangling link at the destination.
  // This is a containment check, not a sandbox against concurrent filesystem changes.
  let current = resolvedRoot;
  const descendants = path.relative(resolvedRoot, resolvedTarget).split(path.sep).filter(Boolean);
  for (const component of ["", ...descendants]) {
    if (component) current = path.join(current, component);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error("Symbolic links and junctions are not allowed in server paths");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // Missing descendants are permitted for creation, but the server root must exist.
        if (!component) throw new Error("Server directory does not exist");
        break;
      }
      throw error;
    }
  }

  return resolvedTarget;
}

export function sanitizeDownloadFileName(fileName: string): string {
  if (!fileName || fileName.includes("\0")) {
    throw new Error("Invalid filename");
  }

  const trimmed = fileName.trim();
  const posixBase = path.posix.basename(trimmed);
  const winBase = path.win32.basename(trimmed);

  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    posixBase !== trimmed ||
    winBase !== trimmed ||
    trimmed.length > 255 ||
    /[<>:"|?*\x00-\x1f]/.test(trimmed) ||
    /[. ]$/.test(fileName) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(trimmed) ||
    trimmed !== fileName
  ) {
    throw new Error("Invalid filename");
  }

  return trimmed;
}

export function verifyBufferHash(
  buffer: Buffer,
  algorithm: HashAlgorithm,
  expectedHash?: string
): boolean {
  if (expectedHash === undefined) return true;

  const expected = expectedHash.trim().toLowerCase();
  const expectedLength = { sha1: 40, sha256: 64, sha512: 128 }[algorithm];
  if (expected.length !== expectedLength || !/^[0-9a-f]+$/.test(expected)) return false;

  const actual = crypto.createHash(algorithm).update(buffer).digest("hex");
  const actualBuffer = Buffer.from(actual, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}
