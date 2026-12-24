"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const allowlist_js_1 = require("./allowlist.js");
const cleanup_js_1 = require("./cleanup.js");
const ensure_states_js_1 = require("../addons/air_conditioning/runtime/ensure_states.js");
const mapping_sync_js_1 = require("../mapping_sync.js");
const mapping_config_js_1 = require("../addons/air_conditioning/mapping_config.js");
const constants_js_1 = require("../addons/air_conditioning/constants.js");
const ensure_states_js_2 = require("../addons/wallbox/vehicles/ensure_states.js");
const normalize_js_1 = require("../addons/wallbox/vehicles/normalize.js");
const config_js_1 = require("../addons/wallbox/vehicles/config.js");
const ensure_states_js_3 = require("../addons/wallbox/ev_foundation/ensure_states.js");
const ensure_states_js_4 = require("../learning/pv_horizon/ensure_states.js");
// ensure/normalize kept only to plant legacy fat trees for purge assertions
class FakeCleanupHost {
    namespace = "ems.0";
    objects = new Map();
    config;
    deleted = [];
    constructor(config = {}) {
        this.config = config;
    }
    log = {
        info: () => undefined,
        warn: () => undefined,
        debug: () => undefined,
    };
    async setObjectNotExistsAsync(id, obj) {
        if (!this.objects.has(id)) {
            this.objects.set(id, { ...obj, _id: id });
        }
    }
    async getStateAsync() {
        return null;
    }
    async setStateAsync() {
        /* noop */
    }
    async getObjectAsync(id) {
        return this.objects.get(id) ?? null;
    }
    async delObjectAsync(id, options) {
        this.deleted.push(id);
        if (options?.recursive) {
            const prefix = `${id}.`;
            for (const key of [...this.objects.keys()]) {
                if (key === id || key.startsWith(prefix)) {
                    this.objects.delete(key);
                }
            }
            return;
        }
        this.objects.delete(id);
    }
    listRelativeObjectIds() {
        return [...this.objects.keys()];
    }
}
(0, node_test_1.describe)("surface cleanup allowlist", () => {
    (0, node_test_1.it)("keeps published PV-horizon raw values after ensure and cleanup", async () => {
        const host = new FakeCleanupHost({});
        await (0, ensure_states_js_4.ensurePvHorizonStates)(host);
        const publicRawIds = [
            "learning.pv_horizon.total_7d_raw_kwh",
            ...Array.from({ length: 7 }, (_, index) => `learning.pv_horizon.day${index + 1}.raw_kwh`),
        ];
        for (const id of publicRawIds) {
            strict_1.default.equal(host.objects.has(id), true, `${id} must be ensured`);
            strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)(id), false, `${id} must not be cleanup ballast`);
        }
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        for (const id of publicRawIds) {
            strict_1.default.equal(host.objects.has(id), true, `${id} must survive cleanup`);
        }
    });
    (0, node_test_1.it)("keeps every public EV-foundation state after ensure and cleanup", async () => {
        const host = new FakeCleanupHost({});
        await (0, ensure_states_js_3.ensureWallboxEvFoundationStates)(host);
        for (const id of ensure_states_js_3.WALLBOX_EV_FOUNDATION_PUBLIC_STATE_IDS) {
            strict_1.default.equal(host.objects.has(id), true, `${id} must be ensured`);
            strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)(id), false, `${id} must not be cleanup ballast`);
        }
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        for (const id of ensure_states_js_3.WALLBOX_EV_FOUNDATION_PUBLIC_STATE_IDS) {
            strict_1.default.equal(host.objects.has(id), true, `${id} must survive cleanup`);
        }
    });
    (0, node_test_1.it)("keeps public grid_balance policy_excluded states (not cleanup ballast)", () => {
        // Regression: ensureBatteryArchitectureStates creates these via BATTERY_PUBLIC_STATE_IDS;
        // Phase-C2 surface cleanup must not delete them before the first grid_balance setState.
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.grid_balance.policy_excluded_load_w"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.grid_balance.policy_excluded_reason_de"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.grid_balance.requested_power_w"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.grid_balance.requested_discharge_w"), false);
        // Ballast sibling under grid_balance remains purgeable.
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.grid_balance.mirror_follows_admin"), true);
    });
    (0, node_test_1.it)("keeps published price-learning metrics (not cleanup ballast)", () => {
        for (const id of [
            "learning.price_learning.avg_price_90d",
            "learning.price_learning.volatility_30d",
            "learning.price_learning.coverage_pct",
        ]) {
            strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)(id), false, `${id} must survive cleanup`);
        }
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("learning.price_learning.missing_days"), true);
    });
    (0, node_test_1.it)("allows AC/vehicle roots and lean planner purge roots", () => {
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.air_conditioning.units.unit_3"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.air_conditioning.mapping.unit_2_cmd_switch_on"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.air_conditioning.mapping.unit_3_cmd_switch_on.enabled"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.wallbox.vehicles.ford_explorer"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.authority"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.takeover"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.coordinator"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.intent.forecast_plan"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.intent.daily_plan"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.intent.allocation"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.intent.allocation.wallbox.plan_json"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("learning.persistence.pv_bias_daily_json"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("learning.persistence.files_present"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.sensorics"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.sensorics.enabled"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.wallbox.mapping.evcc_connected.allowed_values"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("info.backup.export_register_ready"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.wallbox.runtime.dispatch_intent_json"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.wallbox.runtime.connected"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.wallbox.runtime.detail_json"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("addons.battery.mapping.soc_pct.target_state"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("planner.intent.forecast_plan.plan_json"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("learning.thermal_boiler.history_json"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("user_intent.resolved_all_json"), true);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("user_intent.wallbox.resolved_json"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("ems.0.addons.air_conditioning.units.unit_1"), false);
        strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)("alias.0.foo"), false);
    });
});
(0, node_test_1.describe)("dynamic surface ensure + cleanup", () => {
    (0, node_test_1.it)("fresh install creates only technical power states for empty AC slots", async () => {
        const host = new FakeCleanupHost({});
        await (0, mapping_sync_js_1.ensureAddonMappingStates)(host, constants_js_1.AC_ADDON_ID, (0, mapping_config_js_1.acMappingCommandsForConfiguredUnits)(host.config));
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(host);
        const unitKeys = [...host.objects.keys()].filter((k) => k.startsWith("addons.air_conditioning.units.unit_"));
        strict_1.default.equal(unitKeys.length, 10);
        strict_1.default.ok(host.objects.has("addons.air_conditioning.units"));
        strict_1.default.ok(host.objects.has("addons.air_conditioning.runtime"));
    });
    (0, node_test_1.it)("creates only enabled units, not disabled with leftover mappings", async () => {
        const host = new FakeCleanupHost({
            ac_u1_enabled: true,
            ac_u2_enabled: true,
            ac_u3_enabled: false,
            ac_u3_feedback_switch_target: "smartthings.0.x.switch",
        });
        await (0, mapping_sync_js_1.ensureAddonMappingStates)(host, constants_js_1.AC_ADDON_ID, (0, mapping_config_js_1.acMappingCommandsForConfiguredUnits)(host.config));
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(host);
        strict_1.default.ok(host.objects.has("addons.air_conditioning.units.unit_1"));
        strict_1.default.ok(host.objects.has("addons.air_conditioning.units.unit_2"));
        strict_1.default.equal(host.objects.has("addons.air_conditioning.units.unit_3.allocated_power_w"), true);
        strict_1.default.equal(host.objects.has("addons.air_conditioning.units.unit_3.estimated_power_w"), false);
    });
    (0, node_test_1.it)("upgrade cleanup preserves technical AC power states and removes unused mappings", async () => {
        const host = new FakeCleanupHost({});
        // Simulate pre-4B1 over-ensure
        await (0, mapping_sync_js_1.ensureAddonMappingStates)(host, constants_js_1.AC_ADDON_ID, (0, mapping_config_js_1.acMappingCommands)());
        await (0, ensure_states_js_1.ensureAcRuntimeStates)({
            ...host,
            config: undefined,
            setObjectNotExistsAsync: host.setObjectNotExistsAsync.bind(host),
        }, { unitIndexes: [1, 2, 3, 4, 5] });
        strict_1.default.ok(host.objects.has("addons.air_conditioning.units.unit_5"));
        strict_1.default.ok(host.objects.has("addons.air_conditioning.mapping.unit_5_cmd_switch_on.enabled"));
        host.config = { ac_u1_enabled: true };
        const first = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(first.deleted > 0);
        strict_1.default.ok(host.objects.has("addons.air_conditioning.units.unit_1"));
        strict_1.default.equal(host.objects.has("addons.air_conditioning.units.unit_5.allocated_power_w"), true);
        strict_1.default.equal(host.objects.has("addons.air_conditioning.mapping.unit_5_cmd_switch_on.enabled"), false);
        strict_1.default.equal(host.objects.has("addons.air_conditioning.mapping.unit_1_cmd_switch_on.enabled"), false);
        strict_1.default.equal(host.objects.has("addons.air_conditioning.mapping.unit_3_cmd_cleaning_mode.target_state"), false);
        const before = host.objects.size;
        const second = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.equal(second.deleted, 0);
        strict_1.default.equal(host.objects.size, before);
    });
    (0, node_test_1.it)("preserves the technical power state of a disabled unit", async () => {
        const host = new FakeCleanupHost({
            ac_u1_enabled: false,
            ac_u1_room_temp_target: "temp.0.x",
        });
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(host, { unitIndexes: [1] });
        const stats = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.equal(host.objects.has("addons.air_conditioning.units.unit_1.allocated_power_w"), true);
        strict_1.default.equal(host.deleted.includes("addons.air_conditioning.units.unit_1"), false);
        strict_1.default.ok(stats.skippedReasons.ac_allocated_power_kept >= 1);
    });
    (0, node_test_1.it)("empty vehicle mini-map creates no profile folders; legacy fat trees are purged", async () => {
        const host = new FakeCleanupHost({ wb_vehicle_map: [] });
        strict_1.default.equal([...host.objects.keys()].some((k) => /^addons\.wallbox\.vehicles\.[^./]+$/.test(k)), false);
        const { profiles } = (0, normalize_js_1.normalizeWallboxVehicleProfiles)((0, config_js_1.wallboxVehicleProfilesConfigFromAdapter)({
            wb_vehicle_profiles: [{ vehicle_id: "old_car", display_name: "Old", enabled: false }],
        }).profiles, new Date().toISOString());
        await (0, ensure_states_js_2.ensureWallboxVehicleProfileStates)(host, profiles);
        strict_1.default.ok(host.objects.has("addons.wallbox.vehicles.old_car"));
        host.config = { wb_vehicle_map: [] };
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.equal(host.objects.has("addons.wallbox.vehicles.old_car"), false);
    });
    (0, node_test_1.it)("purges legacy fat vehicle folders even if mini-map has entries", async () => {
        const cfg = {
            wb_vehicle_map: [{ evcc_vehicle_id: "garage", display_name: "Garage", enabled: true }],
        };
        const host = new FakeCleanupHost(cfg);
        const { profiles } = (0, normalize_js_1.normalizeWallboxVehicleProfiles)((0, config_js_1.wallboxVehicleProfilesConfigFromAdapter)({
            wb_vehicle_profiles: [{ vehicle_id: "garage_car", display_name: "Garage", enabled: false }],
        }).profiles, new Date().toISOString());
        await (0, ensure_states_js_2.ensureWallboxVehicleProfileStates)(host, profiles);
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.equal(host.objects.has("addons.wallbox.vehicles.garage_car"), false);
    });
    (0, node_test_1.it)("never deletes compatibility prefixes even if present", async () => {
        const host = new FakeCleanupHost({});
        await host.setObjectNotExistsAsync("planner.intent.allocation.wallbox.plan_json", {
            type: "state",
            common: { name: "x", type: "string", role: "json", read: true, write: false },
            native: {},
        });
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(host.objects.has("planner.intent.allocation.wallbox.plan_json"));
    });
    (0, node_test_1.it)("state budget: configured-only AC ensure is smaller than full 5-slot ensure", async () => {
        const empty = new FakeCleanupHost({});
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(empty);
        const emptyCount = empty.objects.size;
        const one = new FakeCleanupHost({ ac_u1_enabled: true });
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(one);
        const oneCount = one.objects.size;
        const legacy = new FakeCleanupHost({});
        await (0, mapping_sync_js_1.ensureAddonMappingStates)(legacy, constants_js_1.AC_ADDON_ID, (0, mapping_config_js_1.acMappingCommands)());
        await (0, ensure_states_js_1.ensureAcRuntimeStates)(legacy, { unitIndexes: [1, 2, 3, 4, 5] });
        const legacyCount = legacy.objects.size;
        strict_1.default.ok(emptyCount < oneCount);
        strict_1.default.ok(oneCount < legacyCount);
        const savingsVsLegacy = legacyCount - emptyCount;
        strict_1.default.ok(savingsVsLegacy >= 150, `expected large placeholder savings, got ${savingsVsLegacy} (empty=${emptyCount} one=${oneCount} legacy=${legacyCount})`);
    });
    (0, node_test_1.it)("purges stub addon leaves and mapping allowed_values", async () => {
        const host = new FakeCleanupHost({});
        await host.setObjectNotExistsAsync("addons.sensorics.enabled", {
            type: "state",
            common: { name: "x", type: "boolean", role: "switch", read: true, write: true },
            native: {},
        });
        await host.setObjectNotExistsAsync("addons.wallbox.mapping.evcc_connected.allowed_values", {
            type: "state",
            common: { name: "x", type: "string", role: "json", read: true, write: true },
            native: {},
        });
        const stats = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(stats.deleted >= 2);
        strict_1.default.equal(host.objects.has("addons.sensorics.enabled"), false);
        strict_1.default.equal(host.objects.has("addons.wallbox.mapping.evcc_connected.allowed_values"), false);
    });
    (0, node_test_1.it)("purges legacy info.backup into single backup.* tree", async () => {
        const host = new FakeCleanupHost({});
        await host.setObjectNotExistsAsync("info.backup", {
            type: "channel",
            common: { name: "legacy" },
            native: {},
        });
        await host.setObjectNotExistsAsync("info.backup.export_register_ready", {
            type: "state",
            common: { name: "x", type: "boolean", role: "indicator", read: true, write: false },
            native: {},
        });
        const stats = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(stats.deleted >= 1);
        strict_1.default.equal(host.objects.has("info.backup"), false);
        strict_1.default.equal(host.objects.has("info.backup.export_register_ready"), false);
    });
    (0, node_test_1.it)("purges wallbox runtime ballast and user_intent diag mirrors", async () => {
        const host = new FakeCleanupHost({});
        await host.setObjectNotExistsAsync("addons.wallbox.runtime.dispatch_intent_json", {
            type: "state",
            common: { name: "x", type: "string", role: "json", read: true, write: false },
            native: {},
        });
        await host.setObjectNotExistsAsync("addons.wallbox.runtime.active_vehicle_snapshot_json", {
            type: "state",
            common: { name: "x", type: "string", role: "json", read: true, write: false },
            native: {},
        });
        await host.setObjectNotExistsAsync("user_intent.resolved_all_json", {
            type: "state",
            common: { name: "x", type: "string", role: "json", read: true, write: false },
            native: {},
        });
        await host.setObjectNotExistsAsync("user_intent.wallbox.sources", {
            type: "channel",
            common: { name: "sources" },
            native: {},
        });
        const stats = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(stats.deleted >= 3);
        strict_1.default.equal(host.objects.has("addons.wallbox.runtime.dispatch_intent_json"), false);
        strict_1.default.equal(host.objects.has("addons.wallbox.runtime.active_vehicle_snapshot_json"), false);
        strict_1.default.equal(host.objects.has("user_intent.resolved_all_json"), false);
        strict_1.default.equal(host.objects.has("user_intent.wallbox.sources"), false);
    });
    (0, node_test_1.it)("purges lean planner shadow roots but keeps daily/forecast/allocation", async () => {
        const host = new FakeCleanupHost({});
        for (const root of ["planner.authority", "planner.takeover", "planner.coordinator"]) {
            await host.setObjectNotExistsAsync(root, {
                type: "channel",
                common: { name: root },
                native: {},
            });
            await host.setObjectNotExistsAsync(`${root}.leaf`, {
                type: "state",
                common: { name: "leaf", type: "string", role: "text", read: true, write: false },
                native: {},
            });
        }
        for (const root of [
            "planner.intent.forecast_plan",
            "planner.intent.daily_plan",
            "planner.intent.allocation",
        ]) {
            await host.setObjectNotExistsAsync(root, {
                type: "channel",
                common: { name: root },
                native: {},
            });
            await host.setObjectNotExistsAsync(`${root}.status`, {
                type: "state",
                common: { name: "status", type: "string", role: "text", read: true, write: false },
                native: {},
            });
        }
        await host.setObjectNotExistsAsync("planner.intent.supply.grid.price_now", {
            type: "state",
            common: { name: "price", type: "number", role: "value", read: true, write: false },
            native: {},
        });
        const stats = await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.ok(stats.deleted >= 3);
        strict_1.default.equal(host.objects.has("planner.authority"), false);
        strict_1.default.equal(host.objects.has("planner.takeover.leaf"), false);
        strict_1.default.equal(host.objects.has("planner.coordinator"), false);
        strict_1.default.equal(host.objects.has("planner.intent.forecast_plan.status"), true);
        strict_1.default.equal(host.objects.has("planner.intent.daily_plan.status"), true);
        strict_1.default.equal(host.objects.has("planner.intent.allocation.status"), true);
        strict_1.default.equal(host.objects.has("planner.intent.supply.grid.price_now"), true);
    });
    (0, node_test_1.it)("keeps grid_balance policy_excluded states after ensure + surface cleanup", async () => {
        const { ensureBatteryArchitectureStates } = await import("../addons/battery/ensure_states.js");
        const host = new FakeCleanupHost({});
        await ensureBatteryArchitectureStates(host);
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.policy_excluded_load_w"), true);
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.policy_excluded_reason_de"), true);
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.requested_power_w"), true);
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.requested_discharge_w"), true);
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.policy_excluded_load_w"), true, "policy_excluded_load_w must survive Phase-C2 cleanup");
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.policy_excluded_reason_de"), true, "policy_excluded_reason_de must survive Phase-C2 cleanup");
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.requested_power_w"), true, "requested_power_w must survive Phase-C2 cleanup");
        strict_1.default.equal(host.objects.has("addons.battery.grid_balance.requested_discharge_w"), true, "requested_discharge_w must survive Phase-C2 cleanup");
        strict_1.default.equal(host.deleted.includes("addons.battery.grid_balance.policy_excluded_load_w"), false);
        strict_1.default.equal(host.deleted.includes("addons.battery.grid_balance.policy_excluded_reason_de"), false);
        strict_1.default.equal(host.deleted.includes("addons.battery.grid_balance.requested_power_w"), false);
        strict_1.default.equal(host.deleted.includes("addons.battery.grid_balance.requested_discharge_w"), false);
    });
    (0, node_test_1.it)("creates and preserves price bridge runtime states before planner writes", async () => {
        const { ensureBatteryArchitectureStates, BAT } = await import("../addons/battery/ensure_states.js");
        const host = new FakeCleanupHost({});
        await ensureBatteryArchitectureStates(host);
        const ids = [BAT.runtime.priceHoldUntilIso, BAT.runtime.priceHoldHeartbeatIso, BAT.runtime.priceTargetSocPct];
        for (const id of ids) {
            strict_1.default.equal(host.objects.has(id), true, `${id} must exist before first write`);
            strict_1.default.equal((0, allowlist_js_1.isAllowlistedCleanupRelativeId)(id), false, `${id} must not be cleanup ballast`);
        }
        await (0, cleanup_js_1.runDynamicSurfaceCleanup)(host);
        for (const id of ids)
            strict_1.default.equal(host.objects.has(id), true, `${id} must survive cleanup`);
    });
});
const ensure_states_1 = require("../addons/battery/ensure_states");
const allowlist_1 = require("./allowlist");
(0, node_test_1.describe)("Aufräumen löscht keine öffentlichen Batterie-Datenpunkte (Fall 24.12.: price_topoff_until_iso)", () => {
    (0, node_test_1.it)("jeder öffentliche Batterie-Datenpunkt bleibt", () => {
        const purged = [...ensure_states_1.BATTERY_PUBLIC_STATE_IDS].filter((id) => (0, allowlist_1.isAllowlistedCleanupRelativeId)(id));
        strict_1.default.deepEqual(purged, []);
    });
});
