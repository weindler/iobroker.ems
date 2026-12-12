"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const config_1 = require("./config");
const mapping_1 = require("./mapping");
const direct_run_1 = require("./direct_run");
function fakeHost(values) {
    const writes = [];
    return {
        writes,
        getForeignStateAsync: async (id) => (id in values ? { val: values[id], ack: true, ts: 0, lc: 0, from: "" } : null),
        setForeignStateAsync: async (id, st) => {
            writes.push([id, st]);
            values[id] = st?.val ?? st;
        },
        log: { debug: () => { }, info: () => { }, warn: () => { }, error: () => { } },
    };
}
const adapterCfg = {
    bat_control_path: "direct",
    bat_operating_mode_target: "sonnen.0.configurations.EM_OperatingMode",
    bat_battery_charging_target: "sonnen.0.control.charge",
};
(0, node_test_1.describe)("runDirectOutput", () => {
    (0, node_test_1.beforeEach)(() => (0, direct_run_1.__resetDirectRunForTest)());
    (0, node_test_1.it)("Trockenlauf schreibt nie auf die Sonnen", async () => {
        const config = (0, config_1.batteryConfigFromAdapter)(adapterCfg);
        const table = (0, mapping_1.batteryMappingFromConfig)(adapterCfg);
        const host = fakeHost({ "sonnen.0.configurations.EM_USOC": 68, "sonnen.0.control.charge": 2377 });
        for (const [i, mode] of ["charge", "hold", "normal", "charge"].entries()) {
            await (0, direct_run_1.runDirectOutput)(host, {
                config,
                table,
                desired: { mode, chargeW: 4200, reasonDe: "" },
                socPct: 50,
                modeValue: 2,
                live: false,
                nowMs: 1_000_000 + i * 60_000,
            });
        }
        strict_1.default.equal(host.writes.length, 0);
        strict_1.default.equal(await (0, direct_run_1.releaseDirectIfOwned)(host, config, table, "test"), false);
        strict_1.default.equal(host.writes.length, 0);
    });
    (0, node_test_1.it)("Live: erst Handbetrieb, Freigabe setzt Eigenverbrauch und Puffer 10 % — Ladewert bleibt", async () => {
        const config = (0, config_1.batteryConfigFromAdapter)(adapterCfg);
        const table = (0, mapping_1.batteryMappingFromConfig)(adapterCfg);
        const vals = {
            "sonnen.0.configurations.EM_USOC": 10,
            "sonnen.0.control.charge": 2377,
            "sonnen.0.configurations.EM_OperatingMode": 2,
        };
        const host = fakeHost(vals);
        await (0, direct_run_1.runDirectOutput)(host, {
            config,
            table,
            desired: { mode: "charge", chargeW: 4200, reasonDe: "" },
            socPct: 50,
            modeValue: 2,
            live: true,
            nowMs: 1_000_000,
        });
        strict_1.default.deepEqual(host.writes.map((w) => w[0]), ["sonnen.0.configurations.EM_OperatingMode"]);
        await (0, direct_run_1.runDirectOutput)(host, {
            config,
            table,
            desired: { mode: "charge", chargeW: 4200, reasonDe: "" },
            socPct: 50,
            modeValue: 1,
            live: true,
            nowMs: 1_005_000,
        });
        strict_1.default.equal(host.writes[1][0], "sonnen.0.control.charge");
        strict_1.default.equal(await (0, direct_run_1.releaseDirectIfOwned)(host, config, table, "test"), true);
        strict_1.default.equal(vals["sonnen.0.configurations.EM_OperatingMode"], 2);
        strict_1.default.equal(vals["sonnen.0.control.charge"], 4200);
    });
});
