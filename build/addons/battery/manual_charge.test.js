"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const manual_charge_1 = require("./manual_charge");
(0, node_test_1.describe)("decideManualCharge", () => {
    (0, node_test_1.it)("aus: nichts tun", () => {
        const d = (0, manual_charge_1.decideManualCharge)({ enabled: false, targetSocPct: 80, socPct: 30 });
        strict_1.default.deepEqual([d.charge, d.reset], [false, false]);
    });
    (0, node_test_1.it)("an und unter Ziel: laden", () => {
        const d = (0, manual_charge_1.decideManualCharge)({ enabled: true, targetSocPct: 80, socPct: 30 });
        strict_1.default.deepEqual([d.charge, d.reset], [true, false]);
    });
    (0, node_test_1.it)("Ziel erreicht: stoppen und Schalter zurücksetzen", () => {
        const d = (0, manual_charge_1.decideManualCharge)({ enabled: true, targetSocPct: 80, socPct: 80 });
        strict_1.default.deepEqual([d.charge, d.reset], [false, true]);
    });
    (0, node_test_1.it)("ungültiges Ziel: nicht laden, zurücksetzen", () => {
        const d = (0, manual_charge_1.decideManualCharge)({ enabled: true, targetSocPct: 5, socPct: 30 });
        strict_1.default.deepEqual([d.charge, d.reset], [false, true]);
    });
    (0, node_test_1.it)("Ladestand unbekannt: nicht laden, Schalter bleibt", () => {
        const d = (0, manual_charge_1.decideManualCharge)({ enabled: true, targetSocPct: 80, socPct: null });
        strict_1.default.deepEqual([d.charge, d.reset], [false, false]);
    });
});
