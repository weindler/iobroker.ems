import { asNum } from "../../ems_light/state_util";
import { ensureChannel, ensureStates, type StateDef } from "../../ems_light/state_util";
import { intentAdminConfigFromAdapter } from "../../intent/config";
import { WB_EVCC_BATTERY_MODE } from "../../addons/wallbox/evcc_config";
import { setStateIfChanged } from "../../policy/core/state_write";
import type { ContributionsReadHost } from "../contributions/read";
import { appendEntry, summarize, type ReportEntry } from "./battery_report";

const LOG_ID = "operator.report.battery_log_json";
const SUMMARY_ID = "operator.report.battery_summary_de";
const DEFAULT_EVCC_MODE_ID = "evcc.0.status.batteryMode";
/** Mindestabstand zwischen zwei Läufen (der Plan-Takt ist deutlich häufiger). */
const RUN_GAP_MS = 5 * 60_000;

let ready = false;
let log: ReportEntry[] = [];
let lastRunMs = 0;

export function resetBatteryReportForTest(): void {
	ready = false;
	log = [];
	lastRunMs = 0;
}

async function ensure(host: ContributionsReadHost): Promise<void> {
	await ensureChannel(host, "operator.report", "EMS-Light Berichte");
	const defs: StateDef[] = [
		{
			id: SUMMARY_ID,
			common: { name: "Batterie-Bericht: Plan gegen Ergebnis der Nacht", type: "string", role: "text", read: true, write: false, def: "" },
		},
		{
			id: LOG_ID,
			common: { name: "Batterie-Bericht: Verlauf (JSON, 48 h)", type: "string", role: "json", read: true, write: false, def: "[]" },
		},
	];
	await ensureStates(host, defs);
	try {
		const raw = (await host.getStateAsync(LOG_ID))?.val;
		if (typeof raw === "string" && raw.startsWith("[")) {
			const parsed = JSON.parse(raw) as ReportEntry[];
			if (Array.isArray(parsed)) log = parsed;
		}
	} catch {
		log = [];
	}
	ready = true;
}

async function readStr(host: ContributionsReadHost, id: string): Promise<string | null> {
	try {
		const v = (await host.getStateAsync(id))?.val;
		return v === null || v === undefined || v === "" ? null : String(v);
	} catch {
		return null;
	}
}

async function readNum(host: ContributionsReadHost, id: string): Promise<number | null> {
	try {
		return asNum((await host.getStateAsync(id))?.val);
	} catch {
		return null;
	}
}

async function readEvccMode(host: ContributionsReadHost): Promise<string | null> {
	const cfg = host.config as Record<string, unknown> | undefined;
	const id = typeof cfg?.[WB_EVCC_BATTERY_MODE] === "string" && cfg[WB_EVCC_BATTERY_MODE] ? String(cfg[WB_EVCC_BATTERY_MODE]) : DEFAULT_EVCC_MODE_ID;
	try {
		const st = (await host.getForeignStateAsync?.(id)) ?? (await host.getStateAsync(id));
		const v = st?.val;
		return v === null || v === undefined || v === "" ? null : String(v);
	} catch {
		return null;
	}
}

type PlanSlot = { energySource?: string; allocatedEnergyKwh?: number; slot?: { startIso?: string } };

async function readGridPlan(host: ContributionsReadHost, nowMs: number): Promise<Array<[string, number]>> {
	const raw = await readStr(host, "planner.intent.allocation.battery.plan_json");
	if (!raw) return [];
	try {
		let o: unknown = JSON.parse(raw);
		if (o && typeof o === "object" && !Array.isArray(o) && "slots" in o) o = (o as { slots: unknown }).slots;
		if (!Array.isArray(o)) return [];
		const out: Array<[string, number]> = [];
		for (const s of o as PlanSlot[]) {
			const start = s.slot?.startIso;
			const kwh = s.allocatedEnergyKwh;
			if (s.energySource !== "grid" || !start || typeof kwh !== "number" || !(kwh > 0)) continue;
			if (Date.parse(start) + 15 * 60_000 <= nowMs) continue;
			out.push([start, Math.round(kwh * 1000) / 1000]);
			if (out.length >= 24) break;
		}
		return out;
	} catch {
		return [];
	}
}

/** Sichert alle ~15 min Plan und Ist; baut daraus den lesbaren Bericht. Fehler blockieren nie den Plan. */
export async function runBatteryReportTick(host: ContributionsReadHost, now: Date = new Date()): Promise<void> {
	const nowMs = now.getTime();
	if (ready && nowMs - lastRunMs < RUN_GAP_MS) return;
	lastRunMs = nowMs;
	try {
		if (!ready) await ensure(host);
		const entry: ReportEntry = {
			t: now.toISOString(),
			soc: await readNum(host, "live.battery.soc_pct"),
			evcc: await readEvccMode(host),
			ems: await readStr(host, "addons.battery.mode"),
			why: await readStr(host, "addons.battery.runtime.decision_source"),
			price: await readNum(host, "live.price.now_ct_per_kwh"),
			plan: await readGridPlan(host, nowMs),
			snow: await readNum(host, "learning.pv_bias.snow_factor"),
			pv: await readNum(host, "learning.pv_bias.actual_today_kwh"),
			topoff: await readNum(host, "learning.battery_runtime.topoff_days_remaining"),
		};
		const planReason = (await readStr(host, "planner.intent.daily_plan.reason_de"))?.slice(0, 300) ?? null;
		const lastBr = [...log].reverse().find((x) => x.br != null)?.br ?? null;
		if (planReason && planReason !== lastBr) entry.br = planReason;
		const next = appendEntry(log, entry, nowMs);
		const tz = intentAdminConfigFromAdapter(host.config).timezone;
		if (next !== log) {
			log = next;
			await setStateIfChanged(host, LOG_ID, JSON.stringify(log));
		}
		await setStateIfChanged(host, SUMMARY_ID, summarize(log, nowMs, tz));
	} catch (e) {
		host.log?.warn?.(`battery report: ${e instanceof Error ? e.message : String(e)}`);
	}
}
