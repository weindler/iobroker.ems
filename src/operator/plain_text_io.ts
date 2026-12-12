/**
 * Einstellungen und Kalender-Lesen für den Anstecken-Tipp.
 *
 * Kalender (ical-Adapter): events.0.today.Urlaub für heute, events.N.Urlaub für N Tage voraus.
 * Feiertage (feiertage-Adapter): heute.boolean, morgen.boolean.
 */

export interface CarAdviceConfig {
	departureMin: number;
	bufferMin: number;
	remindBelowPct: number;
	minSpreadCt: number;
	windowMin: number;
	calendarInstance: string;
	vacationEventName: string;
	holidayInstance: string;
	tipTime: string;
}

function rec(c: unknown): Record<string, unknown> {
	return c && typeof c === "object" ? (c as Record<string, unknown>) : {};
}
function num(v: unknown, def: number, min: number, max: number): number {
	const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}
function str(v: unknown, def: string): string {
	return typeof v === "string" && v.trim() ? v.trim() : def;
}
function hmToMin(v: string, def: number): number {
	const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(v);
	if (!m) return def;
	const h = Number(m[1]);
	const mi = Number(m[2]);
	return h <= 23 && mi <= 59 ? h * 60 + mi : def;
}

export function carAdviceConfigFromAdapter(config: unknown): CarAdviceConfig {
	const c = rec(config);
	return {
		departureMin: hmToMin(str(c.notify_car_workday_departure, "05:45"), 345),
		bufferMin: num(c.notify_car_ready_buffer_min, 30, 0, 240),
		remindBelowPct: num(c.notify_car_remind_below_pct, 40, 0, 100),
		minSpreadCt: num(c.notify_car_min_spread_ct, 8, 0, 100),
		windowMin: num(c.notify_car_charge_window_min, 180, 30, 720),
		calendarInstance: str(c.notify_car_calendar_instance, "ical.1"),
		vacationEventName: str(c.notify_car_vacation_event, "Urlaub"),
		holidayInstance: str(c.notify_car_holiday_instance, "feiertage.0"),
		tipTime: str(c.notify_car_tip_time, "18:00"),
	};
}

type Host = {
	getForeignStateAsync?: (id: string) => Promise<{ val?: unknown } | null | undefined>;
};

async function readBool(host: Host, id: string): Promise<boolean | null> {
	if (!host.getForeignStateAsync) return null;
	try {
		const v = (await host.getForeignStateAsync(id))?.val;
		if (typeof v === "boolean") return v;
		if (v === "true" || v === 1) return true;
		if (v === "false" || v === 0) return false;
		return null;
	} catch {
		return null;
	}
}

function weekdayOf(ms: number, tz: string): number {
	const wd = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(new Date(ms));
	return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
}

export async function readCalendarDay(
	host: unknown,
	cfg: CarAdviceConfig,
	nowMs: number,
	dayOffset: 0 | 1,
	tz: string,
): Promise<{ weekday: number; vacation: boolean | null; holiday: boolean | null }> {
	const h = host as Host;
	const cal = cfg.calendarInstance;
	const ev = cfg.vacationEventName;
	const vacation =
		dayOffset === 0 ? await readBool(h, `${cal}.events.0.today.${ev}`) : await readBool(h, `${cal}.events.1.${ev}`);
	const holiday = await readBool(h, `${cfg.holidayInstance}.${dayOffset === 0 ? "heute" : "morgen"}.boolean`);
	return { weekday: weekdayOf(nowMs + dayOffset * 86_400_000, tz), vacation, holiday };
}
