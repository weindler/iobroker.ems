/**
 * Entscheidung der direkten Sonnen-Steuerung (laden / halten / normal + Ladeleistung) als reine Funktion.
 * Wird von der Laufzeit (index.ts) und von der Tagessimulation (plan_vs_execution_sim.test.ts) benutzt,
 * damit Plan und Ausführung mit genau demselben Code geprüft werden.
 */
import type { BatteryDeviceIntent } from "./core/types";
import { decideEvccBatteryMode } from "./evcc_output";
import {
	chargeWithEvW,
	directChargePowerW,
	latchPlanMode,
	planChargeStopReached,
	planHoldReasonDe,
	plannedChargeW,
	topOffChargeThrough,
	type DirectBatteryMode,
	type PlanModeLatch,
} from "./direct_output";

export interface PriceBridgeRuntimeSignals {
	holdUntilIso: string | null;
	heartbeatIso: string | null;
}

/** Preisrechnung frisch (Herzschlag < 30 min)? */
export function pricePlanFresh(heartbeatIso: string | null, nowMs: number): boolean {
	const beat = Date.parse(heartbeatIso ?? "");
	return Number.isFinite(beat) && beat <= nowMs && nowMs - beat < 30 * 60_000;
}

/** Halten laut Preisrechnung aktiv (Halte-Ende in der Zukunft, Plan frisch)? */
export function priceHoldActiveNow(s: PriceBridgeRuntimeSignals, nowMs: number): boolean {
	const end = Date.parse(s.holdUntilIso ?? "");
	return Number.isFinite(end) && nowMs < end && pricePlanFresh(s.heartbeatIso, nowMs);
}

/** Halte-Absicht der Preisrechnung als Geräte-Intent (wie in der Laufzeit). */
export function priceHoldIntent(holdUntilIso: string, heartbeatIso: string): BatteryDeviceIntent {
	return {
		requestId: `price-bridge-${holdUntilIso}`, action: "hold", targetSocPct: null, maxChargeW: 0, maxDischargeW: 0,
		energySource: "any", validFrom: null, validUntil: holdUntilIso,
		issuedAt: heartbeatIso, reason: "Preisbrücke: Entladung bis zur Hochpreisphase aussetzen",
		source: "price_bridge",
	};
}

export interface DirectDecisionInput {
	nowMs: number;
	socPct: number | null;
	intent: BatteryDeviceIntent;
	/** Zuletzt geschriebener Modus war „laden“ (Hysterese). */
	currentlyCharging: boolean;
	planFresh: boolean;
	manual: { charge: boolean; statusDe: string };
	topOffUntilIso: string | null;
	topOffLatched: boolean;
	chargeStopSocPct: number | null;
	planLatch: PlanModeLatch | null;
	/** Seit wann „halten“ geschrieben wird (null = nicht halten). */
	holdSinceMs?: number | null;
	evHold: boolean;
	holdSignals: { constraintHoldFresh: boolean; evChargeHold: boolean; holdPlanned: boolean };
	maxSocPct: number;
	maxChargeW: number;
	gentle: boolean;
	ev: { powerW: number | null; gridLimitW: number | null };
}

export interface DirectDecision {
	mode: DirectBatteryMode;
	chargeW: number;
	reasonDe: string;
	planLatch: PlanModeLatch | null;
	topOffLatched: boolean;
	holdSinceMs: number | null;
}

/**
 * Während einer laufenden Netzladung darf der Ladestand das Ziel um so viel überschreiten, bevor gestoppt wird.
 * Ob am Ende 94, 95 oder 96 % stehen, ist egal — ein Stopp mitten im Block heißt dagegen jedes Mal Moduswechsel
 * Manuell ↔ Eigenverbrauch an der Sonnen (Nacht 27./28.12.). Die Menge je Viertelstunde begrenzt die Ladeleistung.
 */
export const CHARGE_TARGET_TOLERANCE_PCT = 2;

