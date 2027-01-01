/**
 * Zweite PV-Rohquelle (Standard: BrightSky `solar_estimate`) neben dem Hauptforecast (z. B. Solcast
 * über pvforecast). Zwei Aufgaben, beide ohne Geräte-Writes:
 *
 * 1. Vergleich: Die Alt-Quelle wird einmal pro Tag zur Freeze-Zeit eingefroren und in
 *    pv_bias_daily_v1.json neben Hauptforecast und Ist abgelegt → Trefferquote je Quelle.
 * 2. Guard: Liegt der korrigierte Hauptforecast deutlich über der Alt-Quelle und ist das
 *    Bias-Modell schwach belegt, rechnet die Planung mit dem niedrigeren Wert (Reserve-sicher).
 */

import type { PvBiasDailyPersist } from "./daily_persist";

export const DEFAULT_ALT_TODAY_STATE = "brightsky.0.daily.00.solar_estimate";
export const DEFAULT_ALT_TOMORROW_STATE = "brightsky.0.daily.01.solar_estimate";

/** Guard greift ab diesem Verhältnis korrigierter Hauptforecast / Alt-Quelle. */
export const ALT_GUARD_RATIO = 1.25;
/**
 * Guard senkt höchstens auf diesen Anteil des Hauptforecasts ab. Liegt die Zweitquelle noch tiefer,
 * gilt sie als Ausreißer (Fall 14.12.: BrightSky 0,146 kWh, Hauptforecast 1,83 kWh, Ist 1,74 kWh).
 */
export const ALT_GUARD_MIN_FACTOR = 0.5;
/** Modell gilt als schwach belegt unterhalb dieser Confidence oder bei weniger gültigen 14d-Tagen. */
export const ALT_GUARD_WEAK_CONFIDENCE_PCT = 60;
export const ALT_GUARD_WEAK_SAMPLE_DAYS_14D = 5;
/** Anzahl Tage im Vergleichs-JSON. */
export const ALT_COMPARE_MAX_DAYS = 21;

export type AltSourceConfig = {
	todayStateId: string;
	tomorrowStateId: string;
	guardEnabled: boolean;
};

function strField(c: Record<string, unknown>, key: string): string {
	const v = c[key];
	return typeof v === "string" ? v.trim() : "";
}

export function altSourceConfigFromAdapter(config: unknown): AltSourceConfig {
	const c = config && typeof config === "object" ? (config as Record<string, unknown>) : {};
	const g = c.learning_pv_alt_guard_enabled;
	const guardEnabled = typeof g === "boolean" ? g : typeof g === "string" ? !["false", "0", "off"].includes(g.trim().toLowerCase()) : true;
	return {
		todayStateId: strField(c, "learning_pv_alt_today_state") || DEFAULT_ALT_TODAY_STATE,
		tomorrowStateId: strField(c, "learning_pv_alt_tomorrow_state") || DEFAULT_ALT_TOMORROW_STATE,
		guardEnabled,
	};
}

/**
 * Alt-Quelle für "heute" im Guard: nur der zur Freeze-Zeit eingefrorene Wert. Der Live-Tageswert
 * (z. B. BrightSky daily.00) schrumpft im Tagesverlauf auf den Rest des Tages und ist ungeeignet.
 */
export function altTodayForGuard(persist: PvBiasDailyPersist | null, dateKey: string): number | null {
	const v = persist?.days?.[dateKey]?.altForecastKwh;
	return v !== undefined && v !== null && Number.isFinite(v) && v > 0 ? v : null;
}

export type AltGuardInput = {
	correctedTodayKwh: number | null;
	correctedTomorrowKwh: number | null;
	altTodayKwh: number | null;
	altTomorrowKwh: number | null;
	confidencePct: number;
	sampleDays14d: number;
};

export type AltGuardResult = {
	correctedTodayKwh: number | null;
	correctedTomorrowKwh: number | null;
	guardToday: boolean;
	guardTomorrow: boolean;
	reasonDe: string;
};

