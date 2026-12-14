/**
 * Push-Nachrichten: reine Regeln (keine I/O). Entscheidet, welche Meldungen jetzt fällig sind.
 * Versand und State-Zugriff liegen in index.ts.
 */

import type { ReportEvPeriod, StatisticsReport } from "../statistics/report";

export type NotifyConfig = {
	enabled: boolean;
	instance: string;
	timezone: string;
	quietEnabled: boolean;
	quietFrom: string;
	quietTo: string;
	dailyEnabled: boolean;
	dailyTime: string;
	batteryLowEnabled: boolean;
	batteryLowPct: number;
	carEnabled: boolean;
	alertsEnabled: boolean;
	/** Anstecken-Tipp fürs Auto (einmal täglich ab carTipTime, nur wenn sinnvoll). */
	carTipEnabled?: boolean;
	carTipTime?: string;
};

export type NotifySnapshot = {
	pvTodayKwh: number | null;
	pvTomorrowKwh: number | null;
	batterySocPct: number | null;
	/** Mindest-SOC der Batterie (Entladegrenze); darunter kommt der Haus-Strom aus dem Netz. */
	batteryMinSocPct?: number | null;
	priceNowCt: number | null;
	batteryPlanDe: string;
	carConnected: boolean | null;
	carCharging: boolean | null;
	carSocPct: number | null;
	carLimitPct: number | null;
	wallboxFaultActive: boolean;
	wallboxFaultReasonDe: string;
	health: string;
	/** Was fehlt, wenn health nicht ok ist (aus execution.safety.summary_de). */
	healthDetailDe?: string;
	/** Plan in Klartext (operator.plain_text_de). */
	plainTextDe?: string;
	/** Anstecken-Tipp (operator.car_advice_json). */
	carAdvice?: {
		recommend: boolean;
		textDe: string;
		windowStartIso?: string | null;
		windowEndIso?: string | null;
		windowAvgCt?: number | null;
	} | null;
	/** evcc: Energie bis zum eingestellten Ladelimit. */
	carRemainingKwh?: number | null;
	/** Statistik-Tagesbericht (statistics.report_json). */
	report?: StatisticsReport | null;
	timezone?: string;
};

export type NotifyMemory = {
	lastDailyDateKey: string;
	batteryLowArmed: boolean;
	prevCarCharging: boolean | null;
	lastAlertAtMs: Record<string, number>;
	lastCarTipDateKey?: string;
	/** Seit wann der Adapter-Zustand nicht „ok“ ist (für die 10-Minuten-Verzögerung). */
	healthBadSinceMs?: number | null;
};

export type NotifyMessage = {
	kind: "daily" | "battery_low" | "car_started" | "car_finished" | "car_tip" | "alert";
	title: string;
	message: string;
	priority: -1 | 0 | 1;
	/** Mindestabstand-Schlüssel für Störungen. */
	alertKey?: string;
};

export const ALERT_MIN_SPACING_MS = 6 * 3_600_000;
/** Zustandsmeldung erst, wenn der Zustand so lange nicht „ok“ ist (z. B. Sonnen-Neustart ~1 Min. ignorieren). */
export const HEALTH_ALERT_DELAY_MS = 10 * 60_000;
export const BATTERY_LOW_REARM_MARGIN_PCT = 10;

export function emptyMemory(): NotifyMemory {
	return { lastDailyDateKey: "", batteryLowArmed: true, prevCarCharging: null, lastAlertAtMs: {} };
}

export function parseHm(value: string, fallbackMin: number): number {
	const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value ?? "");
	if (!m) return fallbackMin;
	const h = Number(m[1]);
	const min = Number(m[2]);
	if (h > 23 || min > 59) return fallbackMin;
	return h * 60 + min;
}

export function localClock(nowMs: number, timezone: string): { dateKey: string; minutes: number } {
	let tz = timezone || "Europe/Berlin";
	try {
		new Intl.DateTimeFormat("de-DE", { timeZone: tz });
	} catch {
		tz = "Europe/Berlin";
	}
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: tz,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(nowMs));
	const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "00";
	return {
		dateKey: `${get("year")}-${get("month")}-${get("day")}`,
		minutes: Number(get("hour")) * 60 + Number(get("minute")),
	};
}

