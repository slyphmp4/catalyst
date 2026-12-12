export const VELOCITY_DEFAULT_HEAP_MB = 1024;

/** The proxy has its own release numbers, not Minecraft game versions. */
export function isVelocityVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-SNAPSHOT)?$/.test(value);
}

/** For small networks use 1 GiB. Additional planned capacity raises the heap.
 * The caller must enforce the host budget (heap + native memory + OS headroom).
 */
export function recommendVelocityHeapMB(expectedPlayers = 0): number {
  if (!Number.isSafeInteger(expectedPlayers) || expectedPlayers < 0 || expectedPlayers > 10000) throw new Error("Invalid expected proxy capacity");
  return VELOCITY_DEFAULT_HEAP_MB + Math.floor(expectedPlayers / 500) * 512;
}

export function velocityJavaMajor(version: string): number {
  if (!isVelocityVersion(version)) throw new Error("Invalid Velocity release");
  return Number(version.split(".")[0]) >= 4 ? 25 : 21;
}

export function velocityJavaArgs(heap: number, jarFile: string): string[] {
  if (!Number.isSafeInteger(heap) || heap < 512 || heap > 65536) throw new Error("Invalid Velocity heap");
  return ["-Xms" + heap + "M", "-Xmx" + heap + "M", "-XX:+UseG1GC", "-XX:+ParallelRefProcEnabled", "-jar", jarFile];
}