function validPos(n: number | null): n is number {
	return n !== null && Number.isFinite(n) && n > 0;
}

export function modelIsWeak(confidencePct: number, sampleDays14d: number): boolean {
	return confidencePct < ALT_GUARD_WEAK_CONFIDENCE_PCT || sampleDays14d < ALT_GUARD_WEAK_SAMPLE_DAYS_14D;
}

function guardOne(corrected: number | null, alt: number | null, weak: boolean): { value: number | null; active: boolean } {
	if (!weak || !validPos(corrected) || !validPos(alt)) return { value: corrected, active: false };
	if (corrected > alt * ALT_GUARD_RATIO) {
		const floored = Math.max(alt, corrected * ALT_GUARD_MIN_FACTOR);
		return { value: Math.round(floored * 1000) / 1000, active: true };
	}
	return { value: corrected, active: false };
}

export function applyAltSourceGuard(input: AltGuardInput): AltGuardResult {
	const weak = modelIsWeak(input.confidencePct, input.sampleDays14d);
	const t = guardOne(input.correctedTodayKwh, input.altTodayKwh, weak);
	const m = guardOne(input.correctedTomorrowKwh, input.altTomorrowKwh, weak);
	let reasonDe = "Kein Guard nötig.";
	if (t.active || m.active) {
		const parts: string[] = [];
		if (t.active) parts.push(`heute ${input.correctedTodayKwh} → ${t.value} kWh`);
		if (m.active) parts.push(`morgen ${input.correctedTomorrowKwh} → ${m.value} kWh`);
		reasonDe = `Zweitquelle deutlich niedriger, Bias-Modell schwach belegt: ${parts.join(", ")} (niedrigerer Wert, höchstens auf die Hälfte abgesenkt).`;
	} else if (!weak) {
		reasonDe = "Bias-Modell ausreichend belegt — Guard aus.";
	}
	return {
		correctedTodayKwh: t.value,
		correctedTomorrowKwh: m.value,
		guardToday: t.active,
		guardTomorrow: m.active,
		reasonDe,
	};
}

export type SourceCompareDay = {
	date: string;
	main: number | null;
	alt: number | null;
	actual: number | null;
};

export type SourceCompareSummary = {
	days: SourceCompareDay[];
	pairedDays: number;
	mainMapePct: number | null;
	altMapePct: number | null;
	mainBiasPct: number | null;
	altBiasPct: number | null;
};

export function buildSourceCompare(persist: PvBiasDailyPersist | null, maxDays = ALT_COMPARE_MAX_DAYS): SourceCompareSummary {
	const rows = Object.values(persist?.days ?? {})
		.sort((a, b) => a.date.localeCompare(b.date))
		.slice(-maxDays)
		.map((r) => ({
			date: r.date,
			main: r.forecastKwh ?? null,
			alt: r.altForecastKwh ?? null,
			actual: r.actualKwh ?? null,
		}));
	const paired = rows.filter((r) => validPos(r.main) && validPos(r.alt) && validPos(r.actual));
	const stat = (pick: (r: SourceCompareDay) => number | null) => {
		if (!paired.length) return { mape: null, bias: null };
		let ape = 0;
		let sumF = 0;
		let sumA = 0;
		for (const r of paired) {
			const f = pick(r) as number;
			const a = r.actual as number;
			ape += Math.abs(f - a) / a;
			sumF += f;
			sumA += a;
		}
		return {
			mape: Math.round((ape / paired.length) * 1000) / 10,
			// Bias = Forecast gegen Ist (positiv = Forecast zu hoch)
			bias: Math.round(((sumF - sumA) / sumA) * 1000) / 10,
		};
	};
	const m = stat((r) => r.main);
	const a = stat((r) => r.alt);
	return {
		days: rows,
		pairedDays: paired.length,
		mainMapePct: m.mape,
		altMapePct: a.mape,
		mainBiasPct: m.bias,
		altBiasPct: a.bias,
	};
}

