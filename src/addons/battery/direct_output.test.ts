import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DIRECT_OUTPUT_INITIAL,
	DIRECT_RECONNECT_GRACE_MS,
	DIRECT_REWRITE_MIN_MS,
	DIRECT_CHARGE_RESEND_MS,
	directChargePowerW,
	estimateChargeMinutes,
	evGridChargeNeedsHold,
	gentleChargeFactor,
	latchPlanMode,
	planHoldReasonDe,
	chargeWithEvW,
	planDirectOutputStep,
	sonnenDeviceFault,
	sonnenPrefixFromStateId,
	type DirectActual,
} from "./direct_output";

const cfg = { manualModeValue: 1, selfModeValue: 2, normalBackupBufferPct: 10 };
const base: DirectActual = {
	modeValue: 2,
	chargeSetpointW: 2377,
	backupBufferPct: 10,
	socPct: 50,
	reachable: true,
	deviceFault: false,
};

describe("Ladekurve", () => {
	it("Stufen wie im alten Skript", () => {
		assert.deepEqual(
			[0, 4, 5, 9, 10, 50, 89, 90, 94, 95, 97, 98, 100].map(gentleChargeFactor),
			[0.2, 0.2, 0.5, 0.5, 1, 1, 1, 0.5, 0.5, 0.3, 0.3, 0.2, 0.2],
		);
	});
	it("maximale Ladeleistung ist harte Obergrenze", () => {
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 50, gentle: true }), 4200);
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 96, gentle: true }), 1260);
		assert.equal(directChargePowerW({ maxChargeW: 4200, socPct: 99, gentle: false }), 4200);
		assert.equal(directChargePowerW({ maxChargeW: 0, socPct: 50, gentle: true }), 0);
	});
	it("Ladedauer mit Kurve ist länger als ohne", () => {
		const a = estimateChargeMinutes({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: true });
		const b = estimateChargeMinutes({ socFromPct: 10, socToPct: 100, capacityKwh: 9.4, maxChargeW: 4200, gentle: false });
		assert.ok(a > b, `${a} > ${b}`);
		assert.ok(b >= 115 && b <= 125, `ohne Kurve ~121 min, ist ${b}`);
	});
});

describe("planDirectOutputStep", () => {
	it("Laden: erst Modus, dann Wert", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "operating_mode", value: 1 }]);
		const s2 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1 },
			cfg,
			s1.next,
			5000,
		);
		assert.deepEqual(s2.writes, [{ kind: "charge_power", value: 4200 }]);
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1, chargeSetpointW: 4200 },
			cfg,
			s2.next,
			9000,
		);
		assert.deepEqual(s3.writes, []);
	});
	it("Modus wird nicht im Sekundentakt wiederholt", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 2000);
		assert.deepEqual(s2.writes, []);
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			base,
			cfg,
			s2.next,
			1000 + DIRECT_REWRITE_MIN_MS,
		);
		assert.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
	});
	it("Halten: Puffer = Ladestand, wird nach oben nachgezogen, nie nach unten", () => {
		const s1 = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 68 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, [{ kind: "backup_buffer", value: 68 }]);
		// Ladestand steigt durch PV — Puffer wird nachgezogen.
		const s2 = planDirectOutputStep(
			{ mode: "hold", chargeW: 0, reasonDe: "" },
			{ ...base, socPct: 72, backupBufferPct: 68 },
			cfg,
			s1.next,
			60_000,
		);
		assert.deepEqual(s2.writes, [{ kind: "backup_buffer", value: 72 }]);
		// Ladestand sinkt (z. B. Messrauschen) — Puffer bleibt oben.
		const s3 = planDirectOutputStep(
			{ mode: "hold", chargeW: 0, reasonDe: "" },
			{ ...base, socPct: 71, backupBufferPct: 72 },
			cfg,
			s2.next,
			120_000,
		);
		assert.deepEqual(s3.writes, []);
	});
	it("Halten aus Handbetrieb: erst zurück auf Eigenverbrauch", () => {
		const s = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, modeValue: 1 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
	});
	it("Normal: Puffer zurück auf 10 %, Ladewert wird nicht angefasst", () => {
		const s = planDirectOutputStep({ mode: "normal", chargeW: 0, reasonDe: "" }, { ...base, backupBufferPct: 68 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
		const ok = planDirectOutputStep({ mode: "normal", chargeW: 0, reasonDe: "" }, base, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(ok.writes, []);
	});
	it("Puffer nie unter 10 %", () => {
		const s = planDirectOutputStep({ mode: "hold", chargeW: 0, reasonDe: "" }, { ...base, socPct: 4, backupBufferPct: 50 }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "backup_buffer", value: 10 }]);
	});
	it("Sonnen nicht erreichbar: nichts schreiben, danach Wartezeit, dann Abgleich", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, { ...base, reachable: false }, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s1.writes, []);
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, base, cfg, s1.next, 91_000);
		assert.deepEqual(s2.writes, []);
		assert.deepEqual(s2.restartEpisode, { startMs: 1000, endMs: 91_000 });
		const s3 = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			base,
			cfg,
			s2.next,
			91_000 + DIRECT_RECONNECT_GRACE_MS,
		);
		assert.deepEqual(s3.writes, [{ kind: "operating_mode", value: 1 }]);
	});
	it("Störung: kein Laden, zurück auf Eigenverbrauch", () => {
		const s = planDirectOutputStep(
			{ mode: "charge", chargeW: 4200, reasonDe: "" },
			{ ...base, modeValue: 1, deviceFault: true },
			cfg,
			DIRECT_OUTPUT_INITIAL,
			1000,
		);
		assert.deepEqual(s.writes, [{ kind: "operating_mode", value: 2 }]);
	});
});

