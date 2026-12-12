/** Match the application document exactly, allowing hash-router navigation only. */
export function isTrustedRendererUrl(candidate: string, expected: string): boolean {
  try {
    const actual = new URL(candidate);
    const trusted = new URL(expected);
    if (!["file:", "http:", "https:"].includes(trusted.protocol)) return false;
    if (actual.username || actual.password || trusted.username || trusted.password) return false;
    actual.hash = "";
    trusted.hash = "";
    return actual.href === trusted.href;
  } catch {
    return false;
  }
}
