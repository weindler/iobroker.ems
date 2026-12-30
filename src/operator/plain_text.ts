/**
 * „Plan in Klartext“ und Anstecken-Tipp fürs Auto — reine Funktionen ohne I/O.
 *
 * Der Text entsteht nur aus festen Satzbausteinen und echten Plan-Zahlen; es wird nichts geraten.
 * Fehlt ein Wert, fällt der zugehörige Satz weg.
 */

export interface PriceSlot {
	startMs: number;
	importCt: number;
}

export interface CheapestWindow {
	startMs: number;
	endMs: number;
	avgCt: number;
}

export function slotLengthMs(slots: PriceSlot[]): number {
	const s = [...slots].sort((a, b) => a.startMs - b.startMs);
	for (let i = 1; i < s.length; i++) {
		const d = s[i]!.startMs - s[i - 1]!.startMs;
		if (d > 0) return d;
	}
	return 3_600_000;
}

/** Günstigstes zusammenhängendes Fenster der Länge windowMs zwischen fromMs und untilMs. */
export function cheapestWindow(slots: PriceSlot[], fromMs: number, untilMs: number, windowMs: number): CheapestWindow | null {
	const len = slotLengthMs(slots);
	const inRange = [...slots]
		.filter((s) => Number.isFinite(s.importCt) && s.startMs + len > fromMs && s.startMs < untilMs)
		.sort((a, b) => a.startMs - b.startMs);
	const n = Math.max(1, Math.round(windowMs / len));
	let best: CheapestWindow | null = null;
	for (let i = 0; i + n <= inRange.length; i++) {
		const win = inRange.slice(i, i + n);
		// nur lückenlose Fenster
		if (win[n - 1]!.startMs - win[0]!.startMs !== (n - 1) * len) continue;
		if (win[n - 1]!.startMs + len > untilMs) continue;
		const avg = win.reduce((a, s) => a + s.importCt, 0) / n;
		if (!best || avg < best.avgCt - 1e-9) {
			best = { startMs: win[0]!.startMs, endMs: win[n - 1]!.startMs + len, avgCt: avg };
		}
	}
	return best;
}

export function averagePriceCt(slots: PriceSlot[], fromMs: number, untilMs: number): number | null {
	const len = slotLengthMs(slots);
	const r = slots.filter((s) => Number.isFinite(s.importCt) && s.startMs + len > fromMs && s.startMs < untilMs);
	if (r.length === 0) return null;
	return r.reduce((a, s) => a + s.importCt, 0) / r.length;
}

function localParts(ms: number, tz: string): { weekday: number; dateKey: string; minutes: number } {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: tz,
		weekday: "short",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(ms));
	const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
	const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
	return {
		weekday: wd,
		dateKey: `${get("year")}-${get("month")}-${get("day")}`,
		minutes: Number(get("hour")) * 60 + Number(get("minute")),
	};
}

/** Arbeitstag = Montag bis Freitag, kein Urlaub, kein Feiertag. Unbekannte Kalenderwerte zählen als „nein“. */
export function isWorkday(input: { weekday: number; vacation: boolean | null; holiday: boolean | null }): boolean {
	if (input.weekday < 1 || input.weekday > 5) return false;
	return input.vacation !== true && input.holiday !== true;
}

/** Zeitpunkt (ms) für eine lokale Uhrzeit (Minuten seit Mitternacht) am Tag von refMs + dayOffset. */
export function localTimeMs(refMs: number, dayOffset: number, minutesOfDay: number, tz: string): number {
	const base = Math.floor((refMs + dayOffset * 86_400_000) / 60_000) * 60_000;
	let t = base - localParts(base, tz).minutes * 60_000 + minutesOfDay * 60_000;
	// Sommerzeit-Wechsel: einmal nachkorrigieren.
	const p = localParts(t, tz);
	t += (minutesOfDay - p.minutes) * 60_000;
	return t;
}

export interface CarAdviceInput {
	nowMs: number;
	timezone: string;
	carSocPct: number | null;
	carConnected: boolean | null;
	carCharging: boolean | null;
	slots: PriceSlot[];
	/** Arbeitstag heute / morgen (bereits ausgewertet). */
	workdayToday: boolean;
	workdayTomorrow: boolean;
	/** Abfahrt an Arbeitstagen (Minuten seit Mitternacht), z. B. 05:45 → 345. */
	departureMin: number;
	/** Auto soll so lange vor Abfahrt fertig sein (Minuten). */
	bufferMin: number;
	/** Unter diesem Ladestand immer erinnern (%). */
	remindBelowPct: number;
	/** Darüber nur, wenn das Fenster so viel günstiger als der Durchschnitt ist (ct/kWh). */
	minSpreadCt: number;
	/** Länge des Ladefensters (Minuten). */
	windowMin: number;
}

