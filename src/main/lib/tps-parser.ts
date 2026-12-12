export type TpsSample = { value: number; source: "measured" | "estimated" };
export function createTpsParser() {
  let awaitingValues = false;
  let target: number | null = null;
  let targetAt = 0;
  let measuredAt = 0;
  let headerAt = 0;
  const number = (raw: string) => Number(raw.replace(",", "."));
  return (raw: string, now = Date.now()): TpsSample | null => {
    const text = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g,"").replace(/§[0-9a-fk-or]/gi,"").trim();
    const message = text.replace(/^\[[^\r\n]+\bINFO\]:\s*/, "").replace(/^\[[^\]]+\]\s*/,"");
    const header = /^(?:TPS from last .+?|TPS from last .+?):\s*(.*)$/i.exec(message);
    const values = /^\s*\*?(\d+(?:[.,]\d+)?)(?:\s*,\s*\*?\d+(?:[.,]\d+)?){2,4}\s*$/;
    let match: RegExpExecArray | null = null;
    if (header) { awaitingValues = true; headerAt = now; match = values.exec(header[1]); }
    else if (awaitingValues && now - headerAt <= 4000) { match = values.exec(message); }
    if (match) {
      awaitingValues = false;
      const value = number(match[1]);
      if (Number.isFinite(value) && value >= 0 && value <= 10000) { measuredAt = now; return {value,source:"measured"}; }
    }
    const rate = /^Target tick rate:\s*(\d+(?:[.,]\d+)?) per second\.\s*$/i.exec(message);
    if (rate) { target = number(rate[1]); targetAt = now; }
    const average = /^Average time per tick:\s*(\d+(?:[.,]\d+)?)\s*ms\s*\(Target:\s*\d+(?:[.,]\d+)?\s*ms\)/i.exec(message);
    if (average && target !== null && now - targetAt <= 4000 && (!measuredAt || now - measuredAt > 25000)) {
      const ms = number(average[1]);
      if (Number.isFinite(ms) && ms >= 0 && target > 0) return { value: Math.min(target, ms > 0 ? 1000 / ms : target), source:"estimated" };
    }
    return null;
  };
}
export function supportsTickQuery(version: string): boolean {
  const parts = version.split(".").map(Number);
  return parts[0] > 1 || parts[0] === 1 && (parts[1] > 20 || parts[1] === 20 && (parts[2] ?? 0) >= 3);
}