export function inQuietHours(minutes: number, fromMin: number, toMin: number): boolean {
	if (fromMin === toMin) return false;
	if (fromMin < toMin) return minutes >= fromMin && minutes < toMin;
	return minutes >= fromMin || minutes < toMin;
}

const de = (n: number, digits = 1): string => n.toFixed(digits).replace(".", ",");

const eur = (n: number): string => `${n.toFixed(2).replace(".", ",")} €`;

function hmLocal(iso: string, tz: string): string {
	return new Date(iso).toLocaleTimeString("de-DE", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
}

/** Auto: was bis zum evcc-Ladelimit fehlt, Kosten im günstigsten Fenster, bis wann anstecken. */
export function buildCarNeedDe(s: NotifySnapshot, nowMs: number = Date.now()): string {
	const need = s.carRemainingKwh;
	if (need == null || !(need > 0.1) || s.carSocPct == null) return "";
	const tz = s.timezone || "Europe/Berlin";
	const lim = s.carLimitPct != null ? ` bis ${Math.round(s.carLimitPct)} % (evcc-Limit)` : "";
	const parts = [`Auto${lim}: noch ${de(need)} kWh.`];
	const a = s.carAdvice;
	if (a?.windowAvgCt != null) parts.push(`Im günstigsten Fenster (Ø ${de(a.windowAvgCt)} ct) ca. ${eur((need * a.windowAvgCt) / 100)}.`);
	// Anstecken-Hinweis nur, wenn Laden empfohlen ist und das Fenster noch kommt (Fall 14.12.:
	// „Laden nicht nötig“ und gleichzeitig „bis 02:15 anstecken“ um 07:30 Uhr).
	const startMs = a?.windowStartIso ? Date.parse(a.windowStartIso) : NaN;
	if (s.carConnected === false && a?.recommend === true && Number.isFinite(startMs) && startMs > nowMs) {
		const dayOf = (ms: number) => new Date(ms).toLocaleDateString("de-DE", { timeZone: tz });
		const when = dayOf(startMs) === dayOf(nowMs)
			? `heute ${hmLocal(a.windowStartIso!, tz)}`
			: `${new Date(startMs).toLocaleDateString("de-DE", { timeZone: tz, weekday: "short" })} ${hmLocal(a.windowStartIso!, tz)}`;
		parts.push(`Bitte bis ${when} Uhr anstecken.`);
	}
	return parts.join(" ");
}

function dayLabel(dateKey: string): string {
	const d = new Date(`${dateKey}T12:00:00.000Z`);
	return d.toLocaleDateString("de-DE", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit" });
}

function evLine(label: string, p: ReportEvPeriod): string {
	if (!(p.kwh > 0)) return `${label}: keine Ladung`;
	const cost = p.costEur != null ? ` · ${eur(p.costEur)}` : "";
	const avg = p.avgCt != null ? ` · Ø ${de(p.avgCt)} ct` : "";
	const pv = p.pvKwh > 0.05 ? ` (davon PV ${de(p.pvKwh)} kWh)` : "";
	return `${label}: ${de(p.kwh)} kWh${cost}${avg}${pv}`;
}

/** Statistik-Teil: Haus gestern und Autoladung gestern/Woche/Monat/Jahr. */
export function buildReportDe(r: StatisticsReport): string {
	const h = r.home;
	const out: string[] = [`Gestern (${dayLabel(r.yesterdayKey)})`];
	const kwhEur = (kwh: number | null, e: number | null): string =>
		`${de(kwh ?? 0)} kWh${e != null ? ` · ${eur(e)}` : ""}`;
	if (h.pvKwh != null) out.push(`PV vom Dach: ${de(h.pvKwh)} kWh`);
	if (h.houseKwh != null) out.push(`Hausverbrauch: ${de(h.houseKwh)} kWh`);
	if (h.gridImportKwh != null) out.push(`Netzbezug: ${kwhEur(h.gridImportKwh, h.gridImportEur)}`);
	if (h.gridExportKwh != null) out.push(`Einspeisung: ${kwhEur(h.gridExportKwh, h.feedInEur)}`);
	const pct: string[] = [];
	if (h.selfConsumptionPct != null) pct.push(`Eigenverbrauch ${Math.round(h.selfConsumptionPct)} %`);
	if (h.autonomyPct != null) pct.push(`Autarkie ${Math.round(h.autonomyPct)} %`);
	if (pct.length) out.push(pct.join(" · "));
	const monthName = new Date(`${r.ev.month.fromKey}T12:00:00.000Z`).toLocaleDateString("de-DE", { timeZone: "UTC", month: "long" });
	out.push(
		"",
		"Autoladung",
		evLine("Gestern", r.ev.yesterday),
		evLine(`Woche ab ${dayLabel(r.ev.week.fromKey)}`, r.ev.week),
		evLine(`Monat ${monthName}`, r.ev.month),
		evLine(`Jahr ${r.ev.year.fromKey.slice(0, 4)}`, r.ev.year),
	);
	return out.join("\n");
}

export function buildDailyMessage(s: NotifySnapshot, nowMs: number = Date.now()): NotifyMessage {
	const sections: string[] = [];
	if (s.plainTextDe && s.plainTextDe.trim()) {
		const price = s.priceNowCt !== null ? `\nStrompreis jetzt: ${de(s.priceNowCt)} ct/kWh.` : "";
		sections.push(`${s.plainTextDe.trim()}${price}`);
	} else {
		const lines: string[] = [];
		const pv: string[] = [];
		if (s.pvTodayKwh !== null) pv.push(`heute ${de(s.pvTodayKwh)} kWh`);
		if (s.pvTomorrowKwh !== null) pv.push(`morgen ${de(s.pvTomorrowKwh)} kWh`);
		lines.push(pv.length ? `Sonne: ${pv.join(", ")} erwartet.` : "Sonne: noch keine Prognose.");
		if (s.batterySocPct !== null) lines.push(`Batterie: ${Math.round(s.batterySocPct)} %.`);
		if (s.priceNowCt !== null) lines.push(`Strompreis jetzt: ${de(s.priceNowCt)} ct/kWh.`);
		if (s.carConnected) {
			const soc = s.carSocPct !== null ? `${Math.round(s.carSocPct)} %` : "Stand unbekannt";
			const lim = s.carLimitPct !== null ? `, Ziel ${Math.round(s.carLimitPct)} %` : "";
			lines.push(`Auto: angesteckt, ${soc}${lim}.`);
		}
		sections.push(lines.join("\n"));
	}
	const car = buildCarNeedDe(s, nowMs);
	if (car) sections.push(car);
	if (s.report) sections.push(buildReportDe(s.report));
	return { kind: "daily", title: "EMS · Tagesbericht", message: sections.join("\n\n"), priority: 0 };
}

export type EvaluateResult = { messages: NotifyMessage[]; memory: NotifyMemory };

export function evaluateNotifications(
	snap: NotifySnapshot,
	cfg: NotifyConfig,
	memoryIn: NotifyMemory,
	nowMs: number,
): EvaluateResult {
	const memory: NotifyMemory = { ...memoryIn, lastAlertAtMs: { ...memoryIn.lastAlertAtMs } };
	const messages: NotifyMessage[] = [];
	if (!cfg.enabled) {
		memory.prevCarCharging = snap.carCharging;
		return { messages, memory };
	}
	const clock = localClock(nowMs, cfg.timezone);
	const quiet = cfg.quietEnabled && inQuietHours(clock.minutes, parseHm(cfg.quietFrom, 22 * 60), parseHm(cfg.quietTo, 7 * 60));

	// Tagesausblick: genau einmal pro Tag, nach der gewählten Uhrzeit. Die Uhrzeit ist eine bewusste Wahl und gilt auch in Ruhezeiten.
	if (cfg.dailyEnabled && memory.lastDailyDateKey !== clock.dateKey && clock.minutes >= parseHm(cfg.dailyTime, 7 * 60 + 30)) {
		messages.push(buildDailyMessage({ ...snap, timezone: snap.timezone ?? cfg.timezone }, nowMs));
		memory.lastDailyDateKey = clock.dateKey;
	}

	// Anstecken-Tipp: einmal täglich ab der gewählten Uhrzeit, nur wenn Laden sinnvoll ist.
	if (
		cfg.carTipEnabled !== false &&
		snap.carAdvice?.recommend === true &&
		snap.carAdvice.textDe &&
		snap.carConnected !== true &&
		(memory.lastCarTipDateKey ?? "") !== clock.dateKey &&
		clock.minutes >= parseHm(cfg.carTipTime ?? "18:00", 18 * 60) &&
		!quiet
	) {
		messages.push({ kind: "car_tip", title: "EMS · Auto anstecken?", message: snap.carAdvice.textDe, priority: 0 });
		memory.lastCarTipDateKey = clock.dateKey;
	}

	// Batterie niedrig: einmal melden, erst wieder scharf, wenn die Batterie sich erholt hat.
	if (cfg.batteryLowEnabled && snap.batterySocPct !== null) {
		const limit = cfg.batteryLowPct;
		if (snap.batterySocPct >= limit + BATTERY_LOW_REARM_MARGIN_PCT) {
			memory.batteryLowArmed = true;
		} else if (snap.batterySocPct <= limit && memory.batteryLowArmed && !quiet) {
			messages.push({
				kind: "battery_low",
				title: "EMS · Batterie fast leer",
				message: snap.batteryMinSocPct != null && snap.batterySocPct > snap.batteryMinSocPct + 1
					? `Die Batterie ist bei ${Math.round(snap.batterySocPct)} % (Warnschwelle ${Math.round(limit)} %). Sie entlädt noch bis ${Math.round(snap.batteryMinSocPct)} %, danach kommt der Haus-Strom aus dem Netz.`
					: `Die Batterie ist bei ${Math.round(snap.batterySocPct)} % (Grenze ${Math.round(limit)} %). Der Haus-Strom kommt jetzt aus dem Netz.`,
				priority: 0,
			});
			memory.batteryLowArmed = false;
		}
	}

	// Auto: nur echte Wechsel melden, nicht den Zustand beim Start.
	if (cfg.carEnabled && snap.carCharging !== null) {
		const prev = memory.prevCarCharging;
		if (prev !== null && !quiet) {
			const soc = snap.carSocPct !== null ? ` Stand: ${Math.round(snap.carSocPct)} %.` : "";
			if (!prev && snap.carCharging) {
				messages.push({ kind: "car_started", title: "EMS · Auto lädt", message: `Die Ladung hat begonnen.${soc}`, priority: -1 });
			} else if (prev && !snap.carCharging) {
				const lim = snap.carLimitPct !== null ? ` Ziel: ${Math.round(snap.carLimitPct)} %.` : "";
				messages.push({ kind: "car_finished", title: "EMS · Autoladung beendet", message: `Die Ladung ist beendet.${soc}${lim}`, priority: -1 });
			}
		}
		if (!quiet || prev === null) memory.prevCarCharging = snap.carCharging;
	}

	// Störungen: dürfen auch in Ruhezeiten kommen, aber nicht öfter als alle 6 Stunden pro Ursache.
	if (cfg.alertsEnabled) {
		const alerts: { key: string; text: string }[] = [];
		if (snap.wallboxFaultActive) {
			alerts.push({ key: "wallbox_fault", text: `Wallbox-Störung: ${snap.wallboxFaultReasonDe || "Ursache unbekannt."}` });
		}
		const h = (snap.health || "").toLowerCase();
		if (h && !["ok", "healthy", "initializing", "starting", ""].includes(h)) {
			const since = memory.healthBadSinceMs ?? nowMs;
			memory.healthBadSinceMs = since;
			if (nowMs - since >= HEALTH_ALERT_DELAY_MS) {
				const mins = Math.round((nowMs - since) / 60_000);
				const detail = snap.healthDetailDe ? ` ${snap.healthDetailDe}` : "";
				alerts.push({
					key: "health",
					text: `Der Adapter meldet seit ${mins} Minuten den Zustand „${snap.health}".${detail}`,
				});
			}
		} else {
			memory.healthBadSinceMs = null;
		}
		for (const a of alerts) {
			const last = memory.lastAlertAtMs[a.key] ?? 0;
			if (nowMs - last >= ALERT_MIN_SPACING_MS) {
				messages.push({ kind: "alert", title: "EMS · Störung", message: a.text, priority: 1, alertKey: a.key });
				memory.lastAlertAtMs[a.key] = nowMs;
			}
		}
	}
	return { messages, memory };
}
