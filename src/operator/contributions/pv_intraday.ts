/**
 * Korrektur der PV-Prognose im Tagesverlauf.
 *
 * Der gelernte Bias gilt für ganze Tage. Liegt der Ist-Ertrag am Vormittag klar neben der
 * Prognose für denselben Zeitraum, wird der Rest des Tages mit einem Faktor skaliert. Grundlage
 * ist die Summe seit Tagesbeginn (nicht die Momentanleistung) — eine Wolke um 11 Uhr kippt den
 * Tag nicht. Reine Funktion, keine I/O.
 */

export type IntradaySlot = { startIso: string; endIso: string; pvPowerW: number };

/** Unter dieser erwarteten Energie seit Tagesbeginn wird nicht korrigiert (zu wenig Evidenz). */
export const INTRADAY_MIN_EXPECTED_KWH = 0.8;
/** Ab dieser erwarteten Energie wirkt die Korrektur mit vollem Gewicht. */
export const INTRADAY_FULL_WEIGHT_KWH = 2.5;
/** Begrenzung des Faktors: nach unten stark, nach oben vorsichtig. */
export const INTRADAY_MIN_FACTOR = 0.25;
export const INTRADAY_MAX_FACTOR = 1.25;
/**
 * Obergrenze, wenn Tagessumme UND letzte Stunde klar über der Prognose liegen und die Evidenz voll ist
 * (Fall 1.1.2027: 9,85 kWh gegen erwartet 3,53 kWh, letzte Stunde 2,75 gegen 1,19 — trotzdem nur × 1,25).
 */
export const INTRADAY_MAX_FACTOR_CONFIRMED = 2;

/** Toleranz: Abweichungen darunter lösen keine Korrektur aus. */
export const INTRADAY_DEAD_BAND = 0.08;
/** Letzte Stunde als zweites Signal: Fenster und Mindest-Erwartung darin. */
export const INTRADAY_RECENT_WINDOW_MS = 3_600_000;
export const INTRADAY_RECENT_MIN_EXPECTED_KWH = 0.4;
/** Gewicht des Verhältnisses der letzten Stunde gegenüber der Tagessumme. */
export const INTRADAY_RECENT_WEIGHT = 0.5;

export type ActualSample = { ts: number; kwh: number };
export type RecentActual = { deltaKwh: number; windowMs: number };

/**
 * Ertrag in (ungefähr) der letzten Stunde aus gemerkten Zählerständen. Verwendet den Stand, der am
 * nächsten bei `now − 60 min` liegt (45–75 min zurück); sonst null (z. B. nach Neustart).
 */
export function recentActualFromHistory(history: ActualSample[], nowMs: number, kwhNow: number): RecentActual | null {
	let best: ActualSample | null = null;
	for (const s of history) {
		const age = nowMs - s.ts;
		if (age < 45 * 60_000 || age > 75 * 60_000) continue;
		if (!best || Math.abs(age - INTRADAY_RECENT_WINDOW_MS) < Math.abs(nowMs - best.ts - INTRADAY_RECENT_WINDOW_MS)) best = s;
	}
	if (!best || kwhNow < best.kwh) return null;
	return { deltaKwh: kwhNow - best.kwh, windowMs: nowMs - best.ts };
}

export type IntradayResult = {
	/** Multiplikator für Slots, die noch nicht vorbei sind (1 = keine Korrektur). */
	factor: number;
	expectedSoFarKwh: number;
	actualSoFarKwh: number | null;
	/** Gewicht 0..1, mit dem das Verhältnis Ist/Erwartet einfließt. */
	weight: number;
	active: boolean;
	reasonDe: string;
};

const NO_CORRECTION = (reasonDe: string, expected = 0, actual: number | null = null): IntradayResult => ({
	factor: 1,
	expectedSoFarKwh: expected,
	actualSoFarKwh: actual,
	weight: 0,
	active: false,
	reasonDe,
});

