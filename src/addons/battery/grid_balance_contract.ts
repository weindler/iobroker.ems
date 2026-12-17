/**
 * Grid-balance safety contract (v0.1.286).
 *
 * Price rule: current_price_ct_kwh >= configured_min_price_ct_kwh.
 * No median / relative factor, no second price-gate switch.
 *
 * Existing path (do not replace with a second optimiser):
 *   src/addons/battery/grid_balance.ts  — house−PV residual in Mode 2; no rest-PV/capacity gate
 *   src/addons/battery/grid_balance_power.ts — EV-Abzug, Deadband 0, Mode-2 keepalive ≤8 s, Clamp, Ownership
 *   src/addons/battery/index.ts         — Sonnen Mode-2 control.discharge writes (never Mode 1 / charge)
 *   src/addons/battery/runtime/grid_balance_watch.ts — on-change 500 ms + keepalive ≤ 8 s
 *
 * Authority (lowest wins last): Safety/Fault/Restore → External EV → Battery Hold
 * → planned EMS battery action → grid balance.
 * Hold / EVCC Boost / geplante Netzladung: GB schreibt zuerst discharge=0, danach Mode-Wechsel.
 *
 * GRID_BALANCE_EXECUTION_ENABLED is true after a successful live one-shot:
 * productive Dauerbetrieb (Mode-2 control.discharge) whenever Admin, Live,
 * price and the other safety gates allow it. One-shot `live_test_armed` remains
 * as optional diagnosis, not a nightly arming step.
 * Unified with planned/grid_charge via `runtime/setpoint_session.ts`
 * (kind=discharge vs kind=charge).
 */

import { isEvActuallyCharging } from "../wallbox/charge_hold";
import { evaluateGridBalanceMinPrice } from "./grid_balance";

export const GRID_BALANCE_EXECUTION_ENABLED = true;

export const GRID_BALANCE_MIN_PRICE_DEFAULT_CT = 30;
export const GRID_BALANCE_MIN_PRICE_MIN_CT = 0;
export const GRID_BALANCE_MIN_PRICE_MAX_CT = 200;
/** @deprecated same numeric default as min-price policy */
export const GRID_BALANCE_MAX_PRICE_DEFAULT_CT = GRID_BALANCE_MIN_PRICE_DEFAULT_CT;

export type GridBalanceAuthority =
	| "safety"
	| "external_ev"
	| "battery_hold"
	| "planned_battery"
	| "grid_balance"
	| "none";

export type GridBalanceEvConflictKind =
	| ""
	| "ev_now"
	| "ev_external"
	| "ev_ems_grid";

export interface GridBalanceSafetyInput {
	adminEnabled: boolean;
	emsMirrorEnabled: boolean;
	globalLive: boolean;
	addonLive: boolean;
	addonEnabled: boolean;
	governanceEnabled: boolean;
	faultActive: boolean;
	lockoutActive: boolean;
	restoreInProgress: boolean;
	sourceStale: boolean;
	sourceOffline: boolean;
	holdPlanned: boolean;
	holdActive: boolean;
	evccBatteryModeHold: boolean;
	plannedBatteryAction: boolean;
	ownershipActive: boolean;
	/** Authoritative Daily Plan present — not by itself a competing EMS battery action. */
	dailyPlanAuthoritative: boolean;
	mode1Active: boolean;
	priceNowCt: number | null;
	priceMinCt: number;
	/** Planner-Economics usable → 30-ct-Mindestpreis hier nicht erneut anwenden. */
	economicsUsable?: boolean;
	evConflictKind: GridBalanceEvConflictKind;
	externalEvAuthority: boolean;
	/** One-shot: regular setpoint only. Session 0-release does not use this. */
	liveTestPermit?: boolean;
	/**
	 * Ladestand am Backup-Puffer/Mindest-SOC: Netzausgleich darf nicht weiter entladen.
	 * Ein direkter Entladebefehl umgeht sonst die Puffergrenze der Sonnen (Fall 17.12.: 8 % bei 10 % Puffer).
	 */
	socAtFloor?: boolean;
}

export interface GridBalanceSafetyResult {
	enabled: boolean;
	ready: boolean;
	active: boolean;
	policyAllowed: boolean;
	writeAllowed: boolean;
	authority: GridBalanceAuthority;
	blockReason: string;
	holdDetected: boolean;
	evConflict: boolean;
	priceAllowed: boolean;
	explain: string;
}

export function parseGridBalanceMinPriceCt(raw: unknown, fallback = GRID_BALANCE_MIN_PRICE_DEFAULT_CT): number {
	if (raw === null || raw === undefined || raw === "") return fallback;
	if (typeof raw === "boolean") return fallback;
	const n = typeof raw === "number" ? raw : parseFloat(String(raw).replace(",", "."));
	if (!Number.isFinite(n) || n < 0) return fallback;
	return Math.min(GRID_BALANCE_MIN_PRICE_MAX_CT, Math.max(GRID_BALANCE_MIN_PRICE_MIN_CT, n));
}

