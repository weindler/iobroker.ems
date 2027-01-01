"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROJECTION_MIN_DAYS = void 0;
exports.buildSavingsOverview = buildSavingsOverview;
exports.PROJECTION_MIN_DAYS = 28;
function r2(n) {
    return Math.round(n * 100) / 100;
}
function fin(v) {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function buildSavingsOverview(input) {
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
    const projection = saving !== null && input.daysTotal >= exports.PROJECTION_MIN_DAYS ? Math.round((saving / input.daysTotal) * 365) : null;
    const notes = [];
    if (!complete) {
        notes.push(input.daysMeasured < input.daysTotal
            ? `Verbrauch nur an ${input.daysMeasured} von ${input.daysTotal} Tagen gemessen — keine Gesamtsumme, die Werte wären zu niedrig.`
            : "Verbrauchsmessung im Zeitraum lückenhaft — keine Gesamtsumme.");
    }
    if (input.running)
        notes.push("Laufender Zeitraum, Werte vorläufig.");
    if (projection !== null)
        notes.push("Hochrechnung grob: rechnet den Tagesschnitt auf 365 Tage hoch, Sommer und Winter unterscheiden sich stark.");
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
