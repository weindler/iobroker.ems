/**
 * Wirkungsgrad aus der Gesamtbilanz mehrerer zusammenhängender Tage:
 *
 *   η = entladene Energie / (geladene Energie − Zunahme des Speicherinhalts)
 *
 * Tagesweise Lade→Entlade-Sitzungen taugen dafür nicht: abends/nachts wird nach Mitternacht
 * entladen, was zu einem anderen Tag gehört. Die Bilanz über mehrere Tage umgeht das, weil
 * der Speicherinhalt am Anfang und Ende über den Ladestand (SOC) berücksichtigt wird.
 */
import { ETA_PLAUSIBLE_MAX, ETA_PLAUSIBLE_MIN } from "./constants";

export interface BalanceDay {
	dateKey: string;
	chargedKwh: number | null;
	dischargedKwh: number | null;
	/** Erster und letzter belegter Ladestand des Tages (%). */
	socFirstPct: number | null;
	socLastPct: number | null;
	/** Anteil der Tages-Slots mit Ladestandswert (0…1). */
	socCoverage: number;
}

export interface EtaBalanceResult {
	eta: number | null;
	/** Gesamtbilanz-Wirkungsgrad inkl. Standby/Eigenverbrauch (null, wenn nicht berechenbar). */
	etaTotal?: number | null;
	/** Gelernter fester Eigenverbrauch des Speichers (kWh/Tag), nur bei belastbarer Regression. */
	standbyKwhPerDay?: number | null;
	days: number;
	chargedKwh: number;
	dischargedKwh: number;
	storedChangeKwh: number;
	reasonDe: string;
}

export const BALANCE_MIN_DAYS = 4;
export const BALANCE_MIN_CHARGED_KWH = 12;
export const BALANCE_MIN_DISCHARGED_KWH = 8;
export const BALANCE_MIN_SOC_COVERAGE = 0.5;
/** Regression Entladung = η·Basis − Standby: mindestens so viele Tage, so viel Streuung und so gute Passung. */
export const REGRESSION_MIN_DAYS = 10;
export const REGRESSION_MIN_R2 = 0.6;
export const REGRESSION_MIN_X_SPREAD_KWH = 2;

export interface BalanceRegression {
	slope: number;
	standbyKwhPerDay: number;
	r2: number;
}

/**
 * Trennt den Zyklus-Wirkungsgrad vom festen Eigenverbrauch: y = η·x − s je Tag, mit
 * x = geladen − Zunahme des Speicherinhalts, y = entladen. Der Eigenverbrauch (Standby, Wechselrichter-Leerlauf)
 * fällt auch ohne Laden an und gehört nicht zu den Grenzkosten einer zusätzlich geladenen kWh.
 */
export function regressBalance(points: { x: number; y: number }[]): BalanceRegression | null {
	const n = points.length;
	if (n < REGRESSION_MIN_DAYS) return null;
	const mx = points.reduce((a, p) => a + p.x, 0) / n;
	const my = points.reduce((a, p) => a + p.y, 0) / n;
	let sxx = 0, sxy = 0, syy = 0;
	for (const p of points) {
		sxx += (p.x - mx) ** 2;
		sxy += (p.x - mx) * (p.y - my);
		syy += (p.y - my) ** 2;
	}
	if (sxx <= 0 || syy <= 0) return null;
	const spread = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
	if (spread < REGRESSION_MIN_X_SPREAD_KWH) return null;
	const slope = sxy / sxx;
	const intercept = my - slope * mx;
	const r2 = (sxy * sxy) / (sxx * syy);
	return { slope, standbyKwhPerDay: -intercept, r2 };
}

