// Shared, process-local exclusion for server startup and backup restoration.
const operations = new Set<string>();

export function acquireServerLifecycleLock(serverId: string): (() => void) | null {
  if (operations.has(serverId)) return null;
  operations.add(serverId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    operations.delete(serverId);
  };
}