/** Mindestzahl gemeinsamer Tage, ab der beide Quellen nach ihrem Fehler gemischt werden. */
export const BLEND_MIN_PAIRED_DAYS = 7;

export type BlendInput = {
	correctedMainKwh: number | null;
	altKwh: number | null;
	compare: Pick<SourceCompareSummary, "pairedDays" | "mainMapePct" | "altMapePct" | "altBiasPct">;
};

export type BlendResult = { valueKwh: number | null; active: boolean; weightAlt: number; reasonDe: string };

/**
 * Hauptquelle (bias-korrigiert) und Zweitquelle (um ihren eigenen gemessenen Fehler korrigiert) nach dem
 * mittleren Fehler der letzten Wochen mischen: Die Quelle, die zuletzt genauer war, zählt mehr.
 * Ersetzt die frühere „Bremse“, die bei schwachem Modell immer den niedrigeren Wert nahm — bei dir lagen
 * beide Quellen meist zu niedrig, die Bremse drückte die Planung zusätzlich nach unten (1.1.2027: 7,9 → 6,2, Ist 13).
 */
export function blendSources(input: BlendInput): BlendResult {
	const { correctedMainKwh: main, altKwh: alt, compare: c } = input;
	if (!validPos(main)) return { valueKwh: main, active: false, weightAlt: 0, reasonDe: "Keine Hauptprognose." };
	if (!validPos(alt) || c.pairedDays < BLEND_MIN_PAIRED_DAYS || c.mainMapePct === null || c.altMapePct === null) {
		return { valueKwh: main, active: false, weightAlt: 0, reasonDe: `Zu wenig Vergleichstage (${c.pairedDays}) — nur Hauptquelle.` };
	}
	const bias = Math.max(-60, Math.min(150, c.altBiasPct ?? 0));
	const altCorr = alt / (1 + bias / 100);
	const em = Math.max(5, c.mainMapePct);
	const ea = Math.max(5, c.altMapePct);
	// Gewicht ~ 1/Fehler²: deutlich genauere Quelle dominiert, gleich gute werden halbiert.
	const wA = (1 / (ea * ea)) / (1 / (em * em) + 1 / (ea * ea));
	const v = Math.round(((1 - wA) * main + wA * altCorr) * 1000) / 1000;
	return {
		valueKwh: v,
		active: true,
		weightAlt: Math.round(wA * 100) / 100,
		reasonDe: `Gemischt nach Fehler der letzten ${c.pairedDays} Tage (Haupt ${em} %, Zweit ${ea} %): ${main.toFixed(2)} und ${altCorr.toFixed(2)} kWh → ${v.toFixed(2)} kWh.`,
	};
}

/** Anzeigename einer Prognosequelle aus ihrer State-ID (für den VIS-Text). */
export function pvSourceLabel(stateId: string | null | undefined, fallback: string): string {
	const id = (stateId ?? "").toLowerCase();
	if (id.includes("brightsky")) return "Bright Sky";
	if (id.includes("solcast")) return "Solcast";
	if (id.includes("pvforecast")) return "Solcast";
	if (id.includes("forecastsolar") || id.includes("forecast_solar")) return "Forecast.Solar";
	return fallback;
}

/** Kurzer Klartext für die Betriebsseite. */
export function pvBlendStatusDe(args: {
	todayKwh: number | null;
	tomorrowKwh: number | null;
	weightAlt: number;
	pairedDays: number;
	mainLabel: string;
	altLabel: string;
}): string {
	const f = (v: number | null) => (v === null ? "—" : v.toFixed(1).replace(".", ","));
	const wa = Math.round(args.weightAlt * 100);
	return `Wetterdienste gemischt (${args.mainLabel} ${100 - wa} %, ${args.altLabel} ${wa} %, nach ihrem Fehler der letzten ${args.pairedDays} Tage): heute ${f(args.todayKwh)} kWh, morgen ${f(args.tomorrowKwh)} kWh. Tagsüber wird „heute“ mit der Messung nachkorrigiert.`;
}
