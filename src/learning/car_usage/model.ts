/**
 * Auto-Nutzung beobachten (nur Beobachtung, EMS rät damit nichts):
 * Anstecken und Abstecken mit Uhrzeit und Ladestand. Daraus: übliche Abfahrtszeit an Arbeitstagen
 * (Abstecken Mo–Fr, Median), Ladestand beim Anstecken und Verbrauch in Prozent pro Tag.
 */

export interface CarEvent {
	type: "plug" | "unplug";
	at: string;
	soc: number | null;
	/** lokaler Wochentag 0=So … 6=Sa */
	wd: number;
	/** lokale Minute des Tages */
	min: number;
}

export interface CarUsageMemory {
	events: CarEvent[];
	prevConnected: boolean | null;
}

export const CAR_EVENTS_MAX = 120;

export function emptyCarUsage(): CarUsageMemory {
	return { events: [], prevConnected: null };
}

function local(ms: number, tz: string): { wd: number; min: number } {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: tz || "Europe/Berlin",
		weekday: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(ms));
	const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
	return {
		wd: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
		min: Number(get("hour")) * 60 + Number(get("minute")),
	};
}

/** Neuen Zustand verbuchen; nur echte Wechsel werden zu Ereignissen (nicht der Zustand beim Start). */
export function noteCarState(
	mem: CarUsageMemory,
	connected: boolean | null,
	socPct: number | null,
	nowMs: number,
	tz: string,
): { mem: CarUsageMemory; event: CarEvent | null } {
	if (connected === null) return { mem, event: null };
	if (mem.prevConnected === null || mem.prevConnected === connected) {
		return { mem: { ...mem, prevConnected: connected }, event: null };
	}
	const l = local(nowMs, tz);
	const event: CarEvent = {
		type: connected ? "plug" : "unplug",
		at: new Date(nowMs).toISOString(),
		soc: socPct != null && Number.isFinite(socPct) ? Math.round(socPct) : null,
		wd: l.wd,
		min: l.min,
	};
	return { mem: { events: [...mem.events, event].slice(-CAR_EVENTS_MAX), prevConnected: connected }, event };
}

function median(xs: number[]): number | null {
	if (xs.length === 0) return null;
	const s = [...xs].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export interface CarUsageSummary {
	workdayDepartureMin: number | null;
	workdayDepartureSamples: number;
	plugSocAvg: number | null;
	socPerDay: number | null;
	events: number;
}

export function summarizeCarUsage(events: CarEvent[]): CarUsageSummary {
	// Abfahrt: Abstecken Mo–Fr zwischen 03:00 und 10:00 Uhr
	const dep = events.filter((e) => e.type === "unplug" && e.wd >= 1 && e.wd <= 5 && e.min >= 180 && e.min <= 600).map((e) => e.min);
	const plugs = events.filter((e) => e.type === "plug" && e.soc != null).map((e) => e.soc!);
	// Verbrauch: Abstecken → nächstes Anstecken
	const rates: number[] = [];
	for (let i = 0; i < events.length - 1; i++) {
		const a = events[i]!;
		const b = events[i + 1]!;
		if (a.type !== "unplug" || b.type !== "plug" || a.soc == null || b.soc == null) continue;
		const days = (Date.parse(b.at) - Date.parse(a.at)) / 86_400_000;
		if (days < 0.25 || a.soc < b.soc) continue;
		rates.push((a.soc - b.soc) / days);
	}
	return {
		workdayDepartureMin: dep.length >= 3 ? median(dep) : null,
		workdayDepartureSamples: dep.length,
		plugSocAvg: plugs.length ? Math.round(plugs.reduce((a, b) => a + b, 0) / plugs.length) : null,
		socPerDay: rates.length ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 10) / 10 : null,
		events: events.length,
	};
}

export function describeCarUsageDe(s: CarUsageSummary): string {
	if (s.events === 0) return "Noch keine Beobachtungen (Anstecken/Abstecken wird ab jetzt mitgeschrieben).";
	const hm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
	const parts: string[] = [];
	parts.push(
		s.workdayDepartureMin != null
			? `Abfahrt an Arbeitstagen meist ${hm(s.workdayDepartureMin)} Uhr (${s.workdayDepartureSamples} Beobachtungen).`
			: `Abfahrtszeit noch offen (${s.workdayDepartureSamples} von mindestens 3 Beobachtungen).`,
	);
	if (s.plugSocAvg != null) parts.push(`Beim Anstecken im Schnitt ${s.plugSocAvg} %.`);
	if (s.socPerDay != null) parts.push(`Verbrauch etwa ${String(s.socPerDay).replace(".", ",")} % pro Tag.`);
	return parts.join(" ");
}

export function parseCarUsage(raw: unknown): CarUsageMemory {
	if (typeof raw !== "string" || !raw.startsWith("{")) return emptyCarUsage();
	try {
		const p = JSON.parse(raw) as Partial<CarUsageMemory>;
		return {
			events: Array.isArray(p.events) ? p.events.filter((e) => e && (e.type === "plug" || e.type === "unplug")).slice(-CAR_EVENTS_MAX) : [],
			prevConnected: typeof p.prevConnected === "boolean" ? p.prevConnected : null,
		};
	} catch {
		return emptyCarUsage();
	}
}
