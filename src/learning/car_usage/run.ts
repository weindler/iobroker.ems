import { describeCarUsageDe, noteCarState, parseCarUsage, summarizeCarUsage, type CarUsageMemory } from "./model";

export const CAR_USAGE_STATES = {
	logJson: "learning.car_usage.log_json",
	summaryDe: "learning.car_usage.summary_de",
} as const;

type Host = {
	config?: unknown;
	getStateAsync: (id: string) => Promise<{ val?: unknown } | null | undefined>;
	setStateAsync: (id: string, state: { val: ioBroker.StateValue; ack: boolean }) => Promise<unknown>;
	log: { info: (m: string) => void };
};

let mem: CarUsageMemory | null = null;

/** Alle 60 s: Anstecken/Abstecken des Autos mitschreiben. */
export async function tickCarUsage(host: Host, nowMs: number = Date.now()): Promise<void> {
	const tz = String((host.config as Record<string, unknown> | undefined)?.intent_timezone || "Europe/Berlin");
	if (!mem) mem = parseCarUsage((await host.getStateAsync(CAR_USAGE_STATES.logJson))?.val);
	const conn = (await host.getStateAsync("addons.wallbox.status.evcc.connected"))?.val;
	const soc = (await host.getStateAsync("addons.wallbox.status.evcc.vehicle_soc_pct"))?.val;
	const r = noteCarState(mem, typeof conn === "boolean" ? conn : null, typeof soc === "number" ? soc : null, nowMs, tz);
	const changed = r.event !== null || r.mem.prevConnected !== mem.prevConnected;
	mem = r.mem;
	if (!changed) return;
	if (r.event) host.log.info(`Auto ${r.event.type === "plug" ? "angesteckt" : "abgesteckt"} (${r.event.soc ?? "?"} %)`);
	await host.setStateAsync(CAR_USAGE_STATES.logJson, { val: JSON.stringify(mem), ack: true });
	await host.setStateAsync(CAR_USAGE_STATES.summaryDe, { val: describeCarUsageDe(summarizeCarUsage(mem.events)), ack: true });
}
