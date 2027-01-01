/**
 * Wiederholte gleiche Warnungen (z. B. stündliche Lernläufe mit dünner Historie) nur einmal melden.
 * Gleicher Schlüssel + gleicher Text → höchstens alle 24 h; neuer Text → sofort. Sonst nur Debug.
 */
type Log = { warn: (m: string) => void; debug?: (m: string) => void };

const REPEAT_MS = 24 * 3_600_000;
const seen = new Map<string, { msg: string; atMs: number }>();

export function warnOnce(log: Log, key: string, msg: string, nowMs = Date.now()): void {
	const prev = seen.get(key);
	if (prev && prev.msg === msg && nowMs - prev.atMs < REPEAT_MS) {
		log.debug?.(msg);
		return;
	}
	seen.set(key, { msg, atMs: nowMs });
	log.warn(msg);
}

/** Zustand wieder in Ordnung: nächste Warnung zu diesem Schlüssel wird wieder gemeldet. */
export function clearWarnOnce(key: string): void {
	seen.delete(key);
}

/** Nur für Tests. */
export function resetWarnOnce(): void {
	seen.clear();
}
