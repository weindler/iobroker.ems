/**
 * Gesamtersparnis: Was hätten Strom und Sprit ohne PV, Speicher und E-Auto gekostet — und was wurde bezahlt?
 *
 * Vergleichswelt: ganzer Hausverbrauch (ohne Autoladung) zum Festtarif inkl. Grundpreis, dazu ein Verbrenner
 * für dieselben Kilometer. Tatsächlich: Tibber-Kosten − Einspeisevergütung − Grid Rewards + bezahlte Schnelllader.
 * Der Anteil des EMS allein lässt sich daraus nicht exakt herausrechnen (PV, Speicher, Tibber und EMS wirken zusammen).
 */
export type SavingsOverview = {
	/** Tage im Zeitraum / davon mit Verbrauchsmessung. */
	daysTotal: number;
	daysMeasured: number;
	/** Verbrauchsmessung deckt den Zeitraum ab (sonst sind die Werte zu niedrig und es gibt keine Summe). */
	complete: boolean;
	houseKwhNoEv: number | null;
	electricityWithoutEur: number | null;
	fuelWithoutEur: number | null;
	withoutEur: number | null;
	paidEur: number | null;
	savingEur: number | null;
	/** Grobe Hochrechnung aufs Jahr (ab 28 Tagen). */
	yearProjectionEur: number | null;
	noteDe: string;
};

export const PROJECTION_MIN_DAYS = 28;

function r2(n: number): number {
	return Math.round(n * 100) / 100;
}
function fin(v: unknown): number | null {
	return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function buildSavingsOverview(input: {
	daysTotal: number;
	daysMeasured: number;
	/** Mittlere Erfassung der Messtage in % (laufender Tag < 100). */
	coveragePct: number | null;
	houseConsumptionKwh: number | null;
	evHomeChargedKwh: number | null;
	compareTariffCtPerKwh: number | null;
	/** Festtarif des Zeitraums inkl. anteiligem Grundpreis und die dafür genutzte Netzbezugsmenge. */
	fixedTariffCostEur: number | null;
	fixedTariffImportKwh: number | null;
	dynamicCostEur: number | null;
	feedInCreditEur: number | null;
	gridRewardsCreditEur: number | null;
	publicInvoicedEur: number | null;
	iceCostEur: number | null;
	/** Laufender Zeitraum (heute enthalten). */
	running: boolean;
}): SavingsOverview {
	const ct = fin(input.compareTariffCtPerKwh);
	const house = fin(input.houseConsumptionKwh);
	const ev = fin(input.evHomeChargedKwh) ?? 0;
	const complete = input.daysTotal > 0 && input.daysMeasured >= input.daysTotal && (input.running || (input.coveragePct ?? 0) >= 90);
	const fixed = fin(input.fixedTariffCostEur);
	const fixedImport = fin(input.fixedTariffImportKwh);
	const baseEur = ct !== null && fixed !== null && fixedImport !== null ? Math.max(0, fixed - (fixedImport * ct) / 100) : null;
	const houseNoEv = house === null ? null : Math.max(0, house - ev);
	const electricityWithout = ct !== null && houseNoEv !== null && baseEur !== null ? r2((houseNoEv * ct) / 100 + baseEur) : null;
	const fuel = fin(input.iceCostEur) ?? (ev > 0 ? null : 0);
	const without = electricityWithout !== null && fuel !== null ? r2(electricityWithout + fuel) : null;
	const dyn = fin(input.dynamicCostEur);
	const paid = dyn === null ? null
		: r2(dyn - (fin(input.feedInCreditEur) ?? 0) - (fin(input.gridRewardsCreditEur) ?? 0) + (fin(input.publicInvoicedEur) ?? 0));
	const saving = complete && without !== null && paid !== null ? r2(without - paid) : null;
	const projection = saving !== null && input.daysTotal >= PROJECTION_MIN_DAYS ? Math.round((saving / input.daysTotal) * 365) : null;
	const notes: string[] = [];
	if (!complete) {
		notes.push(input.daysMeasured < input.daysTotal
			? `Verbrauch nur an ${input.daysMeasured} von ${input.daysTotal} Tagen gemessen — keine Gesamtsumme, die Werte wären zu niedrig.`
			: "Verbrauchsmessung im Zeitraum lückenhaft — keine Gesamtsumme.");
	}
	if (input.running) notes.push("Laufender Zeitraum, Werte vorläufig.");
	if (projection !== null) notes.push("Hochrechnung grob: rechnet den Tagesschnitt auf 365 Tage hoch, Sommer und Winter unterscheiden sich stark.");
	notes.push("Vergleich: ganzer Hausverbrauch zum Festtarif und ein Verbrenner für dieselben Kilometer. PV, Speicher, Tibber und EMS wirken zusammen, der Anteil des EMS allein ist nicht exakt messbar.");
	return {
		daysTotal: input.daysTotal,
		daysMeasured: input.daysMeasured,
		complete,
		houseKwhNoEv: houseNoEv === null ? null : Math.round(houseNoEv * 10) / 10,
		electricityWithoutEur: electricityWithout,
		fuelWithoutEur: fuel === null ? null : r2(fuel),
		withoutEur: without,
		paidEur: paid,
		savingEur: saving,
		yearProjectionEur: projection,
		noteDe: notes.join(" "),
	};
}