export function decideDirectBattery(rawInput: DirectDecisionInput): DirectDecision {
	const charging = rawInput.currentlyCharging;
	const tol = (v: number | null | undefined) => (v == null ? (v ?? null) : Math.min(100, v + (charging ? CHARGE_TARGET_TOLERANCE_PCT : 0)));
	const input: DirectDecisionInput = {
		...rawInput,
		chargeStopSocPct: tol(rawInput.chargeStopSocPct),
		intent: { ...rawInput.intent, targetSocPct: tol(rawInput.intent.targetSocPct) },
	};
	const soc = input.socPct;
	let planLatch = input.planLatch;
	let mode: DirectBatteryMode = "normal";
	let reasonDe: string;
	let evChargeShareLimited = false;
	const planWantsCharge =
		decideEvccBatteryMode({ intent: input.intent, externalAuthority: false, socPct: soc, currentlyCharging: input.currentlyCharging }).mode === "charge";
	const topOff = topOffChargeThrough({
		untilIso: input.topOffUntilIso,
		planFresh: input.planFresh,
		nowMs: input.nowMs,
		socPct: soc,
		planWantsCharge,
		latched: input.topOffLatched,
	});
	const holdReason = planHoldReasonDe(input.holdSignals);
	if (input.manual.charge) {
		mode = "charge";
		reasonDe = `Manuelles Netzladen (VIS): ${input.manual.statusDe}`;
		planLatch = null;
	} else if (topOff.charge && !input.evHold) {
		planLatch = null;
		mode = "charge";
		reasonDe = topOff.reasonDe;
	} else if ((input.evHold || holdReason !== null) && (planWantsCharge || topOff.charge)) {
		// Auto lädt/wartet UND der Plan will die Batterie aus dem Netz laden: beides gleichzeitig.
		// Hold sperrt nur das Entladen — Laden bleibt erlaubt (Leistung begrenzt durch Hausanschluss).
		planLatch = null;
		mode = "charge";
		evChargeShareLimited = input.evHold;
		reasonDe = input.evHold
			? "Auto lädt, Batterie wird laut Plan trotzdem aus dem Netz geladen."
			: topOff.charge ? topOff.reasonDe : "Netzladen laut Plan (Halten sperrt nur das Entladen).";
	} else if (input.evHold) {
		planLatch = null;
		mode = "hold";
		reasonDe = "Auto lädt aus dem Netz — Hausbatterie wird gehalten.";
	} else if (holdReason !== null) {
		planLatch = null;
		mode = "hold";
		reasonDe = holdReason;
	} else {
		const d = decideEvccBatteryMode({
			intent: input.intent,
			externalAuthority: false,
			socPct: soc,
			currentlyCharging: input.currentlyCharging,
		});
		// Netzladen geplant, Ladeziel aber schon erreicht: halten, nicht entladen — die Viertelstunde ist
		// zum Laden bei billigem Strom gedacht (Tagessimulation: sonst kurz Eigenverbrauch bei 15 ct).
		const gridChargeIntent = input.intent.action === "grid_charge" ||
			(input.intent.action === "charge" && input.intent.energySource === "grid");
		const targetReachedHold = d.mode === null && gridChargeIntent;
		const planMode: DirectBatteryMode = d.mode === "charge" ? "charge" : d.mode === "hold" || targetReachedHold ? "hold" : "normal";
		const planReason = targetReachedHold
			? `${d.reasonDe.replace(/ — evcc-Modus „[^“]*“\.?/, "")} — Batterie wird gehalten.`
			: d.reasonDe.replace(/ — evcc-Modus „[^“]*“\.?/, ".").replace("evcc und Batterie laufen", "Batterie läuft");
		const latched = latchPlanMode(planLatch, input.nowMs, { mode: planMode, reasonDe: planReason });
		planLatch = latched.latch;
		mode = latched.mode;
		reasonDe = latched.reasonDe;
	}
	if (mode === "charge" && !input.manual.charge && !topOff.charge &&
		planChargeStopReached({ stopSocPct: input.chargeStopSocPct, socPct: soc, planFresh: input.planFresh })) {
		mode = "hold";
		planLatch = null;
		reasonDe = `Ladeziel erreicht (${Math.round(rawInput.chargeStopSocPct!)} %) — Netzladen beendet, Batterie wird gehalten.`;
	}
	if (mode === "charge" && soc != null && soc >= input.maxSocPct) {
		mode = "normal";
		reasonDe = `Obergrenze ${Math.round(input.maxSocPct)} % erreicht — kein Netzladen.`;
	}
	let chargeW =
		mode === "charge"
			? plannedChargeW({
					curveW: directChargePowerW({ maxChargeW: input.maxChargeW, socPct: soc, gentle: input.gentle }),
					plannedW: input.intent.maxChargeW ?? null,
					fromPlan: !input.manual.charge && !topOff.charge,
				})
			: 0;
	if (mode === "charge" && evChargeShareLimited) {
		chargeW = chargeWithEvW({ chargeW, evPowerW: input.ev.powerW, gridLimitW: input.ev.gridLimitW });
		if (chargeW <= 0) {
			mode = "hold";
			reasonDe = "Auto lädt, für die Batterie bleibt am Hausanschluss nichts übrig — Hausbatterie wird gehalten.";
		}
	}
	if (mode === "charge" && chargeW <= 0) {
		mode = "normal";
		reasonDe = "Keine maximale Ladeleistung eingestellt — kein Netzladen.";
	}
	// Halten → Eigenverbrauch höchstens an der Viertelstundengrenze: Wurde in dieser Viertelstunde auf Halten
	// geschaltet, bleibt es bis zu ihrem Ende dabei (30.12., 08:46–08:58: fünfmal Puffer 82 % ↔ 10 %).
	// Halten sperrt nur das Entladen — Wechsel ins Halten und ins Laden bleiben jederzeit möglich.
	const q = (ms: number) => Math.floor(ms / 900_000);
	const holdSince = rawInput.holdSinceMs ?? null;
	if (mode === "normal" && holdSince != null && q(holdSince) === q(input.nowMs) && !input.manual.charge) {
		mode = "hold";
		reasonDe = "Halten bis zum Ende der Viertelstunde (kein Hin- und Herschalten).";
	}
	const holdSinceMs = mode === "hold" ? (holdSince ?? input.nowMs) : null;
	return { mode, chargeW, reasonDe, planLatch, topOffLatched: topOff.latched, holdSinceMs };
}
