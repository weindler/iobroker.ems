import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import { batteryConfigFromAdapter } from "./config";
import { batteryMappingFromConfig } from "./mapping";
import { __resetDirectRunForTest, releaseDirectIfOwned, runDirectOutput } from "./direct_run";

function fakeHost(values: Record<string, unknown>) {
	const writes: Array<[string, unknown]> = [];
	return {
		writes,
		getForeignStateAsync: async (id: string) => (id in values ? { val: values[id], ack: true, ts: 0, lc: 0, from: "" } : null),
		setForeignStateAsync: async (id: string, st: unknown) => {
			writes.push([id, st]);
			values[id] = (st as { val?: unknown })?.val ?? st;
		},
		log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
	};
}

const adapterCfg = {
	bat_control_path: "direct",
	bat_operating_mode_target: "sonnen.0.configurations.EM_OperatingMode",
	bat_battery_charging_target: "sonnen.0.control.charge",
};

describe("runDirectOutput", () => {
	beforeEach(() => __resetDirectRunForTest());
	it("Trockenlauf schreibt nie auf die Sonnen", async () => {
		const config = batteryConfigFromAdapter(adapterCfg);
		const table = batteryMappingFromConfig(adapterCfg);
		const host = fakeHost({ "sonnen.0.configurations.EM_USOC": 68, "sonnen.0.control.charge": 2377 });
		for (const [i, mode] of (["charge", "hold", "normal", "charge"] as const).entries()) {
			await runDirectOutput(host as never, {
				config,
				table,
				desired: { mode, chargeW: 4200, reasonDe: "" },
				socPct: 50,
				modeValue: 2,
				live: false,
				nowMs: 1_000_000 + i * 60_000,
			});
		}
		assert.equal(host.writes.length, 0);
		assert.equal(await releaseDirectIfOwned(host as never, config, table, "test"), false);
		assert.equal(host.writes.length, 0);
	});
	it("Live: erst Handbetrieb, Freigabe setzt Eigenverbrauch und Puffer 10 % — Ladewert bleibt", async () => {
		const config = batteryConfigFromAdapter(adapterCfg);
		const table = batteryMappingFromConfig(adapterCfg);
		const vals: Record<string, unknown> = {
			"sonnen.0.configurations.EM_USOC": 10,
			"sonnen.0.control.charge": 2377,
			"sonnen.0.configurations.EM_OperatingMode": 2,
		};
		const host = fakeHost(vals);
		await runDirectOutput(host as never, {
			config,
			table,
			desired: { mode: "charge", chargeW: 4200, reasonDe: "" },
			socPct: 50,
			modeValue: 2,
			live: true,
			nowMs: 1_000_000,
		});
		assert.deepEqual(host.writes.map((w) => w[0]), ["sonnen.0.configurations.EM_OperatingMode"]);
		await runDirectOutput(host as never, {
			config,
			table,
			desired: { mode: "charge", chargeW: 4200, reasonDe: "" },
			socPct: 50,
			modeValue: 1,
			live: true,
			nowMs: 1_005_000,
		});
		assert.equal(host.writes[1]![0], "sonnen.0.control.charge");
		assert.equal(await releaseDirectIfOwned(host as never, config, table, "test"), true);
		assert.equal(vals["sonnen.0.configurations.EM_OperatingMode"], 2);
		assert.equal(vals["sonnen.0.control.charge"], 4200);
	});
});
