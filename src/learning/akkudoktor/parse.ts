/**
 * Akkudoktor-Strompreisprognose (tools.akkudoktor.net/strompreis): Börsenpreis DE-LU in ct/kWh netto,
 * Stundenmittel, mit Unsicherheitsband. Zwei frei abrufbare Dateien:
 * - forecast.json: { issued, published_until, known: [[t, ct]], forecast: [[t, p, q05, q10, q25, q75, q90, q95, median]] }
 * - review.json:   { days: [{ date, actual: [24], runs: [{ lead, p: [24], lo, hi }] }] } — Archiv Prognose gegen echt.
 */

export const AKK_FORECAST_URL = "https://tools.akkudoktor.net/strompreis/forecast.json";
export const AKK_REVIEW_URL = "https://tools.akkudoktor.net/strompreis/review.json";

export type AkkHour = {
	startMs: number;
	/** Mittlere Prognose (ct/kWh netto Börse). */
	p: number;
	/** 10-%- und 90-%-Grenze (80-%-Band), falls vorhanden. */
	lo: number | null;
	hi: number | null;
};

export type AkkForecast = {
	issuedMs: number;
	publishedUntilMs: number | null;
	/** Bereits veröffentlichte Börsenpreise (ct/kWh netto) je Stunde. */
	known: Array<[number, number]>;
	hours: AkkHour[];
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseAkkForecast(raw: unknown): AkkForecast | null {
	if (!raw || typeof raw !== "object") return null;
	const d = raw as Record<string, unknown>;
	const issuedMs = num(d.issued);
	if (issuedMs === null || !Array.isArray(d.forecast) || !Array.isArray(d.known)) return null;
	const known: Array<[number, number]> = [];
	for (const k of d.known) {
		if (!Array.isArray(k)) continue;
		const t = num(k[0]);
		const ct = num(k[1]);
		if (t !== null && ct !== null) known.push([t, ct]);
	}
	const hours: AkkHour[] = [];
	for (const f of d.forecast) {
		if (!Array.isArray(f)) continue;
		const t = num(f[0]);
		const p = num(f[1]);
		if (t === null || p === null) continue;
		hours.push({ startMs: t, p, lo: num(f[3]), hi: num(f[6]) });
	}
	hours.sort((a, b) => a.startMs - b.startMs);
	if (hours.length === 0) return null;
	return { issuedMs, publishedUntilMs: num(d.published_until), known, hours };
}

export type AkkAccuracy = {
	/** Verglichene Tage (Vorlauf 1 Tag, letzte 14 Tage). */
	days: number;
	/** Mittlerer absoluter Fehler, brutto (× MwSt) ct/kWh. */
	maeCt: number | null;
	/** Mittlere Abweichung (+ = zu hoch), brutto ct/kWh. */
	biasCt: number | null;
	/** Mittlere Spannweite Prognose / echt je Tag, brutto ct/kWh. */
	forecastSpreadCt: number | null;
	actualSpreadCt: number | null;
};

/**
 * Genauigkeit aus dem Archiv. „lead 2“ bei Akkudoktor = Modelltag zwei Tage vor dem Zieltag, also am Vortag
 * abrufbar — entspricht Vorlauf 1 Tag bei Energyforecast.
 */
export function akkAccuracyFromReview(raw: unknown, vatFactor: number, lastDays = 14, lead = 2): AkkAccuracy {
	const empty: AkkAccuracy = { days: 0, maeCt: null, biasCt: null, forecastSpreadCt: null, actualSpreadCt: null };
	if (!raw || typeof raw !== "object" || !Array.isArray((raw as { days?: unknown }).days)) return empty;
	const days = (raw as { days: unknown[] }).days.slice(-lastDays);
	let n = 0, abs = 0, bias = 0, nDays = 0, spF = 0, spA = 0;
	for (const day of days) {
		if (!day || typeof day !== "object") continue;
		const actual = (day as { actual?: unknown }).actual;
		const runs = (day as { runs?: unknown }).runs;
		if (!Array.isArray(actual) || !Array.isArray(runs)) continue;
		const run = runs.find((r) => r && typeof r === "object" && (r as { lead?: unknown }).lead === lead) as { p?: unknown } | undefined;
		if (!run || !Array.isArray(run.p)) continue;
		const pairs: Array<[number, number]> = [];
		for (let h = 0; h < Math.min(actual.length, run.p.length); h++) {
			const a = num(actual[h]);
			const p = num(run.p[h]);
			if (a !== null && p !== null) pairs.push([p, a]);
		}
		if (pairs.length < 20) continue;
		nDays++;
		for (const [p, a] of pairs) {
			n++;
			abs += Math.abs(p - a);
			bias += p - a;
		}
		spF += Math.max(...pairs.map(([p]) => p)) - Math.min(...pairs.map(([p]) => p));
		spA += Math.max(...pairs.map(([, a]) => a)) - Math.min(...pairs.map(([, a]) => a));
	}
	if (n === 0) return empty;
	const r2 = (v: number) => Math.round(v * 100) / 100;
	return {
		days: nDays,
		maeCt: r2((abs / n) * vatFactor),
		biasCt: r2((bias / n) * vatFactor),
		forecastSpreadCt: r2((spF / nDays) * vatFactor),
		actualSpreadCt: r2((spA / nDays) * vatFactor),
	};
}

/**
 * Gelernter Aufschlag: Tibber-Endpreis = Börse × MwSt + Aufschlag. Aus Stunden, für die sowohl der
 * Börsenpreis (Akkudoktor „known“) als auch alle vier Tibber-Viertelstunden bekannt sind; Median.
 */
/** Aufschlag nur aus den neuesten 24 Stunden lernen. */
export const AKK_OFFSET_WINDOW_MS = 24 * 3_600_000;

export function learnAkkOffsetCt(
	known: ReadonlyArray<[number, number]>,
	tibber: ReadonlyMap<number, number>,
	vatFactor: number,
): { offsetCt: number | null; pairs: number } {
	const diffs: number[] = [];
	// Nur die neuesten 24 Stunden mit Tibber-Preis: Ändern sich Netzentgelte, Umlagen oder Steuern
	// (z. B. 1. Januar), gilt der neue Aufschlag sofort und wird nicht mit dem alten gemischt.
	const paired = known.filter(([t]) => [0, 1, 2, 3].every((i) => tibber.has(t + i * 900_000)));
	const newest = paired.length ? Math.max(...paired.map(([t]) => t)) : 0;
	const recent = paired.filter(([t]) => t > newest - AKK_OFFSET_WINDOW_MS);
	for (const [t, spot] of recent) {
		const q = [0, 1, 2, 3].map((i) => tibber.get(t + i * 900_000));
		if (q.some((v) => v === undefined)) continue;
		const avg = (q as number[]).reduce((a, b) => a + b, 0) / 4;
		diffs.push(avg - spot * vatFactor);
	}
	if (diffs.length < 6) return { offsetCt: null, pairs: diffs.length };
	diffs.sort((a, b) => a - b);
	const mid = Math.floor(diffs.length / 2);
	const med = diffs.length % 2 ? diffs[mid]! : (diffs[mid - 1]! + diffs[mid]!) / 2;
	return { offsetCt: Math.round(med * 1000) / 1000, pairs: diffs.length };
}