/** @deprecated alias — value is not inverted */
export function parseGridBalanceMaxPriceCt(raw: unknown, fallback = GRID_BALANCE_MIN_PRICE_DEFAULT_CT): number {
	return parseGridBalanceMinPriceCt(raw, fallback);
}

export function normalizeLoadpointMode(raw: unknown): string {
	return String(raw ?? "")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, "");
}

export function classifyGridBalanceEvConflict(input: {
	loadpointMode: unknown;
	charging: boolean;
	chargePowerW: number | null;
	wallboxHold: boolean;
	batteryBoost: boolean;
	externalAuthority: boolean;
	tibberRewardsActive: boolean;
	wallboxEnergySource: unknown;
	wallboxAllocatedGridW: number | null;
	/** false → leftover EVCC now/boost is not an EV conflict. */
	vehicleConnected?: boolean | null;
	/** evcc: Ladeplan oder Smart-Cost-Grenze aktiv — Auto lädt dann aus dem Netz, auch im PV-Modus. */
	plannedCharging?: boolean;
}): { conflict: boolean; kind: GridBalanceEvConflictKind } {
	if (input.vehicleConnected === false) {
		return { conflict: false, kind: "" };
	}
	if (input.externalAuthority || input.tibberRewardsActive) {
		return { conflict: true, kind: "ev_external" };
	}
	const actuallyCharging = isEvActuallyCharging({
		charging: input.charging,
		chargePowerW: input.chargePowerW,
	});
	const mode = normalizeLoadpointMode(input.loadpointMode);
	if (
		input.wallboxHold ||
		(actuallyCharging && (input.batteryBoost || mode === "now" || input.plannedCharging === true))
	) {
		return { conflict: true, kind: "ev_now" };
	}
	const energy = String(input.wallboxEnergySource ?? "")
		.trim()
		.toLowerCase();
	const gridAlloc = input.wallboxAllocatedGridW != null && input.wallboxAllocatedGridW > 0;
	if (energy === "grid" || gridAlloc) {
		return { conflict: true, kind: "ev_ems_grid" };
	}
	return { conflict: false, kind: "" };
}

function formatPriceCt(priceNowCt: number | null): string {
	return priceNowCt != null && Number.isFinite(priceNowCt) ? priceNowCt.toFixed(1) : "?";
}

/** Surplus / zu kleiner Restbezug — kein Safety-Block, Netzausgleich darf bereit bleiben. */
const GRID_BALANCE_READY_REASONS = new Set(["inside_deadband", "below_min_benefit"]);

export function formatGridBalanceExplain(input: {
	enabled: boolean;
	blockReason: string;
	priceNowCt: number | null;
	priceMinCt: number;
	gridImportW: number;
	active?: boolean;
	mode2Confirmed?: boolean;
	dischargeW?: number;
}): string {
	const reason = input.blockReason;
	if (!input.enabled || reason === "disabled") {
		return "grid_balance=blocked, reason=disabled";
	}
	if (GRID_BALANCE_READY_REASONS.has(reason)) {
		const importW = Number.isFinite(input.gridImportW) ? Math.round(input.gridImportW) : 0;
		return `grid_balance=ready, reason=${reason}, price=${formatPriceCt(input.priceNowCt)}ct, minimum=${input.priceMinCt.toFixed(1)}ct, grid_import=${importW}W`;
	}
	if (reason) {
		return `grid_balance=blocked, reason=${reason}`;
	}
	if (input.active && input.mode2Confirmed && input.dischargeW != null && input.dischargeW > 0) {
		return `grid_balance=active, mode=2, discharge=${Math.round(input.dischargeW)}W`;
	}
	const importW = Number.isFinite(input.gridImportW) ? Math.round(input.gridImportW) : 0;
	return `grid_balance=ready, price=${formatPriceCt(input.priceNowCt)}ct, minimum=${input.priceMinCt.toFixed(1)}ct, grid_import=${importW}W`;
}

/**
 * Competing EMS battery action that Grid Balance must yield to.
 *
 * True: active EMS charge/discharge intent, competing ownership, or Mode-1 control.
 * False: authoritative Daily Plan alone (incl. 0 W / self_consumption / action none).
 * Real Sonnen self-consumption discharge without an EMS setpoint is not competing.
 */
export function isCompetingEmsBatteryAction(
	input: Pick<GridBalanceSafetyInput, "plannedBatteryAction" | "ownershipActive" | "mode1Active">,
): boolean {
	return Boolean(input.plannedBatteryAction || input.ownershipActive || input.mode1Active);
}