/** Erwartete PV-Energie (kWh) vom ersten Slot bis `nowMs`; angebrochene Slots anteilig. */
export function expectedEnergySoFarKwh(slots: IntradaySlot[], nowMs: number): number {
	let kwh = 0;
	for (const s of slots) {
		const start = Date.parse(s.startIso);
		const end = Date.parse(s.endIso);
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start >= nowMs) continue;
		const elapsedMs = Math.min(end, nowMs) - start;
		kwh += (s.pvPowerW / 1000) * (elapsedMs / 3_600_000);
	}
	return kwh;
}

export function computeIntradayFactor(
	todaySlots: IntradaySlot[],
	actualTodayKwh: number | null,
	nowMs: number,
	recent: RecentActual | null = null,
): IntradayResult {
	if (actualTodayKwh === null || !Number.isFinite(actualTodayKwh) || actualTodayKwh < 0) {
		return NO_CORRECTION("Kein gültiger Ist-Ertrag für heute.");
	}
	const expected = expectedEnergySoFarKwh(todaySlots, nowMs);
	if (expected < INTRADAY_MIN_EXPECTED_KWH) {
		return NO_CORRECTION("Noch zu wenig erwartete PV-Energie für eine Korrektur.", expected, actualTodayKwh);
	}
	let ratio = actualTodayKwh / expected;
	let recentNote = "";
	let recentRatioSeen: number | null = null;
	if (recent && recent.windowMs > 0) {
		const expectedRecent = expected - expectedEnergySoFarKwh(todaySlots, nowMs - recent.windowMs);
		if (expectedRecent >= INTRADAY_RECENT_MIN_EXPECTED_KWH) {
			const recentRatio = recent.deltaKwh / expectedRecent;
			recentRatioSeen = recentRatio;
			ratio = (1 - INTRADAY_RECENT_WEIGHT) * ratio + INTRADAY_RECENT_WEIGHT * recentRatio;
			recentNote = ` Letzte Stunde ${recent.deltaKwh.toFixed(2).replace(".", ",")} kWh gegen erwartet ${expectedRecent.toFixed(2).replace(".", ",")} kWh.`;
		}
	}
	const weight = Math.min(1, expected / INTRADAY_FULL_WEIGHT_KWH);
	const raw = 1 + weight * (ratio - 1);
	const confirmedHigh = weight >= 1 && recentRatioSeen !== null && recentRatioSeen >= INTRADAY_MAX_FACTOR && actualTodayKwh / expected >= INTRADAY_MAX_FACTOR;
	const maxFactor = confirmedHigh ? INTRADAY_MAX_FACTOR_CONFIRMED : INTRADAY_MAX_FACTOR;
	const factor = Math.max(INTRADAY_MIN_FACTOR, Math.min(maxFactor, raw));
	const rounded = Math.round(factor * 1000) / 1000;
	const active = Math.abs(rounded - 1) >= INTRADAY_DEAD_BAND;
	return {
		factor: active ? rounded : 1,
		expectedSoFarKwh: Math.round(expected * 1000) / 1000,
		actualSoFarKwh: actualTodayKwh,
		weight: Math.round(weight * 1000) / 1000,
		active,
		reasonDe: active
			? `Ist ${actualTodayKwh.toFixed(2).replace(".", ",")} kWh gegen erwartet ${expected.toFixed(2).replace(".", ",")} kWh.${recentNote} → Rest des Tages × ${String(rounded).replace(".", ",")}.`
			: "Ist-Ertrag liegt im Rahmen der Prognose.",
	};
}

/** Skaliert nur Slots, die noch nicht vorbei sind. */
export function applyIntradayFactor<T extends IntradaySlot>(slots: T[], factor: number, nowMs: number): T[] {
	if (factor === 1) return slots;
	return slots.map((s) => (Date.parse(s.endIso) > nowMs ? { ...s, pvPowerW: s.pvPowerW * factor } : s));
}
