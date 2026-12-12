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

/** Serialize user-facing filesystem operations against backup, restore and startup. */
export async function withServerLifecycleLock(
  serverId: string,
  operation: () => Promise<{ success: boolean; error?: string }>
): Promise<{ success: boolean; error?: string }> {
  const release = acquireServerLifecycleLock(serverId);
  if (!release) return { success: false, error: "Another server operation is in progress" };
  try { return await operation(); }
  catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) }; }
  finally { release(); }
}
