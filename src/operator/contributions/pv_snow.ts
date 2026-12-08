/**
 * Schnee-/Abdeckungserkennung für die PV-Prognose.
 *
 * Der Wetterdienst kennt keinen Schnee auf den Modulen. Liefert die Anlage im Tagesverlauf (Summe
 * seit Tagesbeginn, nicht die Momentanleistung) nur einen Bruchteil der erwarteten Energie, gilt die
 * Abdeckung als vermutet. Der Zustand bleibt über die Nacht bestehen und wirkt auf die Prognose der
 * folgenden Tage, bis ein Tag wieder klar normal liefert. Reine Funktion, keine I/O.
 */

/** Unter dieser erwarteten Energie seit Tagesbeginn gibt es zu wenig Evidenz. */
export const SNOW_MIN_EXPECTED_KWH = 0.8;
/** Ist/Erwartet darunter: Abdeckung vermutet. */
export const SNOW_ON_RATIO = 0.15;
/** Ist/Erwartet ab hier: Abdeckung gilt als beendet. */
export const SNOW_OFF_RATIO = 0.5;
/** Untergrenze des Prognosefaktors (die Anlage kann nie ganz sicher null liefern). */
export const SNOW_MIN_FACTOR = 0.05;

export type SnowState = {
	suspected: boolean;
	/** Multiplikator für die PV-Prognose der Folgetage (1 = keine Korrektur). */
	factor: number;
	reasonDe: string;
};

export const SNOW_NONE: SnowState = { suspected: false, factor: 1, reasonDe: "Keine Schneeabdeckung vermutet." };

const de = (n: number): string => n.toFixed(2).replace(".", ",");

export function evaluateSnow(
	prev: SnowState,
	expectedSoFarKwh: number | null,
	actualSoFarKwh: number | null,
): SnowState {
	if (
		expectedSoFarKwh === null || actualSoFarKwh === null ||
		!Number.isFinite(expectedSoFarKwh) || !Number.isFinite(actualSoFarKwh) ||
		expectedSoFarKwh < SNOW_MIN_EXPECTED_KWH || actualSoFarKwh < 0
	) {
		return prev;
	}
	const ratio = actualSoFarKwh / expectedSoFarKwh;
	const evidence = `Ist ${de(actualSoFarKwh)} kWh gegen erwartet ${de(expectedSoFarKwh)} kWh`;
	if (ratio < SNOW_ON_RATIO) {
		const factor = Math.round(Math.max(SNOW_MIN_FACTOR, ratio) * 100) / 100;
		return {
			suspected: true,
			factor,
			reasonDe: `Schnee/Abdeckung vermutet: ${evidence}. PV-Prognose der Folgetage × ${String(factor).replace(".", ",")}.`,
		};
	}
	if (prev.suspected) {
		if (ratio >= SNOW_OFF_RATIO) {
			return { suspected: false, factor: 1, reasonDe: `Abdeckung beendet: ${evidence}.` };
		}
		const factor = Math.round(Math.max(SNOW_MIN_FACTOR, Math.min(SNOW_OFF_RATIO, ratio)) * 100) / 100;
		return {
			suspected: true,
			factor,
			reasonDe: `Abdeckung noch vermutet (teilweise frei): ${evidence}. PV-Prognose der Folgetage × ${String(factor).replace(".", ",")}.`,
		};
	}
	return prev;
}

/** Faktor je Horizonstag: morgen voll, übermorgen halb, danach keine Korrektur. */
export function snowFactorForDayIndex(factor: number | null | undefined, dayIndex: number): number {
	if (factor === null || factor === undefined || !Number.isFinite(factor) || factor >= 1) return 1;
	if (dayIndex === 1) return factor;
	if (dayIndex === 2) return (1 + factor) / 2;
	return 1;
}
