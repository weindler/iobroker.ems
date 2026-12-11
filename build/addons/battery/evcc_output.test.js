"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const evcc_output_1 = require("./evcc_output");
(0, node_test_1.describe)("evcc-Batteriemodus", () => {
    (0, node_test_1.it)("Netzladen → charge, Hold/Reserve → hold, sonst nichts", () => {
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "grid_charge", energySource: "grid" }, externalAuthority: false }).mode, "charge");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "charge", energySource: "grid" }, externalAuthority: false }).mode, "charge");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "charge", energySource: "pv" }, externalAuthority: false }).mode, null);
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "hold", energySource: "unknown" }, externalAuthority: false }).mode, "hold");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "protect_reserve", energySource: "unknown" }, externalAuthority: false }).mode, "hold");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "self_consumption", energySource: "unknown" }, externalAuthority: false }).mode, null);
    });
    (0, node_test_1.it)("Netzladen stoppt beim Ladeziel und startet erst 2 Punkte darunter neu", () => {
        const base = { intent: { action: "grid_charge", energySource: "grid", targetSocPct: 34 }, externalAuthority: false };
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: 30, currentlyCharging: true }).mode, "charge");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: 34, currentlyCharging: true }).mode, null);
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: 95, currentlyCharging: true }).mode, null);
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: 33, currentlyCharging: false }).mode, null);
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: 32, currentlyCharging: false }).mode, "charge");
        strict_1.default.equal((0, evcc_output_1.decideEvccBatteryMode)({ ...base, socPct: null, currentlyCharging: false }).mode, "charge");
    });
    (0, node_test_1.it)("externe Steuerung (Tibber/evcc) → EMS schreibt nichts", () => {
        const d = (0, evcc_output_1.decideEvccBatteryMode)({ intent: { action: "hold", energySource: "unknown" }, externalAuthority: true });
        strict_1.default.equal(d.mode, null);
    });
    (0, node_test_1.it)("Änderung sofort, gleicher Modus nur als Keepalive, Freigabe einmalig", () => {
        let st = evcc_output_1.EVCC_OUTPUT_INITIAL;
        let r = (0, evcc_output_1.planEvccOutputStep)("hold", st, 1_000);
        strict_1.default.equal(r.write, "hold");
        st = r.next;
        r = (0, evcc_output_1.planEvccOutputStep)("hold", st, 1_000 + evcc_output_1.EVCC_MODE_KEEPALIVE_MS - 1);
        strict_1.default.equal(r.write, null);
        r = (0, evcc_output_1.planEvccOutputStep)("hold", st, 1_000 + evcc_output_1.EVCC_MODE_KEEPALIVE_MS);
        strict_1.default.equal(r.write, "hold");
        st = r.next;
        r = (0, evcc_output_1.planEvccOutputStep)(null, st, 100_000);
        strict_1.default.equal(r.write, "normal");
        st = r.next;
        r = (0, evcc_output_1.planEvccOutputStep)(null, st, 110_000);
        strict_1.default.equal(r.write, null);
    });
    (0, node_test_1.it)("nie geschrieben und nichts gewünscht → nichts", () => {
        strict_1.default.equal((0, evcc_output_1.planEvccOutputStep)(null, evcc_output_1.EVCC_OUTPUT_INITIAL, 5).write, null);
    });
    (0, node_test_1.it)("Select-Namen: neu ohne Optionen, sonst passend zur ha-evcc-Version", () => {
        strict_1.default.equal((0, evcc_output_1.evccSelectValueForMode)("normal"), "evccunknown");
        strict_1.default.equal((0, evcc_output_1.evccSelectValueForMode)("hold"), "holddischarge");
        strict_1.default.equal((0, evcc_output_1.evccSelectValueForMode)("charge"), "charge");
        const alt = ["null", "unknown", "normal", "hold", "charge", "holdcharge"];
        strict_1.default.equal((0, evcc_output_1.resolveEvccSelectValue)("normal", alt), "unknown");
        strict_1.default.equal((0, evcc_output_1.resolveEvccSelectValue)("hold", alt), "hold");
        const neu = ["null", "evccunknown", "normal", "holddischarge", "charge", "holdcharge"];
        strict_1.default.equal((0, evcc_output_1.resolveEvccSelectValue)("normal", neu), "evccunknown");
        strict_1.default.equal((0, evcc_output_1.resolveEvccSelectValue)("hold", neu), "holddischarge");
        strict_1.default.deepEqual((0, evcc_output_1.evccSelectOptionsFromObject)({ common: { states: { evccunknown: "x", charge: "y" } } })?.includes("evccunknown"), true);
        strict_1.default.equal((0, evcc_output_1.evccSelectOptionsFromObject)({ common: {} }), null);
    });
    (0, node_test_1.it)("Freigabe nur nach echtem Live-Write und schreibt unknown", async () => {
        (0, evcc_output_1.__resetEvccLiveOwnedForTest)();
        const sets = [];
        const host = {
            getForeignStateAsync: async () => ({ val: "charge", ack: true, ts: 0, lc: 0, from: "x" }),
            setForeignStateAsync: async (id, st) => {
                sets.push([id, st]);
            },
            log: { debug: () => undefined, warn: () => undefined, info: () => undefined, error: () => undefined },
        };
        // Nichts live geschrieben → keine Freigabe.
        strict_1.default.equal(await (0, evcc_output_1.releaseEvccBatteryModeIfOwned)(host, "hass.0.sel", "t"), false);
        strict_1.default.equal(sets.length, 0);
        // Dryrun-Write setzt keine Hoheit.
        await (0, evcc_output_1.writeEvccBatteryMode)(host, { stateId: "hass.0.sel", mode: "charge", live: false, reason: "t" });
        strict_1.default.equal((0, evcc_output_1.isEvccLiveOwned)(), false);
        // Live-Write charge → Hoheit, Freigabe schreibt unknown und löst sie wieder.
        await (0, evcc_output_1.writeEvccBatteryMode)(host, { stateId: "hass.0.sel", mode: "charge", live: true, reason: "t" });
        strict_1.default.equal((0, evcc_output_1.isEvccLiveOwned)(), true);
        strict_1.default.equal(await (0, evcc_output_1.releaseEvccBatteryModeIfOwned)(host, "hass.0.sel", "t"), true);
        strict_1.default.equal((0, evcc_output_1.isEvccLiveOwned)(), false);
        const last = sets[sets.length - 1];
        strict_1.default.equal(JSON.stringify(last[1]).includes("evccunknown"), true);
    });
});