function nextKey(key: string): string {
	return new Date(Date.parse(`${key}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function none(reasonDe: string, days = 0): EtaBalanceResult {
	return { eta: null, days, chargedKwh: 0, dischargedKwh: 0, storedChangeKwh: 0, reasonDe };
}

/** Längste zusammenhängende, vollständige Tagesfolge, die am neuesten Tag endet. */
export function etaFromBalance(allDays: BalanceDay[], capacityKwh: number | null): EtaBalanceResult {
	if (capacityKwh === null || !(capacityKwh > 0)) return none("Batteriekapazität fehlt — keine Bilanz möglich.");
	const sorted = allDays.slice().sort((a, b) => a.dateKey.localeCompare(b.dateKey));
	const usable = (d: BalanceDay): boolean =>
		d.chargedKwh !== null &&
		d.dischargedKwh !== null &&
		d.socFirstPct !== null &&
		d.socLastPct !== null &&
		d.socCoverage >= BALANCE_MIN_SOC_COVERAGE;
	const run: BalanceDay[] = [];
	for (let i = sorted.length - 1; i >= 0; i--) {
		const d = sorted[i]!;
		if (!usable(d)) break;
		const later = run[0];
		if (later && nextKey(d.dateKey) !== later.dateKey) break;
		run.unshift(d);
	}
	if (run.length < BALANCE_MIN_DAYS) {
		return none(`Bilanz: erst ${run.length} lückenlose Tage mit Batteriedaten (mind. ${BALANCE_MIN_DAYS}).`, run.length);
	}
	const charged = run.reduce((s, d) => s + (d.chargedKwh ?? 0), 0);
	const discharged = run.reduce((s, d) => s + (d.dischargedKwh ?? 0), 0);
	const storedChange = ((run[run.length - 1]!.socLastPct! - run[0]!.socFirstPct!) / 100) * capacityKwh;
	const base = charged - storedChange;
	if (charged < BALANCE_MIN_CHARGED_KWH || discharged < BALANCE_MIN_DISCHARGED_KWH || base < BALANCE_MIN_DISCHARGED_KWH) {
		return { ...none(`Bilanz: zu wenig Energie (${charged.toFixed(1)} kWh geladen, ${discharged.toFixed(1)} kWh entladen).`, run.length), chargedKwh: charged, dischargedKwh: discharged, storedChangeKwh: storedChange };
	}
	const eta = discharged / base;
	const r = { days: run.length, chargedKwh: charged, dischargedKwh: discharged, storedChangeKwh: storedChange };
	const reg = regressBalance(
		run.map((d) => ({
			x: (d.chargedKwh ?? 0) - (((d.socLastPct ?? 0) - (d.socFirstPct ?? 0)) / 100) * capacityKwh,
			y: d.dischargedKwh ?? 0,
		})),
	);
	if (
		reg &&
		reg.r2 >= REGRESSION_MIN_R2 &&
		reg.slope >= ETA_PLAUSIBLE_MIN &&
		reg.slope <= 1 &&
		reg.standbyKwhPerDay >= 0
	) {
		const etaM = Math.round(reg.slope * 1000) / 1000;
		return {
			...r,
			eta: etaM,
			etaTotal: Number.isFinite(eta) ? Math.round(eta * 1000) / 1000 : null,
			standbyKwhPerDay: Math.round(reg.standbyKwhPerDay * 100) / 100,
			reasonDe: `Zyklus-Wirkungsgrad ${(etaM * 100).toFixed(0)} % aus ${run.length} Tagen (Regression, Passung ${(reg.r2 * 100).toFixed(0)} %); fester Eigenverbrauch ${reg.standbyKwhPerDay.toFixed(2)} kWh/Tag. Gesamtbilanz inkl. Eigenverbrauch: ${discharged.toFixed(1)} kWh entladen bei ${charged.toFixed(1)} kWh geladen (Speicherinhalt ${storedChange >= 0 ? "+" : ""}${storedChange.toFixed(1)} kWh) = ${(eta * 100).toFixed(0)} %.`,
		};
	}
	if (!Number.isFinite(eta) || eta < ETA_PLAUSIBLE_MIN || eta > ETA_PLAUSIBLE_MAX) {
		return { ...r, eta: null, reasonDe: `Bilanz ${run.length} Tage ergab ${(eta * 100).toFixed(0)} % — unplausibel, verworfen.` };
	}
	const regNote = !reg
		? `Regression nicht möglich (${run.length} Tage, mind. ${REGRESSION_MIN_DAYS} und genug Streuung der Ladung nötig).`
		: `Regression verworfen (η ${(reg.slope * 100).toFixed(0)} %, Eigenverbrauch ${reg.standbyKwhPerDay.toFixed(2)} kWh/Tag, Passung ${(reg.r2 * 100).toFixed(0)} %; verlangt Passung ≥ ${Math.round(REGRESSION_MIN_R2 * 100)} %, η ${Math.round(ETA_PLAUSIBLE_MIN * 100)}–100 %, Eigenverbrauch ≥ 0).`;
	return {
		...r,
		eta: Math.round(eta * 1000) / 1000,
		reasonDe: `Aus der Gesamtbilanz der letzten ${run.length} Tage: ${discharged.toFixed(1)} kWh entladen bei ${charged.toFixed(1)} kWh geladen (Speicherinhalt ${storedChange >= 0 ? "+" : ""}${storedChange.toFixed(1)} kWh). ${regNote}`,
	};
}