describe("Hilfsfunktionen", () => {
	it("Halten bei Schnellladen nur, wenn das Auto wirklich lädt", () => {
		assert.equal(evGridChargeNeedsHold({ evConflict: true, evCharging: true, evChargePowerW: 7000 }), true);
		assert.equal(evGridChargeNeedsHold({ evConflict: true, evCharging: false, evChargePowerW: 0 }), false);
		assert.equal(evGridChargeNeedsHold({ evConflict: false, evCharging: true, evChargePowerW: 7000 }), false);
	});
	it("Sonnen-Instanz und Störung", () => {
		assert.equal(sonnenPrefixFromStateId("sonnen.0.configurations.EM_OperatingMode"), "sonnen.0");
		assert.equal(sonnenDeviceFault({ dcShutdownReason: "Running", systemStatus: "OnGrid" }), false);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: "Critical BMS Alarm", systemStatus: "OnGrid" }), true);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: null, systemStatus: "OffGrid" }), true);
		assert.equal(sonnenDeviceFault({ dcShutdownReason: null, systemStatus: null }), false);
	});
});

describe("latchPlanMode (Viertelstunde)", () => {
	const Q = 15 * 60_000;
	const t0 = Date.UTC(2026, 11, 12, 14, 0); // 15:00 Ortszeit, Viertelstunden-Beginn
	it("erster Wechsel in der Viertelstunde gilt sofort, auch wenn der Plan ihn spät meldet", () => {
		const a = latchPlanMode(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(a.mode, "normal");
		// Plan meldet das Halten 15:00–15:15 erst um 15:02 → muss sofort halten.
		const b = latchPlanMode(a.latch, t0 + 2 * 60_000, { mode: "hold", reasonDe: "Halten." });
		assert.equal(b.mode, "hold");
	});
	it("zweiter Wechsel in derselben Viertelstunde wird bis zur nächsten aufgeschoben", () => {
		const a = latchPlanMode(null, t0 + 10_000, { mode: "normal", reasonDe: "Normal." });
		const b = latchPlanMode(a.latch, t0 + 60_000, { mode: "hold", reasonDe: "Halten." });
		const c = latchPlanMode(b.latch, t0 + 9 * 60_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(c.mode, "hold");
		assert.match(c.reasonDe, /nächsten Viertelstunde \(15:15 Uhr\)/);
		const d = latchPlanMode(c.latch, t0 + Q + 5_000, { mode: "normal", reasonDe: "Normal." });
		assert.equal(d.mode, "normal");
	});
	it("Laden beginnt und endet sofort", () => {
		const a = latchPlanMode(null, t0 + 60_000, { mode: "charge", reasonDe: "Laden." });
		const b = latchPlanMode(a.latch, t0 + 2 * 60_000, { mode: "normal", reasonDe: "Ziel erreicht." });
		assert.equal(b.mode, "normal");
		const c = latchPlanMode(b.latch, t0 + 3 * 60_000, { mode: "charge", reasonDe: "Laden." });
		assert.equal(c.mode, "charge");
	});
});

describe("planHoldReasonDe (Plan sagt Hold → wird geschrieben)", () => {
	it("jedes Hold-Signal der Planung führt zu Hold, auch wenn das Auto noch nicht lädt", () => {
		assert.match(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: true, holdPlanned: false }) ?? "", /Grid Rewards/);
		assert.match(planHoldReasonDe({ constraintHoldFresh: true, evChargeHold: false, holdPlanned: false }) ?? "", /Plan: Batterie halten/);
		assert.match(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: true }) ?? "", /Plan: Batterie halten/);
	});
	it("ohne Hold-Signal kein Hold", () => {
		assert.equal(planHoldReasonDe({ constraintHoldFresh: false, evChargeHold: false, holdPlanned: false }), null);
	});
});

describe("chargeWithEvW (Auto + Batterie gleichzeitig am Hausanschluss)", () => {
	it("kürzt auf den Rest des Hausanschlusses", () => {
		assert.equal(chargeWithEvW({ chargeW: 4200, evPowerW: 7400, gridLimitW: 11000 }), 2100);
	});
	it("ohne Rest kein Laden", () => {
		assert.equal(chargeWithEvW({ chargeW: 4200, evPowerW: 9500, gridLimitW: 11000 }), 0);
	});
	it("ohne bekannte Grenze keine Kürzung", () => {
		assert.equal(chargeWithEvW({ chargeW: 3000, evPowerW: 7400, gridLimitW: null }), 3000);
	});
});

describe("Ladebefehl wird auch bei altem gleichem Wert gesendet", () => {
	const manual: DirectActual = { ...base, modeValue: 1, chargeSetpointW: 4200 };
	it("nach EMS-Start trotz stehendem 4200-W-Wert", () => {
		const s = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		assert.deepEqual(s.writes, [{ kind: "charge_power", value: 4200 }]);
	});
	it("nicht in jedem Tick, aber erneut nach 5 Minuten", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, s1.next, 1000 + 60_000);
		assert.deepEqual(s2.writes, []);
		const s3 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, s2.next, 1000 + DIRECT_CHARGE_RESEND_MS);
		assert.deepEqual(s3.writes, [{ kind: "charge_power", value: 4200 }]);
	});
	it("nach einem Moduswechsel wird der Befehl neu gesendet", () => {
		const s1 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, DIRECT_OUTPUT_INITIAL, 1000);
		const st = { ...s1.next, lastWriteMs: { ...s1.next.lastWriteMs, operating_mode: 1000 + 40_000 } };
		const s2 = planDirectOutputStep({ mode: "charge", chargeW: 4200, reasonDe: "" }, manual, cfg, st, 1000 + 80_000);
		assert.deepEqual(s2.writes, [{ kind: "charge_power", value: 4200 }]);
	});
});