function firstBlock(input: GridBalanceSafetyInput): { reason: string; authority: GridBalanceAuthority } {
	if (input.restoreInProgress) return { reason: "restore_in_progress", authority: "safety" };
	if (input.faultActive || input.lockoutActive) return { reason: "fault_lockout", authority: "safety" };
	if (!input.addonEnabled) return { reason: "addon_disabled", authority: "safety" };
	if (!input.governanceEnabled) return { reason: "governance", authority: "safety" };
	if (!input.globalLive) return { reason: "global_dryrun", authority: "safety" };
	if (!input.addonLive) return { reason: "addon_dryrun", authority: "safety" };
	if (input.sourceOffline) return { reason: "source_offline", authority: "safety" };
	if (input.sourceStale) return { reason: "source_stale", authority: "safety" };
	if (input.socAtFloor) return { reason: "soc_at_min", authority: "safety" };
	if (!input.adminEnabled) return { reason: "disabled", authority: "none" };
	if (input.externalEvAuthority || input.evConflictKind === "ev_external") {
		return { reason: "external_ev_authority", authority: "external_ev" };
	}
	if (input.holdPlanned || input.holdActive || input.evccBatteryModeHold) {
		return { reason: "battery_hold", authority: "battery_hold" };
	}
	if (input.evConflictKind === "ev_now" || input.evConflictKind === "ev_ems_grid") {
		return { reason: "ev_now_grid_charge", authority: "external_ev" };
	}
	if (input.evConflictKind) {
		return { reason: "ev_conflict", authority: "external_ev" };
	}
	if (isCompetingEmsBatteryAction(input)) {
		return { reason: "planned_battery_action", authority: "planned_battery" };
	}

	const priceKnown = input.priceNowCt != null && Number.isFinite(input.priceNowCt);
	if (!priceKnown) return { reason: "price_unknown", authority: "grid_balance" };
	/*
	 * Dieselbe Preisregel wie `battery_discharge_authority.ts` (Unified Planner) — keine
	 * zweite, unabhängig gepflegte Schwelle. `evaluateGridBalanceMinPrice` in grid_balance.ts.
	 * Bei belastbarer Economics entscheidet der Planner (kein 30-ct-Zweitgate).
	 */
	if (
		!input.economicsUsable &&
		!evaluateGridBalanceMinPrice({ minPriceCtPerKwh: input.priceMinCt, priceNowCt: input.priceNowCt }).passed
	) {
		return { reason: "price_below_minimum", authority: "grid_balance" };
	}

	return { reason: "", authority: "grid_balance" };
}

export function evaluateGridBalanceSafety(input: GridBalanceSafetyInput): GridBalanceSafetyResult {
	const holdDetected = input.holdPlanned || input.holdActive || input.evccBatteryModeHold;
	const evConflict = input.externalEvAuthority || input.evConflictKind !== "";
	const { reason, authority } = firstBlock(input);
	const enabled = input.adminEnabled;
	const priceKnown = input.priceNowCt != null && Number.isFinite(input.priceNowCt);
	const priceAllowed = input.economicsUsable
		? priceKnown
		: priceKnown && input.priceNowCt! >= input.priceMinCt;
	const policyAllowed = reason === "";
	const ready = policyAllowed;
	const executionReleased = GRID_BALANCE_EXECUTION_ENABLED || input.liveTestPermit === true;
	const writeAllowed =
		policyAllowed && executionReleased && input.globalLive && input.addonLive;
	const explain = formatGridBalanceExplain({
		enabled,
		blockReason: reason,
		priceNowCt: input.priceNowCt,
		priceMinCt: input.priceMinCt,
		gridImportW: 0,
	});
	return {
		enabled,
		ready,
		active: false,
		policyAllowed,
		writeAllowed,
		authority,
		blockReason: reason,
		holdDetected,
		evConflict,
		priceAllowed,
		explain,
	};
}

export function withGridImportExplain(
	result: GridBalanceSafetyResult,
	gridImportW: number,
	priceNowCt: number | null,
	priceMinCt: number,
): GridBalanceSafetyResult {
	return {
		...result,
		explain: formatGridBalanceExplain({
			enabled: result.enabled,
			blockReason: result.blockReason,
			priceNowCt,
			priceMinCt,
			gridImportW,
		}),
	};
}

/**
 * Ladestand am Puffer: Admin-Wert „Backup-Puffer im Normalbetrieb“ bzw. Hardware-Mindest-SOC (das Höhere).
 * Unbekannter Ladestand → sperren.
 */
export function gridBalanceSocAtFloor(socPct: number | null | undefined, bufferPct: number | null | undefined, minSocPct: number | null | undefined): boolean {
	if (socPct == null || !Number.isFinite(socPct)) return true;
	const floor = Math.max(bufferPct ?? 0, minSocPct ?? 0);
	return socPct <= floor;
}