export interface CarAdvice {
	/** true = Hinweis „jetzt anstecken“ sinnvoll. */
	recommend: boolean;
	window: CheapestWindow | null;
	avgCt: number | null;
	deadlineMs: number | null;
	textDe: string;
}

function hm(ms: number, tz: string): string {
	return new Date(ms).toLocaleTimeString("de-DE", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
}
function dayHm(ms: number, nowMs: number, tz: string): string {
	const d = localParts(ms, tz).dateKey;
	const today = localParts(nowMs, tz).dateKey;
	const tomorrow = localParts(nowMs + 86_400_000, tz).dateKey;
	const prefix = d === today ? "heute " : d === tomorrow ? "morgen " : `${new Date(ms).toLocaleDateString("de-DE", { timeZone: tz, weekday: "short" })} `;
	return `${prefix}${hm(ms, tz)}`;
}
const de1 = (n: number): string => n.toFixed(1).replace(".", ",");

export function buildCarAdvice(input: CarAdviceInput): CarAdvice {
	const tz = input.timezone || "Europe/Berlin";
	const none = (textDe: string): CarAdvice => ({ recommend: false, window: null, avgCt: null, deadlineMs: null, textDe });
	if (input.carSocPct == null) return none("");
	const soc = Math.round(input.carSocPct);
	if (input.carCharging === true) return none(`Das Auto lädt gerade (${soc} %).`);

	// Frist: nächste Abfahrt an einem Arbeitstag, sonst 24 Stunden.
	const readyMin = Math.max(0, input.departureMin - input.bufferMin);
	let deadlineMs: number | null = null;
	const todayReady = localTimeMs(input.nowMs, 0, readyMin, tz);
	if (input.workdayToday && todayReady > input.nowMs) deadlineMs = todayReady;
	else if (input.workdayTomorrow) deadlineMs = localTimeMs(input.nowMs, 1, readyMin, tz);
	const untilMs = deadlineMs ?? input.nowMs + 24 * 3_600_000;

	const win = cheapestWindow(input.slots, input.nowMs, untilMs, input.windowMin * 60_000);
	const avg = averagePriceCt(input.slots, input.nowMs, untilMs);
	if (!win || avg == null) {
		return { ...none(`Auto bei ${soc} %. Für die nächsten Stunden liegen noch keine Strompreise vor.`), deadlineMs };
	}
	const spread = avg - win.avgCt;
	const low = soc < input.remindBelowPct;
	const recommend = low || spread >= input.minSpreadCt;
	const winTxt = `${dayHm(win.startMs, input.nowMs, tz)}–${hm(win.endMs, tz)} Uhr (Ø ${de1(win.avgCt)} ct/kWh)`;
	let textDe: string;
	if (input.carConnected === true) {
		textDe = `Das Auto ist angesteckt (${soc} %). Günstigstes Ladefenster: ${winTxt}.`;
	} else if (recommend) {
		textDe = low
			? `Auto bei ${soc} % — bitte laden. Günstigstes Fenster: ${winTxt}.`
			: `Auto bei ${soc} %. Günstig laden: ${winTxt}, ${de1(spread)} ct unter dem Schnitt.`;
	} else {
		textDe = `Auto bei ${soc} % — Laden nicht nötig, der Preisvorteil ist klein (${de1(spread)} ct).`;
	}
	if (deadlineMs != null && (input.carConnected === true || recommend)) {
		textDe += ` Fertig bis ${dayHm(deadlineMs, input.nowMs, tz)} Uhr (Arbeitstag).`;
	}
	return { recommend: recommend && input.carConnected !== true, window: win, avgCt: avg, deadlineMs, textDe };
}

export interface PlainTextInput {
	nowMs: number;
	timezone: string;
	batterySocPct: number | null;
	batteryEndSocPct: number | null;
	/** PV heute wie in der VIS: bisher erzeugt + noch erwarteter Rest (mit Tageskorrektur). */
	pvTodayKwh: number | null;
	/** Bisher heute erzeugt (kWh). */
	pvActualKwh?: number | null;
	/** Preisbrücke (Netzladen) aus dem Tagesplan. */
	gridCharge: {
		usable: boolean;
		energyKwh: number;
		targetSocPct: number | null;
		startIso: string | null;
		endIso: string | null;
		reasonDe: string;
		/** Halten (Entladung aussetzen) ab diesem Zeitpunkt. */
		holdStartIso?: string | null;
		/** Halten (Entladung aussetzen) bis zu diesem Zeitpunkt. */
		holdEndIso?: string | null;
		/** Pflege-Volladung vorgezogen, weil der Strom besonders günstig ist. */
		topOffFull?: { priceCt: number; effectiveCt: number; laterMedianCt: number } | null;
		/** Geschätzter Vorteil gegenüber reinem Eigenverbrauch (ct). */
		benefitCt?: number | null;
	} | null;
	/** Batterie wird gerade gehalten (Steuerung meldet „hold“). */
	holdingNow?: boolean;
	/** Steuerung: Schreibweg und Modus. */
	controlPath: string;
	executionMode: string;
	carText: string;
}

/** 3–5 kurze Sätze: Sonne, Batterie, Netzladen, Auto, Betriebsart. */
export function buildPlainTextDe(input: PlainTextInput): string {
	const tz = input.timezone || "Europe/Berlin";
	const s: string[] = [];
	const bat: string[] = [];
	if (input.batterySocPct != null) bat.push(`Die Batterie steht bei ${Math.round(input.batterySocPct)} %`);
	if (input.batteryEndSocPct != null) bat.push(`zum Tagesende voraussichtlich ${Math.round(input.batteryEndSocPct)} %`);
	if (input.pvTodayKwh != null) {
		const act = input.pvActualKwh;
		s.push(
			act != null && act > 0.05 && act < input.pvTodayKwh
				? `Heute ${de1(input.pvTodayKwh)} kWh Sonne erwartet, davon ${de1(act)} kWh schon erzeugt.`
				: `Heute ${de1(input.pvTodayKwh)} kWh Sonne erwartet.`,
		);
	}
	if (bat.length) s.push(`${bat.join(", ")}.`);
	const g = input.gridCharge;
	if (g) {
		if (g.usable && g.energyKwh > 0.05) {
			const a = g.startIso ? dayHm(Date.parse(g.startIso), input.nowMs, tz) : null;
			const b = g.endIso ? hm(Date.parse(g.endIso), tz) : null;
			const when = `${de1(g.energyKwh)} kWh${a && b ? ` ${a}–${b} Uhr` : ""}`;
			const t = g.topOffFull;
			s.push(
				t
					? `Pflege-Volladung vorgezogen: Netzladen ${when} auf 100 %, weil der Strom dann besonders günstig ist (Ø ${de1(t.priceCt)} ct, mit Verlusten und Verschleiß ${de1(t.effectiveCt)} ct, danach im Mittel ${de1(t.laterMedianCt)} ct).`
					: `Netzladen geplant: ${when}${g.targetSocPct != null ? ` bis ${Math.round(g.targetSocPct)} %` : ""}, weil der Strom später teurer ist.`,
			);
		} else if (g.usable) {
			s.push("Kein Netzladen nötig.");
		} else {
			s.push("Kein Netzladen geplant — der Preisvorteil reicht nach Verlusten und Verschleiß nicht.");
		}
	}
	const holdEnd = g?.usable && g.holdEndIso ? Date.parse(g.holdEndIso) : NaN;
	const holdStart = g?.usable && g.holdStartIso ? Date.parse(g.holdStartIso) : NaN;
	if (Number.isFinite(holdEnd) && holdEnd > input.nowMs) {
		const endTxt = dayHm(holdEnd, input.nowMs, tz);
		if (Number.isFinite(holdStart) && holdStart > input.nowMs) {
			// Halten liegt noch in der Zukunft: jetzt läuft die Batterie normal.
			s.push(
				`Von ${dayHm(holdStart, input.nowMs, tz)} bis ${endTxt} Uhr wird die Batterie gehalten, damit die Energie für teurere Stunden bleibt. Bis dahin versorgt sie das Haus normal.`,
			);
		} else if (input.holdingNow === false) {
			// Plan sagt Halten, die Steuerung hält aber (noch) nicht — nichts Falsches behaupten.
			s.push(`Laut Plan soll die Batterie bis ${endTxt} Uhr gehalten werden.`);
		} else {
			s.push(
				`Die Batterie wird bis ${endTxt} Uhr gehalten: Sie entlädt nicht, damit die Energie für teurere Stunden bleibt. Sonnenstrom lädt weiter.`,
			);
		}
	} else if (input.holdingNow) {
		s.push("Die Batterie wird gerade gehalten: Sie entlädt nicht, Sonnenstrom lädt weiter.");
	}
	if (g?.usable && g.benefitCt != null && g.benefitCt >= 1) {
		s.push(`Ersparnis durch diesen Plan gegenüber normalem Eigenverbrauch: rund ${g.benefitCt >= 100 ? `${(g.benefitCt / 100).toFixed(2).replace(".", ",")} €` : `${Math.round(g.benefitCt)} ct`}.`);
	}
	if (input.carText) s.push(input.carText);
	const mode = (input.executionMode || "").toLowerCase();
	if (mode === "dryrun") s.push("Hinweis: EMS läuft im Trockenlauf und rechnet nur, es schaltet nichts.");
	else if (mode === "off") s.push("Hinweis: EMS ist ausgeschaltet.");
	return s.join(" ");
}
