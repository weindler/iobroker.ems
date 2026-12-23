"use strict";
/**
 * Score-basierte iterative Unified-Allocation — kein fester Add-on-Phasen-Order.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.EPS = exports.SLOT_H = exports.IMMERSION_HARD_CONSUMER_ID = exports.IMMERSION_SOFT_CONSUMER_ID = void 0;
exports.projectedSocAt = projectedSocAt;
exports.energyFromPowerW = energyFromPowerW;
exports.powerFromEnergyKwh = powerFromEnergyKwh;
exports.buildSlots = buildSlots;
exports.allocatedInSlotKwh = allocatedInSlotKwh;
exports.immersionAllocatedInSlotKwh = immersionAllocatedInSlotKwh;
exports.wallboxAllocatedInSlotKwh = wallboxAllocatedInSlotKwh;
exports.climateSharedGroupElectricalKwh = climateSharedGroupElectricalKwh;
exports.pushAlloc = pushAlloc;
exports.takePv = takePv;
exports.hardPvConsumersFromInput = hardPvConsumersFromInput;
exports.scoreCandidate = scoreCandidate;
exports.runScoreBasedAllocation = runScoreBasedAllocation;
const mode_policy_1 = require("../../../planner/mode_policy");
const run_1 = require("../../../learning/energyforecast/run");
const battery_price_bridge_1 = require("./battery_price_bridge");
const battery_reserve_floor_1 = require("./battery_reserve_floor");
const next_reliable_pv_1 = require("./next_reliable_pv");
/** Soft-Precharge-Consumer — kind bleibt immersion_heater; Power teilt sich mit Hard. */
exports.IMMERSION_SOFT_CONSUMER_ID = "immersion_heater_soft";
exports.IMMERSION_HARD_CONSUMER_ID = "immersion_heater";
const optimize_weights_1 = require("./optimize_weights");
const reason_codes_1 = require("./reason_codes");
const thermal_opportunity_gate_1 = require("./thermal_opportunity_gate");
const thermal_soft_urgency_1 = require("./thermal_soft_urgency");
const vehicle_availability_1 = require("./vehicle_availability");
const ev_energy_1 = require("./ev_energy");
const slot_geometry_1 = require("./slot_geometry");
exports.SLOT_H = slot_geometry_1.CANONICAL_SLOT_H;
exports.EPS = 1e-6;
/** SOC am Ende von slotIdx nach chronologischer Propagation der gebuchten Deltas. */
function projectedSocAt(state, slotIdx) {
    let soc = state.initialSocKwh;
    const last = Math.min(slotIdx, state.socDeltaBySlot.length - 1);
    for (let i = 0; i <= last; i++) {
        soc += state.socDeltaBySlot[i] ?? 0;
        soc = Math.max(0, Math.min(state.capacityKwh, soc));
    }
    return soc;
}
function syncFinalSoc(state) {
    state.socKwh =
        state.slots.length === 0
            ? state.initialSocKwh
            : projectedSocAt(state, state.slots.length - 1);
}
function floorKwhAt(state, slotIdx) {
    return (0, battery_reserve_floor_1.reserveFloorAt)(state.reserveFloor, slotIdx, state.reserveKwh);
}
/**
 * Effektiver Discharge-Floor für einen Zug: Maximum der noch kommenden
 * Reserve-Pflichten (ab now bis Recovery) ∪ Mode-MinSoc.
 * Verhindert, nachmittags „nächtlich abschmelzende“ Floors zu nutzen und so
 * die Nachtreserve vorzeitig zu verplanen.
 */
function dischargeFloorKwh(state, _slotIdx) {
    let peak = state.modeDischargeMinKwh;
    const rec = state.reserveFloor.recoverySlotIdx;
    const last = rec !== null && rec >= 0
        ? Math.min(state.slots.length - 1, Math.max(rec, 0))
        : state.slots.length - 1;
    for (let j = 0; j <= last; j++) {
        const slot = state.slots[j];
        if (!slot || slot.startMs < state.nowMs - 60_000)
            continue;
        peak = Math.max(peak, floorKwhAt(state, j));
    }
    return peak;
}
function round3(n) {
    return Math.round(n * 1000) / 1000;
}
function energyFromPowerW(powerW) {
    return (powerW / 1000) * exports.SLOT_H;
}
function powerFromEnergyKwh(kwh) {
    return (kwh / exports.SLOT_H) * 1000;
}
function pvConfidenceFactor(input) {
    const c = input.pv.uncertainty.confidencePct;
    if (c === null || !Number.isFinite(c))
        return 1;
    return Math.max(0.2, Math.min(1, c / 100));
}
/** Observed vor Forecast — eine Welt pro Slot (NOW live-live oder forecast-forecast). */
function pickSlotPowerW(forecastPowerW, observedPowerW, energyKwh) {
    if (observedPowerW != null && Number.isFinite(observedPowerW) && observedPowerW >= 0) {
        return { powerW: observedPowerW, fromObserved: true };
    }
    if (forecastPowerW != null && Number.isFinite(forecastPowerW)) {
        return { powerW: forecastPowerW, fromObserved: false };
    }
    if (energyKwh != null && Number.isFinite(energyKwh)) {
        return { powerW: powerFromEnergyKwh(energyKwh), fromObserved: false };
    }
    return { powerW: null, fromObserved: false };
}
function emptySlotWork(startIso, endIso) {
    return {
        startIso,
        endIso,
        startMs: Date.parse(startIso),
        pvKwh: 0,
        houseKwh: 0,
        surplusKwh: 0,
        importCt: null,
        exportCt: null,
        gridAllowed: true,
        remainPvKwh: 0,
        reservedEvKwh: 0,
        evGridReserved: false,
        sharedClimateElecKwh: {},
    };
}
/**
 * Ausführbare Unified-Zeitachse: ausschließlich kanonische 15-Min-Slots.
 * Mehrstündige Hauslast-Segmente (z. B. midday 10–14) liefern Leistung auf
 * überlappende Quarters — sie überschreiben niemals endIso.
 */
function buildSlots(input) {
    const byStart = new Map();
    const nowUsesLive = new Set();
    const ensureQuarter = (startIso, endIso) => {
        if (!(0, slot_geometry_1.isCanonicalQuarterSlot)(startIso, endIso))
            return;
        if (byStart.has(startIso))
            return;
        byStart.set(startIso, emptySlotWork(startIso, endIso));
    };
    /** 1) Kanonische Geometrie nur aus 15-Min-Zeitachsen (PV/Preis/time). */
    for (const s of input.time.slots) {
        ensureQuarter(s.startIso, s.endIso);
    }
    for (const p of input.pv.slots) {
        ensureQuarter(p.slot.startIso, p.slot.endIso);
    }
    for (const pr of input.prices.slots) {
        ensureQuarter(pr.slot.startIso, pr.slot.endIso);
    }
    /**
     * 2) Mehrstündige Segmente → fehlende Quarters auffüllen (ohne endIso-Overwrite).
     *    startIso allein ist kein Schlüssel für Geometrie.
     */
    for (const s of input.time.slots) {
        if ((0, slot_geometry_1.isCanonicalQuarterSlot)(s.startIso, s.endIso))
            continue;
        const start = Date.parse(s.startIso);
        const end = Date.parse(s.endIso);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
            continue;
        for (let t = start; t < end; t += slot_geometry_1.CANONICAL_SLOT_MS) {
            const startIso = new Date(t).toISOString();
            const endIso = new Date(t + slot_geometry_1.CANONICAL_SLOT_MS).toISOString();
            ensureQuarter(startIso, endIso);
        }
    }
    for (const h of input.houseLoad.slots) {
        if ((0, slot_geometry_1.isCanonicalQuarterSlot)(h.slot.startIso, h.slot.endIso))
            continue;
        const start = Date.parse(h.slot.startIso);
        const end = Date.parse(h.slot.endIso);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
            continue;
        for (let t = start; t < end; t += slot_geometry_1.CANONICAL_SLOT_MS) {
            const startIso = new Date(t).toISOString();
            const endIso = new Date(t + slot_geometry_1.CANONICAL_SLOT_MS).toISOString();
            ensureQuarter(startIso, endIso);
        }
    }
    for (const p of input.pv.slots) {
        if (!(0, slot_geometry_1.isCanonicalQuarterSlot)(p.slot.startIso, p.slot.endIso))
            continue;
        const w = byStart.get(p.slot.startIso);
        if (!w)
            continue;
        const pick = pickSlotPowerW(p.forecastPowerW, p.observedPowerW, p.energyKwh);
        if (pick.powerW !== null)
            w.pvKwh = energyFromPowerW(pick.powerW);
        if (pick.fromObserved)
            nowUsesLive.add(p.slot.startIso);
    }
    /** Hauslast: Segmente auf alle überlappenden Quarters projizieren. */
    for (const h of input.houseLoad.slots) {
        const pick = pickSlotPowerW(h.forecastPowerW, h.observedPowerW, h.energyKwh);
        if (pick.powerW === null)
            continue;
        const e = energyFromPowerW(pick.powerW);
        const hStart = Date.parse(h.slot.startIso);
        const hEnd = Date.parse(h.slot.endIso);
        if (!Number.isFinite(hStart) || !Number.isFinite(hEnd))
            continue;
        if ((0, slot_geometry_1.isCanonicalQuarterSlot)(h.slot.startIso, h.slot.endIso)) {
            const w = byStart.get(h.slot.startIso);
            if (!w)
                continue;
            w.houseKwh = e;
            if (!pick.fromObserved)
                nowUsesLive.delete(h.slot.startIso);
            continue;
        }
        for (const w of byStart.values()) {
            if (w.startMs >= hStart && w.startMs < hEnd) {
                w.houseKwh = e;
                if (!pick.fromObserved)
                    nowUsesLive.delete(w.startIso);
            }
        }
    }
    for (const pr of input.prices.slots) {
        if (!(0, slot_geometry_1.isCanonicalQuarterSlot)(pr.slot.startIso, pr.slot.endIso))
            continue;
        const w = byStart.get(pr.slot.startIso);
        if (!w)
            continue;
        w.importCt = pr.importCtPerKwh;
        w.exportCt = pr.exportCtPerKwh;
        w.gridAllowed = pr.gridImportAllowed;
    }
    const slots = [...byStart.values()].sort((a, b) => a.startMs - b.startMs);
    for (const w of slots) {
        w.surplusKwh = Math.max(0, w.pvKwh - w.houseKwh);
        w.remainPvKwh = w.surplusKwh;
    }
    /*
     * Runtime-Hold AC: bei Forecast-NOW (ohne Live-HL) reale Hold-Last von Surplus nehmen.
     * Bei Live-HL ist AC bereits in observedHouse enthalten — keine Extra-Reserve.
     */
    const nowMs = Date.parse(input.time.nowIso);
    const nowSlot = slots.find((s) => nowMs >= s.startMs && nowMs < Date.parse(s.endIso));
    if (nowSlot && input.climate && !nowUsesLive.has(nowSlot.startIso)) {
        const holdByGroup = new Map();
        let standaloneHoldW = 0;
        for (const u of input.climate.units) {
            if (!u.runtimeHold)
                continue;
            const holdW = u.holdPowerW ?? u.typicalPowerW;
            if (holdW == null || !(holdW > 0))
                continue;
            const g = u.sharedPowerGroupId?.trim() || null;
            if (g) {
                holdByGroup.set(g, Math.max(holdByGroup.get(g) ?? 0, holdW));
            }
            else {
                standaloneHoldW += holdW;
            }
        }
        let holdTotalW = standaloneHoldW;
        for (const w of holdByGroup.values())
            holdTotalW += w;
        if (holdTotalW > 0) {
            const e = energyFromPowerW(holdTotalW);
            nowSlot.houseKwh += e;
            nowSlot.surplusKwh = Math.max(0, nowSlot.pvKwh - nowSlot.houseKwh);
            nowSlot.remainPvKwh = nowSlot.surplusKwh;
        }
    }
    return slots;
}
/** Bereits allokierte Energie eines Consumers in einem Slot (max. eine Zelle pro Slot). */
function allocatedInSlotKwh(out, consumerId, slotStartIso) {
    const cell = out.find((a) => a.consumerId === consumerId && a.slot.startIso === slotStartIso);
    return cell?.allocatedEnergyKwh ?? 0;
}
/** Heizstab Hard+Soft teilen dieselbe Leistungsstufe pro Slot. */
function immersionAllocatedInSlotKwh(out, slotStartIso) {
    let sum = 0;
    for (const a of out) {
        if (a.kind === "immersion_heater" && a.slot.startIso === slotStartIso) {
            sum += a.allocatedEnergyKwh;
        }
    }
    return sum;
}
/** Wallbox Hard+Target teilen dieselbe AC-Ladeleistung pro Slot. */
function wallboxAllocatedInSlotKwh(out, slotStartIso) {
    let sum = 0;
    for (const a of out) {
        if (a.kind === "wallbox" && a.slot.startIso === slotStartIso) {
            sum += a.allocatedEnergyKwh;
        }
    }
    return sum;
}
/** Netzbezug-Reserve einer Viertelstunde für Batterie-Netzladen neben dem Auto (kWh). */
function batteryGridHeadroomKwh(state, slot, allocations, slotStartIso) {
    if (state.gridLimitW == null)
        return 0;
    const limitKwh = state.gridLimitW * 0.25 / 1000;
    return Math.max(0, limitKwh - wallboxGridInSlotKwh(allocations, slotStartIso) - Math.max(0, slot.houseKwh) - batteryGridInSlotKwh(allocations, slotStartIso));
}
function wallboxGridInSlotKwh(out, slotStartIso) {
    let sum = 0;
    for (const a of out) {
        if (a.kind === "wallbox" &&
            a.slot.startIso === slotStartIso &&
            (a.energySource === "grid" || a.energySource === "mixed")) {
            sum += a.allocatedEnergyKwh;
        }
    }
    return sum;
}
function batteryGridInSlotKwh(out, slotStartIso) {
    let sum = 0;
    for (const a of out) {
        if (a.kind === "battery_charge" &&
            a.slot.startIso === slotStartIso &&
            (a.energySource === "grid" || a.energySource === "mixed")) {
            sum += a.allocatedEnergyKwh;
        }
    }
    return sum;
}
/**
 * Elektrische Klima-Last einer Shared-Power-Gruppe in einem Slot = max(Unit-Allokationen),
 * nie Summe (gemeinsames Außengerät).
 */
function climateSharedGroupElectricalKwh(out, consumers, slotStartIso, groupId) {
    let maxE = 0;
    for (const a of out) {
        if (a.kind !== "climate" || a.slot.startIso !== slotStartIso)
            continue;
        const c = consumers.find((x) => x.consumerId === a.consumerId);
        if (!c || c.sharedPowerGroupId !== groupId)
            continue;
        maxE = Math.max(maxE, a.allocatedEnergyKwh);
    }
    return maxE;
}
function sharedClimateGroupCapKwh(consumers, groupId) {
    let maxW = 0;
    for (const c of consumers) {
        if (c.kind !== "climate" || c.sharedPowerGroupId !== groupId)
            continue;
        if (c.maxPowerW != null && c.maxPowerW > 0)
            maxW = Math.max(maxW, c.maxPowerW);
    }
    return maxW > 0 ? energyFromPowerW(maxW) : 0;
}
function alreadyAllocatedForConsumer(out, consumer, slotStartIso) {
    if (consumer.kind === "immersion_heater")
        return immersionAllocatedInSlotKwh(out, slotStartIso);
    if (consumer.kind === "wallbox")
        return wallboxAllocatedInSlotKwh(out, slotStartIso);
    return allocatedInSlotKwh(out, consumer.consumerId, slotStartIso);
}
/**
 * Schreibt/merged Allocation — maximal eine Zelle pro (consumerId, slot).
 * Verhindert Runtime-„duplicate“-Rejects im Daily-Plan-Merge.
 * @returns tatsächlich verbuchte Energie (0 wenn Slot schon voll).
 */
function pushAlloc(out, slot, consumerId, kind, energyKwh, source, constraintIds, reasonCodes, maxPowerW) {
    if (energyKwh <= exports.EPS)
        return 0;
    let e = energyKwh;
    const existing = out.find((a) => a.consumerId === consumerId && a.slot.startIso === slot.startIso);
    const already = existing?.allocatedEnergyKwh ?? 0;
    if (maxPowerW !== null && maxPowerW > 0) {
        const cap = energyFromPowerW(maxPowerW);
        e = Math.min(e, Math.max(0, cap - already));
    }
    if (e <= exports.EPS)
        return 0;
    if (existing) {
        existing.allocatedEnergyKwh = round3(already + e);
        existing.allocatedPowerW = round3(powerFromEnergyKwh(existing.allocatedEnergyKwh));
        if (existing.energySource !== source)
            existing.energySource = "mixed";
        for (const id of constraintIds) {
            if (!existing.constraintIds.includes(id))
                existing.constraintIds.push(id);
        }
        for (const code of reasonCodes) {
            if (!existing.reasonCodes.includes(code))
                existing.reasonCodes.push(code);
        }
        return e;
    }
    const endIso = (0, slot_geometry_1.isCanonicalQuarterSlot)(slot.startIso, slot.endIso)
        ? slot.endIso
        : new Date(slot.startMs + slot_geometry_1.CANONICAL_SLOT_MS).toISOString();
    out.push({
        slot: { startIso: slot.startIso, endIso },
        consumerId,
        kind,
        allocatedPowerW: round3(powerFromEnergyKwh(e)),
        allocatedEnergyKwh: round3(e),
        energySource: source,
        constraintIds: [...constraintIds],
        reasonCodes: [...reasonCodes],
    });
    return e;
}
function takePv(slot, wantKwh) {
    const take = Math.min(slot.remainPvKwh, wantKwh);
    slot.remainPvKwh = Math.max(0, slot.remainPvKwh - take);
    return take;
}
function resolveVehicleNeedKwh(input) {
    const wb = input.wallbox;
    if (!wb)
        return null;
    return (0, ev_energy_1.totalEvAcNeedKwh)((0, ev_energy_1.resolveEvEnergyClasses)(wb));
}
function wallboxImmediate(wb) {
    if (wb.connectedNow !== true)
        return false;
    /** Nur expliziter Hold-Request (Runtime-Authority), nie leftover EVCC now. */
    return wb.batteryHoldRequested === true;
}
function applyExternalEvReservations(input, slots, reasonCodes) {
    const wb = input.wallbox;
    if (!wb?.externalReservations?.length)
        return;
    const mode = (0, ev_energy_1.evManagementFromWallbox)(wb);
    /**
     * EMS-Kandidat/Takeover-Kandidat belegt den Slot selbst.
     * Reservierung gilt für andere Verbraucher nur bei externer Hoheit.
     */
    if ((0, ev_energy_1.evEmsAllocates)(mode))
        return;
    let any = false;
    for (const slot of slots) {
        const slotEndMs = Date.parse(slot.endIso);
        let reserved = 0;
        let grid = false;
        for (const r of wb.externalReservations) {
            const h = (0, ev_energy_1.overlapHours)(slot.startMs, slotEndMs, Date.parse(r.startIso), Date.parse(r.endIso));
            if (h <= exports.EPS)
                continue;
            let e = 0;
            if (r.powerW != null && r.powerW > 0)
                e = (r.powerW / 1000) * h;
            else if (r.energyKwh != null && r.energyKwh > 0) {
                const durH = (Date.parse(r.endIso) - Date.parse(r.startIso)) / 3_600_000;
                e = durH > 0 ? r.energyKwh * (h / durH) : 0;
            }
            if (e > exports.EPS || r.powerW != null) {
                reserved += e;
                grid = true;
            }
        }
        if (reserved > exports.EPS || grid) {
            slot.reservedEvKwh = reserved;
            slot.evGridReserved = true;
            any = true;
        }
    }
    if (any) {
        reasonCodes.push(reason_codes_1.REASON.VEHICLE_EXTERNAL_RESERVATION);
        reasonCodes.push(reason_codes_1.REASON.VEHICLE_EXTERNALLY_MANAGED);
    }
}
/**
 * Nicht-thermische Pflichtlasten für Opportunity-Surplus (vor next-PV / Reserve).
 * Thermal absichtlich ausgenommen — Bridge hängt von next-PV ab (keine Zirkularität).
 */
function hardPvConsumersFromInput(input) {
    const out = [];
    const wb = input.wallbox;
    if (wb && (0, ev_energy_1.evEmsAllocates)((0, ev_energy_1.evManagementFromWallbox)(wb))) {
        const classes = (0, ev_energy_1.resolveEvEnergyClasses)(wb);
        if (classes.energyGoalHard && classes.hardRequiredEnergyKwh > exports.EPS) {
            out.push({
                remainingKwh: classes.hardRequiredEnergyKwh,
                maxPowerW: wb.maxChargePowerW,
                deadlineMs: wb.deadlineIso ? Date.parse(wb.deadlineIso) : Number.POSITIVE_INFINITY,
                slotAllowed: (slotStartIso) => (0, vehicle_availability_1.vehicleSlotAllocatable)(wb, slotStartIso),
            });
        }
    }
    const cl = input.climate;
    if (cl) {
        /*
         * Shared Outdoor Unit: Hard-PV-Bound zählt jede Gruppe elektrisch einmal
         * (max Power / max expected energy), Units ohne Gruppe wie bisher einzeln.
         */
        const groupBest = new Map();
        for (const u of cl.units) {
            if (u.mandatoryComfort !== true)
                continue;
            const maxW = u.typicalPowerW;
            if (maxW === null || !(maxW > 0))
                continue;
            const need = u.expectedEnergyKwh ?? energyFromPowerW(maxW) * 4;
            if (!(need > exports.EPS))
                continue;
            const g = u.sharedPowerGroupId?.trim() || null;
            if (g) {
                const prev = groupBest.get(g);
                if (!prev)
                    groupBest.set(g, { maxW, need });
                else {
                    prev.maxW = Math.max(prev.maxW, maxW);
                    prev.need = Math.max(prev.need, need);
                }
                continue;
            }
            out.push({
                remainingKwh: need,
                maxPowerW: maxW,
                deadlineMs: Number.POSITIVE_INFINITY,
            });
        }
        for (const g of groupBest.values()) {
            out.push({
                remainingKwh: g.need,
                maxPowerW: g.maxW,
                deadlineMs: Number.POSITIVE_INFINITY,
            });
        }
    }
    return out;
}
function hardPvBoundForPlanning(input, slots) {
    const nowMs = Date.parse(input.time.nowIso);
    return (0, next_reliable_pv_1.estimateHardPvBoundKwhBySlot)(slots, nowMs, hardPvConsumersFromInput(input));
}
function buildConsumerStates(input, slots) {
    const out = [];
    const nowMs = Date.parse(input.time.nowIso);
    const wb = input.wallbox;
    if (wb) {
        const mode = (0, ev_energy_1.evManagementFromWallbox)(wb);
        const classes = (0, ev_energy_1.resolveEvEnergyClasses)(wb);
        if (mode === "externally_managed") {
            /* Reservierung separat; keine parallele EMS-EV-Energie. */
        }
        else if (mode === "unavailable" || classes.insufficientData) {
            /* Keine Fake-kWh. */
        }
        else if ((0, ev_energy_1.evEmsAllocates)(mode)) {
            const chargeMode = wb.evccChargeMode ?? null;
            const gridOk = chargeMode !== "pv" && chargeMode !== "off";
            const hardDeadlineMs = wb.deadlineIso ? Date.parse(wb.deadlineIso) : Number.POSITIVE_INFINITY;
            const base = {
                kind: "wallbox",
                maxPowerW: wb.maxChargePowerW,
                minPowerW: wb.minChargePowerW,
                gridEligible: gridOk,
                pvFirst: chargeMode === "pv" || chargeMode === "minpv" || chargeMode === null,
                batteryEligible: chargeMode !== "off",
                maxShiftHours: null,
                earliestSlotIdx: 0,
                thermalBeforeDeadline: false,
                thermalSoftOnly: false,
                slotAllowed: (slotStartIso) => (0, vehicle_availability_1.vehicleSlotAllocatable)(wb, slotStartIso),
            };
            if (classes.energyGoalHard && classes.hardRequiredEnergyKwh > exports.EPS) {
                out.push({
                    ...base,
                    consumerId: ev_energy_1.WALLBOX_HARD_CONSUMER_ID,
                    remainingKwh: classes.hardRequiredEnergyKwh,
                    deadlineMs: hardDeadlineMs,
                    mandatory: true,
                    energyGoalHard: true,
                });
            }
            if (classes.targetFlexEnergyKwh > exports.EPS) {
                out.push({
                    ...base,
                    consumerId: classes.hardRequiredEnergyKwh > exports.EPS ? ev_energy_1.WALLBOX_TARGET_CONSUMER_ID : ev_energy_1.WALLBOX_HARD_CONSUMER_ID,
                    remainingKwh: classes.targetFlexEnergyKwh,
                    deadlineMs: Number.POSITIVE_INFINITY,
                    mandatory: false,
                    energyGoalHard: false,
                });
            }
        }
    }
    const th = input.thermal;
    if (th &&
        ((th.headroomEnergyKwh !== null && th.headroomEnergyKwh > exports.EPS) ||
            th.boilerTempC != null ||
            th.hygieneDue === true)) {
        /*
         * Soft-Deadline aus Boiler-emptyAt-Zeitpunkt (ISO), nicht nur Hard-usable-Flag.
         * Hard-Bridge bleibt an boilerEmptyAtUsable gebunden (s. bridge unten).
         */
        const emptyDeadlineMs = th.estimatedEmptyAtIso
            ? Date.parse(th.estimatedEmptyAtIso)
            : Number.NaN;
        const nowMsLocal = Date.parse(input.time.nowIso);
        const fromIdx = Math.max(0, slots.findIndex((s) => s.startMs + 15 * 60_000 > nowMsLocal));
        const conf = pvConfidenceFactor(input);
        /** Fenster roh; Zuverlässigkeit nach nicht-thermischer Pflichtbindung. */
        const bound = hardPvBoundForPlanning(input, slots);
        const nextPv = (0, next_reliable_pv_1.findNextReliablePvAfterCurrentWindow)(slots, fromIdx, conf, nowMsLocal, bound);
        const windowEndIdx = (0, next_reliable_pv_1.findEndOfCurrentSurplusWindowIdx)(slots, fromIdx);
        const currentWindowEndMs = windowEndIdx > fromIdx && slots[windowEndIdx - 1]
            ? Date.parse(slots[windowEndIdx - 1].endIso)
            : null;
        const emptyMs = th.boilerEmptyAtUsable === true && th.estimatedEmptyAtIso
            ? Date.parse(th.estimatedEmptyAtIso)
            : Number.NaN;
        const bridge = (0, next_reliable_pv_1.resolveThermalPlannerEnergy)({
            nowMs: nowMsLocal,
            bufferTempC: th.bufferTempC,
            minTempC: th.boilerMinTempC ?? th.minTempC,
            boilerTempC: th.boilerTempC ?? null,
            boilerMinTempC: th.boilerMinTempC ?? th.minTempC,
            bufferMaxTempC: th.maxTempC,
            headroomEnergyKwh: th.headroomEnergyKwh,
            coolingRateCPerH: th.coolingRateCPerH,
            estimatedEmptyAtMs: Number.isFinite(emptyMs) ? emptyMs : null,
            boilerEmptyAtUsable: th.boilerEmptyAtUsable === true,
            boilerSensorDegraded: th.boilerSensorDegraded === true,
            hygieneMandatoryKwh: th.hygieneMandatoryKwh ?? 0,
            nextReliablePvMs: nextPv.startMs,
            currentWindowEndMs,
            pvConfidence01: conf,
        });
        let hardKwh = bridge.mandatoryEnergyKwh;
        const softKwh = bridge.economicHeadroomKwh;
        const minStageE = th.minPowerW && th.minPowerW > 0
            ? energyFromPowerW(th.minPowerW)
            : th.availablePowerW && th.availablePowerW > 0
                ? energyFromPowerW(th.availablePowerW)
                : 0;
        const boilerAtOrNearMinNow = th.boilerTempC != null &&
            th.boilerMinTempC != null &&
            th.boilerTempC <= th.boilerMinTempC + 0.05;
        /*
         * Contract-Guard: Boiler-Minimum ist Pflichtbedarf.
         * Wenn der Boiler bereits am Mindestwert liegt, darf Hard nicht auf 0 fallen,
         * sonst plant der Solver gar keinen fahrbaren Slot und der Kessel springt später an.
         */
        if (boilerAtOrNearMinNow && minStageE > exports.EPS && hardKwh + exports.EPS < minStageE) {
            hardKwh = minStageE;
        }
        /*
         * Hard = Boiler (+ Hygiene), Deadline nur Boiler-emptyAt wenn usable.
         * Soft = Puffer-Headroom, keine Buffer-emptyAt-Urgency.
         */
        if (hardKwh > exports.EPS) {
            /*
             * emptyAt kann jetzt auch überfällig (ms <= now) aus frischem Newton-Learning
             * kommen (Boiler erreicht Minimum gerade jetzt) statt nur als Fake-Zukunft.
             * Eine bereits erreichte/überschrittene Deadline darf dem Solver nicht als
             * Vergangenheit übergeben werden (kein Slot davor planbar) — stattdessen
             * dieselbe kurzfristige Dringlichkeit wie "Boiler unter Min".
             */
            const emptyAtOverdue = th.boilerEmptyAtUsable === true &&
                Number.isFinite(emptyDeadlineMs) &&
                emptyDeadlineMs <= nowMsLocal;
            /*
             * Hard bei Boiler am/unter Min darf nicht als "irgendwann heute" behandelt werden.
             * Ohne finite Deadline konnte Batterie-Laden/Klima den Hard-Bedarf verdrängen.
             * Bei Boiler ≤ Min (oder überfälligem emptyAt) erzwingen wir daher eine
             * kurzfristige Deadline (90 min), damit der Solver den Hard-Bedarf vor
             * opportunistischem Laden/Klima bedient — konsistent mit dem Hard-Guard oben.
             */
            const hardDeadline = boilerAtOrNearMinNow || emptyAtOverdue
                ? nowMsLocal + 90 * 60_000
                : th.boilerEmptyAtUsable === true && Number.isFinite(emptyDeadlineMs)
                    ? emptyDeadlineMs
                    : Number.POSITIVE_INFINITY;
            out.push({
                consumerId: exports.IMMERSION_HARD_CONSUMER_ID,
                kind: "immersion_heater",
                remainingKwh: hardKwh,
                maxPowerW: th.availablePowerW,
                minPowerW: th.minPowerW ?? th.availablePowerW,
                deadlineMs: hardDeadline,
                mandatory: true,
                gridEligible: false,
                pvFirst: true,
                batteryEligible: true,
                energyGoalHard: th.emptyAtSource === "learned" || hardKwh > exports.EPS,
                maxShiftHours: null,
                earliestSlotIdx: 0,
                thermalBeforeDeadline: Number.isFinite(hardDeadline),
                thermalSoftOnly: false,
            });
        }
        if (softKwh > exports.EPS) {
            /*
             * Soft ohne Boiler-emptyAt: opportunistisch bestes PV im Horizont.
             * Soft mit emptyAt-Zeitpunkt: Deadline = emptyAt — sonst wandern Slots auf
             * Wochenend-PV obwohl Leerung heute Abend (Export: Surplus heute frei, Plan Sa/So).
             *
             * Soft-IH nutzt Batterie nur bei expliziter Betreiber-Policy. Weitere harte Gates
             * (thermische Lücke bis PV-Recovery, Reserve-Floor, passive Quelle und
             * Ersatzwirtschaftlichkeit) folgen in der Kandidatenerzeugung.
             */
            const softEmptyDeadline = Number.isFinite(emptyDeadlineMs) && emptyDeadlineMs > nowMsLocal
                ? emptyDeadlineMs
                : Number.POSITIVE_INFINITY;
            out.push({
                consumerId: exports.IMMERSION_SOFT_CONSUMER_ID,
                kind: "immersion_heater",
                remainingKwh: softKwh,
                maxPowerW: th.availablePowerW,
                minPowerW: th.minPowerW ?? th.availablePowerW,
                deadlineMs: softEmptyDeadline,
                mandatory: false,
                gridEligible: false,
                pvFirst: true,
                batteryEligible: th.mayUseBatteryForImmersion === true,
                energyGoalHard: false,
                maxShiftHours: null,
                earliestSlotIdx: 0,
                thermalBeforeDeadline: Number.isFinite(softEmptyDeadline),
                thermalSoftOnly: true,
            });
        }
    }
    const cl = input.climate;
    if (cl) {
        const nowSlotStart = slots.find((s) => nowMs >= s.startMs && nowMs < Date.parse(s.endIso))?.startIso;
        for (const u of cl.units) {
            const maxW = u.typicalPowerW;
            if (maxW === null || !(maxW > 0))
                continue;
            const slotEnergy = energyFromPowerW(maxW);
            const isMandatory = u.mandatoryComfort === true;
            let need = u.expectedEnergyKwh ?? (isMandatory ? slotEnergy * 4 : 0);
            if (need <= exports.EPS)
                continue;
            /*
             * Pflicht-Komfort: kein künstliches now+2h-Deadline-Hard-Cutoff
             * (sonst 00:05-Plan mit Slots ab 06:00 → 0 Klima). Urgency nur über Score.
             * Runtime-Hold: keine zusätzliche Flex-Allocation im NOW-Slot.
             * hardStopMs (Klima-/Ownership-Block) ist KEIN künstliches Fenster, sondern die
             * echte konfigurierte Hard-Off-Zeit — als Deadline zulässig (kein blindes Allozieren
             * über die Zwangsabschaltung hinaus).
             */
            out.push({
                consumerId: u.unitId,
                kind: "climate",
                remainingKwh: need,
                maxPowerW: maxW,
                minPowerW: null,
                deadlineMs: u.hardStopMs ?? Number.POSITIVE_INFINITY,
                mandatory: isMandatory,
                gridEligible: isMandatory,
                pvFirst: !isMandatory,
                /** Pflicht- und Flex-Klima konkurrieren um usableBatteryEnergy. */
                batteryEligible: true,
                energyGoalHard: isMandatory,
                maxShiftHours: u.maxShiftHours,
                earliestSlotIdx: 0,
                thermalBeforeDeadline: false,
                thermalSoftOnly: false,
                sharedPowerGroupId: u.sharedPowerGroupId?.trim() || null,
                slotAllowed: u.runtimeHold === true && nowSlotStart
                    ? (slotStartIso) => slotStartIso !== nowSlotStart
                    : undefined,
            });
        }
    }
    const bat = input.battery;
    const cap = bat.usableCapacityKwh;
    const socPct = bat.socPct;
    if (cap !== null && cap > 0 && socPct !== null && bat.allowedModes.includes("charge")) {
        const policy = (0, mode_policy_1.plannerModePolicyFromGlobalMode)(input.globalMode);
        /*
         * Befund 004: dynamisches Endziel aus Contribution (`endSocTargetPct`) —
         * nicht pauschal Mode-Policy 90/95/100. Explizites requiredChargeEnergyKwh=0
         * bedeutet „kein Soft-SOC-Nachladen“ (nur Reserve-Lücke bleibt Pflicht).
         */
        const endSoc = bat.endSocTargetPct != null && Number.isFinite(bat.endSocTargetPct)
            ? bat.endSocTargetPct
            : policy.chargeTargetSocPct;
        const targetKwh = cap * (endSoc / 100);
        const reservePct = bat.reserveSocPct ?? bat.minSocPct ?? 0;
        const minReserve = cap * (reservePct / 100);
        const nightReserve = bat.nightReserveKwh !== null && bat.nightReserveKwh > exports.EPS ? bat.nightReserveKwh : 0;
        const reserveKwh = Math.max(minReserve, nightReserve);
        const socKwh = (socPct / 100) * cap;
        let chargeNeed = 0;
        if (bat.requiredChargeEnergyKwh === 0) {
            chargeNeed = 0;
        }
        else if (bat.requiredChargeEnergyKwh !== null && bat.requiredChargeEnergyKwh > exports.EPS) {
            chargeNeed = bat.requiredChargeEnergyKwh;
        }
        else {
            chargeNeed = Math.max(0, targetKwh - socKwh);
        }
        if (socKwh < reserveKwh - exports.EPS) {
            chargeNeed = Math.max(chargeNeed, reserveKwh - socKwh);
        }
        if (chargeNeed > exports.EPS) {
            const deadlineMs = bat.chargeDeadlineIso
                ? Date.parse(bat.chargeDeadlineIso)
                : Number.POSITIVE_INFINITY;
            const chargeEff = bat.chargeEfficiency ?? 1;
            const reserveGap = socKwh < reserveKwh - exports.EPS;
            const deficitNeed = bat.requiredChargeEnergyKwh !== null && bat.requiredChargeEnergyKwh > exports.EPS;
            out.push({
                consumerId: "battery",
                kind: "battery_charge",
                remainingKwh: chargeNeed / Math.max(chargeEff, 0.1),
                maxPowerW: bat.maxChargePowerW,
                minPowerW: null,
                deadlineMs,
                mandatory: reserveGap || deficitNeed,
                /** Soft SOC-Ziel nur PV; Netz nur bei Reserve-/Defizit-Pflicht. */
                gridEligible: bat.gridChargeAllowed && (reserveGap || deficitNeed),
                pvFirst: true,
                batteryEligible: false,
                energyGoalHard: deficitNeed,
                maxShiftHours: null,
                earliestSlotIdx: 0,
                thermalBeforeDeadline: false,
                thermalSoftOnly: false,
            });
        }
    }
    for (const o of input.otherFlex) {
        const need = o.requiredEnergyKwh ?? 0;
        if (need <= exports.EPS)
            continue;
        const deadlineMs = o.deadlineIso ? Date.parse(o.deadlineIso) : Number.POSITIVE_INFINITY;
        out.push({
            consumerId: o.consumerId,
            kind: o.kind,
            remainingKwh: need,
            maxPowerW: o.maxPowerW,
            minPowerW: o.minPowerW,
            deadlineMs,
            mandatory: false,
            gridEligible: o.gridEligible,
            pvFirst: o.pvFirst,
            batteryEligible: false,
            energyGoalHard: false,
            maxShiftHours: null,
            earliestSlotIdx: 0,
            thermalBeforeDeadline: false,
            thermalSoftOnly: false,
            slotAllowed: o.availableWindows.length
                ? (slotStartIso) => o.availableWindows.some((w) => w.startIso === slotStartIso)
                : undefined,
        });
    }
    return out;
}
function maxChunkKwh(consumer, slot) {
    let chunk = consumer.remainingKwh;
    if (consumer.maxPowerW !== null && consumer.maxPowerW > 0) {
        chunk = Math.min(chunk, energyFromPowerW(consumer.maxPowerW));
    }
    return chunk;
}
function applyMinPower(take, minW, available, remainingCap) {
    if (take <= exports.EPS)
        return 0;
    const capped = Math.min(take, remainingCap);
    if (minW && minW > 0) {
        const minE = energyFromPowerW(minW);
        if (capped + exports.EPS < minE) {
            // Nie über remaining aufblasen — sonst gewinnt der Kandidat im Score,
            // apply verwirft ihn (Partial < Stufe) und die Iteration stagniert.
            return 0;
        }
        if (available + exports.EPS < minE)
            return 0;
    }
    return capped;
}
/** Rest unter Mindestleistung ist nicht ausführbar → Consumer aus der Auswahl nehmen. */
function dropSubMinRemainder(consumers) {
    for (const c of consumers) {
        if (c.minPowerW === null || !(c.minPowerW > 0) || c.remainingKwh <= exports.EPS)
            continue;
        if (c.remainingKwh + exports.EPS < energyFromPowerW(c.minPowerW)) {
            c.remainingKwh = 0;
        }
    }
}
function horizonHours(slots) {
    if (slots.length === 0)
        return 24;
    const a = slots[0].startMs;
    const b = slots[slots.length - 1].startMs + exports.SLOT_H * 3600_000;
    return Math.max(1, (b - a) / 3600_000);
}
function slotUrgency(deadlineMs, slotStartMs, horizonH) {
    if (!Number.isFinite(deadlineMs))
        return 0;
    const hoursLeft = (deadlineMs - slotStartMs) / 3600_000;
    if (hoursLeft <= 0)
        return 2;
    return Math.max(0, 1.5 - hoursLeft / Math.max(horizonH, 6));
}
function ctCostPerKwh(importCt) {
    if (importCt === null || !Number.isFinite(importCt))
        return 0.35;
    return importCt * 0.01;
}
function peakFutureImportCt(state, fromSlotIdx) {
    let peak = 0;
    for (let i = fromSlotIdx; i < state.slots.length; i++) {
        const ct = state.slots[i].importCt;
        if (ct !== null && ct > peak)
            peak = ct;
    }
    return peak > 0 ? peak : 35;
}
/**
 * Gemeinsame Verdrängungskosten: wenn dieser Consumer den aktuellen (günstigen)
 * Slot nicht bekommt, wie viel Restenergie in teurere Slots kippt.
 * Kein EV-Sonderpfad — gilt für Wallbox und Batterie-Charge.
 */
function gridSpillCostEur(state, consumer, slotIdx, takeKwh) {
    const slot = state.slots[slotIdx];
    if (!slot || slot.importCt == null)
        return 0;
    const leftover = Math.max(0, consumer.remainingKwh - takeKwh);
    if (leftover <= exports.EPS)
        return 0;
    const maxSlotE = consumer.maxPowerW && consumer.maxPowerW > 0 ? energyFromPowerW(consumer.maxPowerW) : leftover;
    let cheapCap = 0;
    let expensiveCt = null;
    for (let i = 0; i < state.slots.length; i++) {
        if (i === slotIdx)
            continue;
        const s = state.slots[i];
        if (s.startMs < state.nowMs - 60_000)
            continue;
        if (s.startMs >= consumer.deadlineMs)
            continue;
        if (!s.gridAllowed || s.importCt == null)
            continue;
        if (s.evGridReserved && consumer.kind !== "wallbox" && state.gridLimitW == null)
            continue;
        if (consumer.slotAllowed && !consumer.slotAllowed(s.startIso))
            continue;
        if (s.importCt <= slot.importCt + 1e-6)
            cheapCap += maxSlotE;
        else
            expensiveCt = expensiveCt == null ? s.importCt : Math.min(expensiveCt, s.importCt);
    }
    const spill = Math.max(0, leftover - cheapCap);
    if (spill <= exports.EPS)
        return 0;
    /*
     * Teurere Slots vor der Deadline: echte Verdrängung.
     * Keine teureren Slots mehr vor der Deadline (Rest wäre unplatziert):
     * Peak-Import im Horizont als implizite Fehlmengen-/Opportunitätskosten —
     * sonst wäre ein harter Batterie-/EV-Slot gegen weiche große Chunks unsichtbar.
     */
    let displCt = expensiveCt;
    if (displCt == null) {
        const peak = peakFutureImportCt(state, slotIdx);
        if (peak > slot.importCt + 1e-6)
            displCt = peak;
    }
    if (displCt == null)
        return 0;
    return (spill * (displCt - slot.importCt)) / 100;
}
function laterCheapestGridCt(state, consumer, fromSlotIdx) {
    let minCt = null;
    for (let i = 0; i < state.slots.length; i++) {
        if (i === fromSlotIdx)
            continue;
        const s = state.slots[i];
        if (s.startMs < state.nowMs - 60_000)
            continue;
        if (s.startMs >= consumer.deadlineMs)
            continue;
        if (!s.gridAllowed || s.importCt == null)
            continue;
        if (s.evGridReserved && consumer.kind !== "wallbox" && state.gridLimitW == null)
            continue;
        if (consumer.slotAllowed && !consumer.slotAllowed(s.startIso))
            continue;
        minCt = minCt == null ? s.importCt : Math.min(minCt, s.importCt);
    }
    return minCt;
}
/**
 * Soft + grid-fähig: PV jetzt verbraucht Export, obwohl später billigeres Netz existiert.
 * Volume-Push (e×priority) darf das nicht überstimmen — gilt für Wallbox und Batterie-Charge.
 */
function softPvDeferToCheaperGridDelta(state, consumer, slot, slotIdx, energyKwh, priority, weights) {
    if (consumer.energyGoalHard || !consumer.gridEligible)
        return 0;
    if (slot.exportCt == null)
        return 0;
    const laterGridCt = laterCheapestGridCt(state, consumer, slotIdx);
    if (laterGridCt == null || !(slot.exportCt > laterGridCt + 1e-6))
        return 0;
    const oppEur = energyKwh * ((slot.exportCt - laterGridCt) / 100) * weights.costWeight * 2.8;
    const volumePush = energyKwh * priority * 0.38;
    return -(oppEur + volumePush);
}
/**
 * Opportunity-Kosten einer Batterie-kWh jetzt (zeitabhängig bis PV-Recovery):
 * Ersatzkosten bis Recovery (niedrig bei starker PV, hoch bei Knappheit) + Roundtrip + Zyklus.
 * Verhindert „Batterie für Klima → PV exportieren“-Arbitrage, erlaubt aber Flex-Einsatz
 * wenn die kWh bald günstig wiederbeschafft werden kann.
 */
function batteryDischargeOpportunityScore(state, slotIdx, energyKwh, weights) {
    const slot = state.slots[slotIdx];
    const replacementCt = state.reserveFloor.replacementCtBySlot[slotIdx] ?? peakFutureImportCt(state, slotIdx);
    const peakCt = peakFutureImportCt(state, slotIdx);
    /*
     * Knappheit: wenn Ersatz ≈ Peak-Import, volle Vermeidungskosten.
     * Starke Recovery (niedrige replacementCt): kWh weniger wertvoll → mehr Flex-Freigabe.
     */
    const effectiveCt = Math.min(peakCt, Math.max(replacementCt, replacementCt * 0.5 + peakCt * 0.15));
    const replaceEur = (effectiveCt * 0.01) / Math.max(state.dischargeEff, 0.1);
    const roundtripFactor = Math.max(0, 1 - state.chargeEff * state.dischargeEff);
    const roundtripEur = replaceEur * roundtripFactor;
    const cycleEur = 0.05 * Math.max(0.05, weights.batteryCyclePenalty);
    const exportNowEur = exportOpportunityPerKwh(slot.exportCt);
    const modeMult = weights.batteryCyclePenalty >= 0.3 ? 1.35 : weights.batteryCyclePenalty <= 0.08 ? 0.85 : 1.0;
    const oppEur = Math.max(replaceEur + roundtripEur + cycleEur, exportNowEur + cycleEur + 0.02);
    return energyKwh * oppEur * weights.costWeight * 1.15 * modeMult;
}
function exportOpportunityPerKwh(exportCt) {
    if (exportCt === null || !Number.isFinite(exportCt))
        return 0.06;
    return exportCt * 0.01;
}
function pvBeforeDeadlineKwh(state, deadlineMs, slotAllowed) {
    let sum = 0;
    for (const s of state.slots) {
        if (s.startMs >= deadlineMs)
            break;
        if (slotAllowed && !slotAllowed(s.startIso))
            continue;
        sum += s.remainPvKwh;
    }
    return sum;
}
/** Verbleibende lieferbare PV-Kapazität vor Deadline vs. Restbedarf (Starvation-Druck). */
function thermalFeasibility(state, consumer) {
    const minE = consumer.minPowerW && consumer.minPowerW > 0 ? energyFromPowerW(consumer.minPowerW) : 0.05;
    const maxSlotE = consumer.maxPowerW && consumer.maxPowerW > 0 ? energyFromPowerW(consumer.maxPowerW) : minE;
    let capKwh = 0;
    let slotsN = 0;
    let peakRemainPv = 0;
    for (const s of state.slots) {
        if (s.startMs < state.nowMs - 60_000)
            continue;
        if (s.startMs >= consumer.deadlineMs)
            break;
        if (consumer.slotAllowed && !consumer.slotAllowed(s.startIso))
            continue;
        peakRemainPv = Math.max(peakRemainPv, s.remainPvKwh);
        const add = Math.min(maxSlotE, s.remainPvKwh);
        if (add + exports.EPS >= minE) {
            capKwh += add;
            slotsN += 1;
        }
    }
    const pressure = consumer.remainingKwh / Math.max(capKwh, exports.EPS);
    return { capKwh, pressure, peakRemainPv, slotsN };
}
/**
 * Enges Freigabe-Gate für optionalen Heizstab aus passiver Batterieenergie.
 *
 * Die Policy allein reicht nicht: Der Wärmespeicher muss vor der nächsten belastbaren
 * PV-Recovery leer werden, PV vor der thermischen Deadline darf den Rest nicht decken,
 * und die entnommene kWh muss bis zur Recovery deutlich günstiger ersetzbar sein als
 * knappe spätere Netzenergie. Reserve-/SOC-Gates greifen zusätzlich zentral.
 */
function softThermalBatteryBridgeAllowed(input, state, consumer, slotIdx) {
    if (!consumer.thermalSoftOnly || !consumer.batteryEligible)
        return false;
    if (input.thermal?.mayUseBatteryForImmersion !== true)
        return false;
    if (!state.passiveBatteryEnergyAvailable || !state.modePolicy.allowOptimization)
        return false;
    const emptyMs = input.thermal.estimatedEmptyAtIso
        ? Date.parse(input.thermal.estimatedEmptyAtIso)
        : Number.NaN;
    const recoveryMs = state.nextReliablePvMs;
    if (!Number.isFinite(emptyMs) ||
        recoveryMs === null ||
        !Number.isFinite(recoveryMs) ||
        emptyMs <= state.nowMs ||
        emptyMs >= recoveryMs) {
        return false;
    }
    if (pvBeforeDeadlineKwh(state, consumer.deadlineMs, consumer.slotAllowed) + exports.EPS >= consumer.remainingKwh) {
        return false;
    }
    /*
     * Für genau diese Brückenentscheidung zählt der tatsächlich folgende PV-Ertrag:
     * RecoverySlotIdx ist dessen Suchbeginn, nicht sein Ende. Die allgemeine Batterie-
     * Ersatzkostenkurve bleibt unverändert, damit andere Verbraucher nicht beeinflusst werden.
     */
    const recoveryIdx = state.reserveFloor.recoverySlotIdx;
    let replacementCt = 28;
    if (recoveryIdx !== null) {
        let surplusKwh = 0;
        let minImportCt = null;
        const end = Math.min(state.slots.length - 1, recoveryIdx + 48);
        for (let i = Math.max(slotIdx, recoveryIdx); i <= end; i++) {
            const slot = state.slots[i];
            surplusKwh += Math.max(0, slot.pvKwh - slot.houseKwh);
            if (slot.importCt !== null && Number.isFinite(slot.importCt)) {
                minImportCt = minImportCt === null ? slot.importCt : Math.min(minImportCt, slot.importCt);
            }
        }
        replacementCt = surplusKwh >= 3 - exports.EPS ? Math.min(4, minImportCt ?? 4) : (minImportCt ?? 28);
    }
    const scarceFutureCt = peakFutureImportCt(state, slotIdx);
    return replacementCt <= 12 && replacementCt + 4 <= scarceFutureCt;
}
/** Bewertet einen Einzel-Kandidaten (höher = besser). -Infinity = hart unzulässig. */
function scoreCandidate(input, state, candidate, weights) {
    const slot = state.slots[candidate.slotIdx];
    if (!slot || candidate.energyKwh <= exports.EPS)
        return -Infinity;
    const consumer = state.consumers.find((c) => c.consumerId === candidate.consumerId);
    if (!consumer || consumer.remainingKwh <= exports.EPS)
        return -Infinity;
    if (consumer.slotAllowed && !consumer.slotAllowed(slot.startIso))
        return -Infinity;
    if (slot.startMs >= consumer.deadlineMs)
        return -Infinity;
    if (candidate.slotIdx < consumer.earliestSlotIdx)
        return -Infinity;
    if (candidate.kind === "battery_discharge")
        return -Infinity;
    if (candidate.source === "grid") {
        if (!slot.gridAllowed || slot.importCt === null)
            return -Infinity;
        if (!consumer.gridEligible)
            return -Infinity;
        if (!weights.allowOptimization && input.globalMode === "off")
            return -Infinity;
        if (candidate.kind === "battery_charge" && input.prices.source === "dynamic_tariff" &&
            !state.priceBridge?.usable)
            return -Infinity;
        if (candidate.kind === "battery_charge" && input.prices.source != null &&
            input.prices.source !== "dynamic_tariff")
            return -Infinity;
        if (candidate.kind === "battery_charge" && state.priceBridge?.usable) {
            const bridge = state.priceBridge;
            if (!(bridge.gridEnergyKwh > exports.EPS) || !bridge.chargeStartIso || !bridge.chargeEndIso ||
                slot.startMs < Date.parse(bridge.chargeStartIso) ||
                Date.parse(slot.endIso) > Date.parse(bridge.chargeEndIso))
                return -Infinity;
        }
    }
    if (candidate.source === "pv_surplus") {
        const shared = consumer.kind === "climate" ? consumer.sharedPowerGroupId ?? null : null;
        if (shared) {
            const groupCap = sharedClimateGroupCapKwh(state.consumers, shared);
            const already = slot.sharedClimateElecKwh[shared] ?? 0;
            const incremental = Math.max(0, Math.min(candidate.energyKwh, groupCap - already));
            if (incremental > exports.EPS && slot.remainPvKwh + exports.EPS < incremental)
                return -Infinity;
            /* incremental≈0: Gruppe elektrisch gedeckt — Komfort-Freigabe ohne PV-Last erlaubt. */
        }
        else if (slot.remainPvKwh + exports.EPS < candidate.energyKwh) {
            return -Infinity;
        }
        if (candidate.kind === "battery_charge" && !weights.allowPvCharge)
            return -Infinity;
    }
    if (candidate.source === "battery") {
        if (!state.passiveBatteryEnergyAvailable)
            return -Infinity;
        if (!consumer.batteryEligible)
            return -Infinity;
        if (!weights.allowOptimization)
            return -Infinity;
        const shared = consumer.kind === "climate" ? consumer.sharedPowerGroupId ?? null : null;
        let drawNeed = candidate.energyKwh;
        if (shared) {
            const groupCap = sharedClimateGroupCapKwh(state.consumers, shared);
            const already = slot.sharedClimateElecKwh[shared] ?? 0;
            drawNeed = Math.max(0, Math.min(candidate.energyKwh, groupCap - already));
            if (drawNeed <= exports.EPS) {
                /* Gruppe elektrisch gedeckt — Komfort ohne Batteriezugriff. */
            }
            else {
                const floor = dischargeFloorKwh(state, candidate.slotIdx);
                const draw = drawNeed / Math.max(state.dischargeEff, 0.1);
                const socAt = projectedSocAt(state, candidate.slotIdx);
                if (socAt - draw < floor - exports.EPS)
                    return -Infinity;
                const usable = (0, battery_reserve_floor_1.usableBatteryEnergyKwh)(socAt, floor, state.dischargeEff);
                if (usable + exports.EPS < drawNeed)
                    return -Infinity;
                const need = Math.min(drawNeed, consumer.remainingKwh);
                if (slot.remainPvKwh + exports.EPS >= need)
                    return -Infinity;
            }
        }
        else {
            const floor = dischargeFloorKwh(state, candidate.slotIdx);
            const draw = candidate.energyKwh / Math.max(state.dischargeEff, 0.1);
            const socAt = projectedSocAt(state, candidate.slotIdx);
            if (socAt - draw < floor - exports.EPS)
                return -Infinity;
            const usable = (0, battery_reserve_floor_1.usableBatteryEnergyKwh)(socAt, floor, state.dischargeEff);
            if (usable + exports.EPS < candidate.energyKwh)
                return -Infinity;
            /*
             * Keine Batterie-Entladung solange derselbe Slot noch PV-Surplus hat —
             * sonst entsteht künstliche Export-Arbitrage (PV einspeisen, Klima aus Batterie).
             */
            const need = Math.min(candidate.energyKwh, consumer.remainingKwh);
            if (slot.remainPvKwh + exports.EPS >= need)
                return -Infinity;
            /*
             * Wallbox: in PV-Surplus-Slots nicht aus Batterie (auch wenn remainPv schon
             * von battery_charge verbraucht wurde — sonst Roundtrip statt Direktladung).
             */
            if (candidate.kind === "wallbox" && slot.surplusKwh > 0.05)
                return -Infinity;
        }
    }
    // Fahrzeug-Hold sperrt nur das Entladen, nicht das geplante Laden der Batterie (Auto + Batterie zusammen).
    if (candidate.source === "grid" && candidate.kind === "battery_charge" && slot.evGridReserved && state.gridLimitW == null) {
        return -Infinity;
    }
    if (candidate.kind === "immersion_heater" &&
        candidate.source !== "pv_surplus" &&
        candidate.source !== "battery") {
        return -Infinity;
    }
    if (candidate.kind === "immersion_heater" && !weights.allowThermalAuto)
        return -Infinity;
    const e = Math.min(candidate.energyKwh, consumer.remainingKwh);
    const slotMs = slot.startMs;
    const horizonH = horizonHours(state.slots);
    const urg = slotUrgency(consumer.deadlineMs, slotMs, horizonH);
    let priority = 0.85;
    if (candidate.kind === "wallbox") {
        priority = consumer.energyGoalHard ? 4.2 * weights.vehicleUrgencyBoost : 1.15 * weights.vehicleUrgencyBoost;
    }
    else if (candidate.kind === "climate" && consumer.mandatory) {
        priority = 2.6 * weights.comfortWeight;
    }
    else if (candidate.kind === "immersion_heater") {
        if (consumer.thermalBeforeDeadline) {
            priority = 1.75 * weights.thermalDeadlineWeight;
        }
        else if (consumer.thermalSoftOnly) {
            /** Soft: Peer zu Flex/Batterie-Charge — Wirtschaftlichkeit im Score, nicht Komfort-Boost. */
            priority = 1.0 * weights.flexShiftWeight;
        }
        else {
            priority = 1.25 * weights.comfortWeight;
        }
    }
    else if (candidate.kind === "battery_charge") {
        priority =
            state.socKwh < state.reserveKwh - exports.EPS
                ? 2.1 * weights.reserveProtectWeight
                : 1.05 * weights.socTargetWeight;
    }
    else if (candidate.kind === "climate") {
        priority = 0.95 * weights.flexShiftWeight;
    }
    let score = e * priority * 0.38;
    /*
     * Deadline-Urgency: globaler Restbedarf (nicht Slot-Nähe zur Deadline).
     * Sonst gewinnen teure Spät-Slots gegen günstige Früh-Slots.
     */
    const needUrgency = Number.isFinite(consumer.deadlineMs)
        ? Math.max(0.15, Math.min(1.8, consumer.remainingKwh / Math.max(e, 0.25)))
        : 0;
    if (candidate.source !== "grid") {
        score += e * urg * weights.deadlineWeight * (consumer.energyGoalHard ? 0.5 : 0.12);
    }
    else {
        score += e * needUrgency * 0.08 * weights.deadlineWeight;
    }
    if (candidate.kind === "wallbox") {
        const pvRem = pvBeforeDeadlineKwh(state, consumer.deadlineMs, consumer.slotAllowed);
        const safePv = pvRem * state.pvConfidence;
        if (consumer.energyGoalHard &&
            candidate.source === "grid" &&
            state.pvConfidence >= 0.7 &&
            safePv + exports.EPS >= consumer.remainingKwh) {
            score -= e * 4.5 * weights.costWeight;
        }
        else if (candidate.source === "grid" && state.pvConfidence >= 0.7 && safePv > exports.EPS) {
            score -= e * Math.max(0, consumer.remainingKwh - safePv) * 0.05 * weights.costWeight;
        }
        if (candidate.source === "pv_surplus") {
            if (consumer.energyGoalHard) {
                score += e * 0.55 * weights.pvOpportunityWeight;
                if (pvRem > exports.EPS)
                    score += e * 0.25;
            }
            score += softPvDeferToCheaperGridDelta(state, consumer, slot, candidate.slotIdx, e, priority, weights);
        }
        if (consumer.energyGoalHard && state.pvConfidence < 0.7 && candidate.source === "grid") {
            score += e * (0.7 - state.pvConfidence) * weights.deadlineWeight * 0.35;
        }
        /** Netzbedarf: günstige Slots stark bevorzugen (marginale ct). */
        if (candidate.source === "grid" && slot.importCt !== null) {
            const deficit = Math.max(0, consumer.remainingKwh - safePv);
            if (consumer.energyGoalHard && (deficit > exports.EPS || state.pvConfidence < 0.7)) {
                score += e * 1.1 * weights.deadlineWeight;
            }
            score -= e * (slot.importCt / 100) * weights.costWeight * 2.8;
            score += gridSpillCostEur(state, consumer, candidate.slotIdx, e) * weights.costWeight * 2.2;
        }
    }
    if (candidate.kind === "immersion_heater") {
        if (consumer.thermalSoftOnly) {
            /*
             * Soft-IH: PV oder — eng gegated — passive Batterie-Brücke. Netz bleibt immer
             * ausgeschlossen; Policy, thermische Lücke, Reserve und Ersatzkosten müssen passen.
             */
            if (candidate.source !== "pv_surplus" &&
                (candidate.source !== "battery" ||
                    !softThermalBatteryBridgeAllowed(input, state, consumer, candidate.slotIdx))) {
                return -Infinity;
            }
            /*
             * BLOCK B — Thermal Opportunity Gate: additiver Score-Malus (kein Veto), wenn vor
             * thermalEmptyAtIso ein deutlich besseres PV-Fenster existiert als am aktuellen
             * Kandidaten-Slot ("muss jetzt laufen oder kann sicher warten?"). Fällt bei fehlender
             * Deadline, fehlender/niedriger PV-Forecast-Confidence (Learning Gate) oder zu wenigen
             * PV-Slots automatisch auf bisheriges Scoring zurück (defer=false → kein Effekt).
             */
            const thermalOpportunity = (0, thermal_opportunity_gate_1.evaluateThermalDeferOpportunity)({
                candidateSlotStartMs: slot.startMs,
                thermalEmptyAtMs: input.thermal?.estimatedEmptyAtIso
                    ? Date.parse(input.thermal.estimatedEmptyAtIso)
                    : null,
                pvSlots: input.pv.slots,
                pvForecastConfidence01: state.pvConfidence,
                learnedPriceTimingScore: input.thermal?.learnedPriceTimingScore ?? null,
            });
            if (thermalOpportunity.defer) {
                score -= e * weights.costWeight * thermal_opportunity_gate_1.THERMAL_OPPORTUNITY_DEFER_SCORE_WEIGHT;
                state.thermalOpportunityDeferSeen = true;
            }
            if (thermalOpportunity.changedByLearning) {
                state.thermalOpportunityChangedByLearning = true;
            }
            if (state.thermalOpportunityLastExplanation === undefined || thermalOpportunity.learning.usable) {
                state.thermalOpportunityLastExplanation = thermalOpportunity;
            }
            score -= e * priority * 0.38;
            const peakEur = peakFutureImportCt(state, candidate.slotIdx) * 0.01;
            const socAt = projectedSocAt(state, candidate.slotIdx);
            const batRoom = Math.max(0, Math.min(state.capacityKwh - socAt, state.batteryTargetKwh - socAt));
            const batConsumer = state.consumers.find((c) => c.kind === "battery_charge");
            const batStillWants = batConsumer != null && batConsumer.remainingKwh > 0.4;
            const recMs = state.nextReliablePvMs;
            const emptyMs = input.thermal?.estimatedEmptyAtIso
                ? Date.parse(input.thermal.estimatedEmptyAtIso)
                : Number.NaN;
            const softUrgency = (0, thermal_soft_urgency_1.resolveThermalSoftUrgency)({
                nowMs: state.nowMs,
                emptyMs: Number.isFinite(emptyMs) ? emptyMs : null,
                nextReliablePvMs: recMs,
            });
            const needScale = softUrgency.needScale;
            /*
             * Kein fixer 0.25-Floor: Overnight-Lücke (needScale hoch) wirtschaftlich speichern.
             * Mehrtägige Restreichweite → needScale≈0, kein Soft-Dump gegen Export.
             */
            const storeEur = peakEur * weights.costWeight * (0.85 * needScale - 0.05);
            score += e * storeEur;
            /*
             * Live-Surplus jetzt (PV−Haus ≥ Min-Stufe, SOC hoch, Soft-Headroom): Soft im
             * NOW-Slot vor Batterie-Nachladen und vor Wochenend-PV — sonst bleibt der Plan
             * auf Samstag während tagsüber eingespeist wird (Dashboard 0.1.322).
             * Bei bekannter mehrtägiger Reichweite kein Live-Snack nur wegen Headroom.
             */
            const liveNow = candidate.source === "pv_surplus" &&
                input.preferImmersionLiveSurplusNow === true &&
                (candidate.slotIdx === 0 ||
                    (slot.startMs <= state.nowMs && Date.parse(slot.endIso) > state.nowMs));
            if (liveNow && !softUrgency.skipWeakSoftWindows) {
                score += e * weights.flexShiftWeight * 3.5 + 1.2;
            }
            else if (batRoom > 0.4 || batStillWants) {
                /** Bei Overnight-Lücke (needScale hoch) Soft weniger gegen Batterie abstrafen. */
                const batPen = 0.65 * (1 - 0.55 * needScale);
                score -= e * peakEur * weights.costWeight * weights.socTargetWeight * batPen;
            }
            else if (batRoom <= 0.4 && !batStillWants && needScale > 0.2) {
                /** Batterie satt + Speichernutzen: Soft belohnen (skaliert). */
                score += e * weights.flexShiftWeight * 0.42 * needScale;
            }
            /*
             * Soft mit emptyAt-Deadline: zusätzlich Earliness/Pressure wie Hard —
             * sonst gewinnt Wochenend-PV im Soft-Score trotz gefilterter Deadline-Slots
             * nicht ausreichend gegen Klima um heutige Surplus-Fenster.
             */
            if (Number.isFinite(consumer.deadlineMs) && slotMs < consumer.deadlineMs) {
                const feas = thermalFeasibility(state, consumer);
                const pressure = Math.max(0, feas.pressure);
                const tightWeight = pressure / (1 + pressure);
                const horizonToDeadlineMs = Math.max(exports.SLOT_H * 3600_000, consumer.deadlineMs - state.nowMs);
                const earliness = Math.max(0, 1 - (slotMs - state.nowMs) / horizonToDeadlineMs);
                score +=
                    e *
                        weights.thermalDeadlineWeight *
                        (0.35 * tightWeight * Math.min(2.0, pressure) + 0.55 * earliness + 0.25 * needScale);
            }
        }
        else if (consumer.thermalBeforeDeadline && slotMs < consumer.deadlineMs) {
            score += e * weights.thermalDeadlineWeight * 0.42;
            /*
             * Kontinuierliche Feasibility-Pressure (kein if pressure≥X-Sprung):
             * pressure = remaining / lieferbare PV-Kapazität vor Deadline.
             * slackWeight→1 bei viel Kapazität, tightWeight→1 bei Knappheit.
             */
            const feas = thermalFeasibility(state, consumer);
            const pressure = Math.max(0, feas.pressure);
            const slackWeight = 1 / (1 + pressure);
            const tightWeight = pressure / (1 + pressure);
            const hoursToDeadline = (consumer.deadlineMs - slotMs) / 3600_000;
            const slackH = Math.max(exports.SLOT_H, (consumer.deadlineMs - Math.max(slotMs, state.nowMs)) / 3600_000);
            const needH = consumer.remainingKwh / Math.max((consumer.maxPowerW ?? 1700) / 1000, exports.EPS);
            const timePressure = needH / slackH;
            /** Earliness relativ zur Deadline-Restzeit — keine feste Stundenkonstante. */
            const horizonToDeadlineMs = Math.max(exports.SLOT_H * 3600_000, consumer.deadlineMs - state.nowMs);
            const earliness = Math.max(0, 1 - (slotMs - state.nowMs) / horizonToDeadlineMs);
            if (hoursToDeadline > 1) {
                score +=
                    e *
                        slackWeight *
                        Math.min(1.0, hoursToDeadline / Math.max(horizonH, 8)) *
                        0.12;
            }
            score +=
                e *
                    weights.thermalDeadlineWeight *
                    tightWeight *
                    (0.55 * Math.min(2.0, pressure) +
                        0.35 * Math.min(2.0, timePressure) +
                        0.4 * earliness);
            if (slot.remainPvKwh > exports.EPS && feas.peakRemainPv > exports.EPS) {
                score -=
                    e * tightWeight * (slot.remainPvKwh / feas.peakRemainPv) * 0.15;
            }
        }
        if (!consumer.thermalSoftOnly) {
            if (slot.remainPvKwh > exports.EPS && slot.surplusKwh > exports.EPS) {
                score +=
                    e *
                        (slot.remainPvKwh / Math.max(slot.surplusKwh, exports.EPS)) *
                        weights.flexShiftWeight *
                        0.28;
            }
            /** Volle Mindeststufe belohnen. */
            if (consumer.minPowerW && e + exports.EPS >= energyFromPowerW(consumer.minPowerW)) {
                score += 0.08;
            }
            /*
             * Thermischer Flexspeicher: bei PV und Batterie über Reserve-Floor
             * Wärme vorladen → spätere elektrische Flexibilität. Bei hartem Fahrzeugziel
             * PV bewusst freigeben (kein festes Add-on-Ranking — Score).
             */
            if (candidate.source === "pv_surplus") {
                const floor = dischargeFloorKwh(state, candidate.slotIdx);
                const socAt = projectedSocAt(state, candidate.slotIdx);
                const batAboveFloor = socAt > floor + 0.5;
                const batNearTarget = state.batteryTargetKwh > exports.EPS && socAt + 0.25 >= state.batteryTargetKwh;
                const wbC = state.consumers.find((c) => c.kind === "wallbox");
                const hardVehicle = wbC != null && wbC.energyGoalHard && wbC.remainingKwh > 1.0;
                if (batAboveFloor && (batNearTarget || socAt >= state.capacityKwh * 0.8)) {
                    score += e * weights.flexShiftWeight * 0.42;
                }
                if (hardVehicle) {
                    score -= e * weights.vehicleUrgencyBoost * 0.65;
                }
            }
        }
        /**
         * Surplus-Konkurrenz-Boost: Wenn der Gesamt-PV-Surplus (surplusKwh, vor allen Allocations)
         * ausreicht für den IH allein (≥ minPowerW), bekommt der IH einen Score-Bonus damit er
         * VOR Klima allokiert wird. Ohne diesen Boost würde Klima (höherer Komfort-Priority)
         * zuerst zugeteilt, danach bleibt remainPvKwh unter 1700W und der IH findet keinen Slot.
         *
         * Beispiel: 2711W PV − 373W Hauslast = 2338W Surplus ≥ 1700W IH → Boost aktiv.
         * IH belegt 1700W, verbleibend 638W → Klima (700W) findet nicht mehr rein.
         * Das ist korrekt: bei 2338W Surplus hat IH Vorrang vor Komfort-Kühlung.
         * Bei 2411W Surplus (≥ 1700 + 700 + Margin) könnten beide laufen — dann soll
         * der Allocator nach der IH-Allocation auch Klima noch bedienen.
         */
        if (candidate.source === "pv_surplus") {
            const minE = consumer.minPowerW && consumer.minPowerW > 0 ? energyFromPowerW(consumer.minPowerW) : 0;
            const softUrgencyBoost = consumer.thermalSoftOnly
                ? (0, thermal_soft_urgency_1.resolveThermalSoftUrgency)({
                    nowMs: state.nowMs,
                    emptyMs: input.thermal?.estimatedEmptyAtIso
                        ? Date.parse(input.thermal.estimatedEmptyAtIso)
                        : null,
                    nextReliablePvMs: state.nextReliablePvMs,
                })
                : null;
            const skipSoftCrumbBoost = softUrgencyBoost?.skipWeakSoftWindows === true &&
                minE > 0 &&
                slot.remainPvKwh + exports.EPS < 2 * minE;
            if (minE > 0 && slot.surplusKwh + exports.EPS >= minE && !skipSoftCrumbBoost) {
                // Gesamt-PV (vor jeder Allocation) reicht für IH: Vorrang vor Klima.
                score += e * weights.flexShiftWeight * 2.8 + 0.6;
            }
        }
    }
    if (candidate.kind === "climate") {
        if (consumer.mandatory) {
            const earliness = Math.max(0, 1 - (slotMs - state.nowMs) / (2 * 3600_000));
            score += e * weights.comfortWeight * (0.35 + earliness * 0.25);
        }
        else if (slot.remainPvKwh > exports.EPS) {
            const pvRich = slot.remainPvKwh / Math.max(energyFromPowerW(consumer.maxPowerW ?? 900), exports.EPS);
            score += e * Math.min(1.2, pvRich) * weights.flexShiftWeight * 0.22;
        }
    }
    if (candidate.kind === "battery_charge") {
        const socBefore = projectedSocAt(state, candidate.slotIdx);
        const room = state.batteryTargetKwh - socBefore;
        if (room > exports.EPS) {
            score += e * (Math.min(e, room) / room) * weights.socTargetWeight * 0.28;
        }
        if (socBefore < state.reserveKwh - exports.EPS) {
            score += e * weights.reserveProtectWeight * 0.35;
        }
        if (candidate.source === "pv_surplus" && weights.batterySurplusMinFactor > 1) {
            const pvRatio = slot.remainPvKwh / Math.max(slot.surplusKwh, exports.EPS);
            if (pvRatio < 0.5)
                score -= e * (weights.batterySurplusMinFactor - 1) * 0.12;
        }
        if (candidate.source === "pv_surplus") {
            score += softPvDeferToCheaperGridDelta(state, consumer, slot, candidate.slotIdx, e, priority, weights);
        }
        if (candidate.source === "grid" && socBefore >= state.reserveKwh - exports.EPS) {
            score -= e * 0.06 * weights.costWeight;
        }
        if (candidate.source === "grid") {
            score += gridSpillCostEur(state, consumer, candidate.slotIdx, e) * weights.costWeight * 2.2;
        }
    }
    if (candidate.source === "grid" && candidate.kind !== "wallbox") {
        score -= e * ctCostPerKwh(slot.importCt) * weights.costWeight;
    }
    if (candidate.source === "pv_surplus") {
        score -= e * exportOpportunityPerKwh(slot.exportCt) * weights.pvOpportunityWeight;
    }
    if (candidate.source === "battery") {
        score -= batteryDischargeOpportunityScore(state, candidate.slotIdx, e, weights);
        /** Harte Deadlines: Batterie-Flex etwas belohnen, wenn Recovery die kWh ersetzt. */
        if (consumer.energyGoalHard || consumer.thermalBeforeDeadline) {
            const repl = state.reserveFloor.replacementCtBySlot[candidate.slotIdx] ?? 28;
            if (repl < 12)
                score += e * 0.22 * weights.deadlineWeight;
        }
    }
    if (candidate.conservativeGrid)
        score += e * 0.1 * weights.deadlineWeight;
    return score;
}
function reasonCodesForCandidate(input, candidate, state, wbPresenceCodes) {
    const codes = [];
    const slot = state.slots[candidate.slotIdx];
    if (candidate.kind === "wallbox") {
        codes.push(reason_codes_1.REASON.VEHICLE_PRESENCE_REQUIRED);
        if (!candidate.mandatory)
            codes.push(reason_codes_1.REASON.VEHICLE_TARGET_SOFT);
        if (candidate.source === "pv_surplus") {
            codes.push(reason_codes_1.REASON.PV_EXPECTED_BEFORE_DEADLINE, reason_codes_1.REASON.PV_SURPLUS_AVAILABLE, reason_codes_1.REASON.VEHICLE_PV_WINDOW_AVAILABLE);
            codes.push(...wbPresenceCodes.filter((c) => /predicted|explicit|available_now/.test(c)));
        }
        if (candidate.source === "grid") {
            codes.push(reason_codes_1.REASON.VEHICLE_IMPORT_WINDOW_AVAILABLE);
            if (candidate.mandatory)
                codes.push(reason_codes_1.REASON.VEHICLE_DEADLINE_REQUIRED);
            codes.push(candidate.conservativeGrid || state.pvConfidence < 0.7
                ? reason_codes_1.REASON.GRID_IMPORT_CONSERVATIVE_DEADLINE
                : reason_codes_1.REASON.GRID_IMPORT_COST_OPTIMAL);
        }
        if (candidate.source === "battery") {
            codes.push(reason_codes_1.REASON.BATTERY_FROM_RESERVE_FLEX);
            if (candidate.mandatory)
                codes.push(reason_codes_1.REASON.VEHICLE_DEADLINE_REQUIRED);
        }
    }
    if (candidate.kind === "immersion_heater") {
        codes.push(reason_codes_1.REASON.THERMAL_FLEX_AVAILABLE, reason_codes_1.REASON.MIN_POWER_SLOT);
        if (candidate.source === "pv_surplus")
            codes.push(reason_codes_1.REASON.PV_SURPLUS_AVAILABLE);
        const cons = state.consumers.find((c) => c.consumerId === candidate.consumerId);
        if (candidate.source === "battery") {
            codes.push(reason_codes_1.REASON.BATTERY_FROM_RESERVE_FLEX);
            if (cons?.thermalSoftOnly)
                codes.push(reason_codes_1.REASON.THERMAL_BATTERY_BRIDGE);
        }
        if (cons?.thermalBeforeDeadline &&
            Number.isFinite(cons.deadlineMs) &&
            slot.startMs < cons.deadlineMs) {
            codes.push(reason_codes_1.REASON.THERMAL_DEADLINE_PV_WINDOW);
        }
    }
    if (candidate.kind === "climate") {
        codes.push(reason_codes_1.REASON.CLIMATE_FLEX);
        if (candidate.source === "pv_surplus")
            codes.push(reason_codes_1.REASON.PV_SURPLUS_AVAILABLE);
        if (candidate.source === "grid")
            codes.push(reason_codes_1.REASON.GRID_IMPORT_COST_OPTIMAL);
        if (candidate.source === "battery")
            codes.push(reason_codes_1.REASON.BATTERY_FROM_RESERVE_FLEX);
    }
    if (candidate.kind === "battery_charge") {
        codes.push(reason_codes_1.REASON.BATTERY_SOC_TARGET, reason_codes_1.REASON.PV_SURPLUS_AVAILABLE);
        if (candidate.source === "grid") {
            codes.push(reason_codes_1.REASON.GRID_IMPORT_COST_OPTIMAL);
            const bat = input.battery;
            codes.push(bat.chargeDeadlineIso ? reason_codes_1.REASON.BATTERY_CHARGE_DEADLINE : reason_codes_1.REASON.BATTERY_RESERVE_PROTECTED);
        }
    }
    if (candidate.kind === "other") {
        codes.push(reason_codes_1.REASON.OTHER_FLEX, reason_codes_1.REASON.PV_SURPLUS_AVAILABLE);
    }
    return codes;
}
function constraintIdsForCandidate(candidate) {
    switch (candidate.kind) {
        case "wallbox":
            return candidate.source === "grid"
                ? ["wallbox.presence", "wallbox.energy_goal"]
                : ["wallbox.presence"];
        case "immersion_heater":
            return candidate.constraintIds.length
                ? candidate.constraintIds
                : ["thermal.flex"];
        case "climate":
            return candidate.mandatory ? ["climate.comfort"] : ["climate.flex"];
        case "battery_charge":
            return ["battery.limits"];
        default:
            return candidate.constraintIds;
    }
}
function generateCandidatesForConsumer(input, state, consumer, slotIdx, wbPresenceCodes, allocations, weights) {
    const slot = state.slots[slotIdx];
    if (consumer.remainingKwh <= exports.EPS)
        return [];
    if (consumer.slotAllowed && !consumer.slotAllowed(slot.startIso))
        return [];
    if (slot.startMs >= consumer.deadlineMs)
        return [];
    if (slotIdx < consumer.earliestSlotIdx)
        return [];
    if (consumer.kind === "immersion_heater" && consumer.thermalSoftOnly) {
        const urgency = (0, thermal_soft_urgency_1.resolveThermalSoftUrgency)({
            nowMs: state.nowMs,
            emptyMs: input.thermal?.estimatedEmptyAtIso
                ? Date.parse(input.thermal.estimatedEmptyAtIso)
                : null,
            nextReliablePvMs: state.nextReliablePvMs,
        });
        const minE = consumer.minPowerW && consumer.minPowerW > 0 ? energyFromPowerW(consumer.minPowerW) : 0;
        const hoursFromNow = (slot.startMs - state.nowMs) / 3600_000;
        const continuing = input.preferImmersionLiveSurplusNow === true ||
            input.continueImmersionSoftCurrentSlot === true;
        const batteryBridge = softThermalBatteryBridgeAllowed(input, state, consumer, slotIdx);
        if (urgency.skipWeakSoftWindows && !batteryBridge) {
            const strong = minE <= exports.EPS || slot.remainPvKwh + exports.EPS >= 2 * minE;
            /*
             * Mehrtagesplanung: Bei großer thermischer Reichweite schwache Fenster
             * auslassen, ein wirklich starkes und hinreichend sicheres PV-Fenster an
             * Tag 2/3 aber als bewussten Warte-Slot zulassen. Die frühere pauschale
             * >6-h-Sperre machte den 72-h-Forecast für Soft-Wärme wirkungslos.
             */
            const trustworthyFuture = hoursFromNow <= 6 || state.pvConfidence >= 0.7;
            if ((!strong || !trustworthyFuture) && !continuing) {
                return [];
            }
        }
        else if (urgency.requireCoherentBlock && minE > exports.EPS && !continuing && !batteryBridge) {
            if (slot.remainPvKwh + exports.EPS < 2 * minE) {
                return [];
            }
        }
    }
    /*
     * Soft-Precharge: laufenden Slot ohne Live-Prefer nicht neu anbrechen
     * (Mid-Slot-Restart). Ausnahme: Prefer ODER Fortsetzen aus vorherigem Plan —
     * sonst Relais-Takten (aus → Pause → wieder an) bei jedem Replan.
     */
    if (consumer.kind === "immersion_heater" &&
        consumer.thermalSoftOnly &&
        slot.startMs < state.nowMs &&
        input.preferImmersionLiveSurplusNow !== true &&
        input.continueImmersionSoftCurrentSlot !== true) {
        return [];
    }
    const already = alreadyAllocatedForConsumer(allocations, consumer, slot.startIso);
    if (consumer.maxPowerW !== null && consumer.maxPowerW > 0) {
        const headroom = energyFromPowerW(consumer.maxPowerW) - already;
        if (headroom <= exports.EPS)
            return [];
    }
    let chunk = maxChunkKwh(consumer, slot);
    if (consumer.maxPowerW !== null && consumer.maxPowerW > 0) {
        chunk = Math.min(chunk, Math.max(0, energyFromPowerW(consumer.maxPowerW) - already));
    }
    if (chunk <= exports.EPS)
        return [];
    const out = [];
    const sources = [];
    /*
     * PV-Surplus für alle Flex-Verbraucher inkl. Wallbox (auch Modus now) —
     * sonst Grid-Strafe „PV reicht vor Deadline“ ohne PV-Kandidat → Ziel unerreicht.
     */
    if (slot.remainPvKwh > exports.EPS)
        sources.push("pv_surplus");
    /*
     * Shared-AC: zweite Unit derselben Gruppe darf auch bei remainPv≈0 noch einen
     * pv_surplus-Kandidaten bekommen (elektrische Last bereits von der ersten Unit gedeckt).
     */
    if (consumer.kind === "climate" &&
        consumer.sharedPowerGroupId &&
        (slot.sharedClimateElecKwh[consumer.sharedPowerGroupId] ?? 0) > exports.EPS &&
        !sources.includes("pv_surplus")) {
        sources.push("pv_surplus");
    }
    if (consumer.gridEligible && slot.gridAllowed && slot.importCt !== null) {
        const mutexBattery = consumer.kind === "wallbox" && batteryGridInSlotKwh(allocations, slot.startIso) > exports.EPS;
        const mutexEv = consumer.kind === "battery_charge" &&
            state.gridLimitW == null &&
            (slot.evGridReserved || wallboxGridInSlotKwh(allocations, slot.startIso) > exports.EPS);
        if (!mutexBattery && !mutexEv)
            sources.push("grid");
    }
    const batFloor = dischargeFloorKwh(state, slotIdx);
    const usableBat = (0, battery_reserve_floor_1.usableBatteryEnergyKwh)(projectedSocAt(state, slotIdx), batFloor, state.dischargeEff);
    if (consumer.batteryEligible &&
        usableBat > exports.EPS &&
        // PV im Slot deckt den Chunk → keine Batterie-Kandidaten (Export-Arbitrage).
        slot.remainPvKwh + exports.EPS < Math.min(chunk, consumer.remainingKwh)) {
        sources.push("battery");
    }
    let immersionMinE = 0;
    if (consumer.kind === "immersion_heater") {
        sources.length = 0;
        const minE = consumer.minPowerW && consumer.minPowerW > 0 ? energyFromPowerW(consumer.minPowerW) : 0;
        immersionMinE = minE;
        // Keine Teil-Slots unter Mindeststufe (sonst Runtime stage 0).
        if (slot.remainPvKwh + exports.EPS >= Math.max(minE, exports.EPS))
            sources.push("pv_surplus");
        const pvBeforeDl = pvBeforeDeadlineKwh(state, consumer.deadlineMs, consumer.slotAllowed);
        /* Batterie für Hard/Pflicht; Soft ausschließlich über das enge Policy-/Recovery-Gate. */
        const thermalNeedsBattery = !consumer.thermalSoftOnly &&
            consumer.thermalBeforeDeadline &&
            pvBeforeDl + exports.EPS < consumer.remainingKwh &&
            usableBat + exports.EPS >= Math.max(minE, exports.EPS) &&
            slot.remainPvKwh + exports.EPS < Math.max(minE, exports.EPS);
        /*
         * Hard-Min-Guard: Boiler ist am/nahe Mindesttemperatur.
         * Auch wenn PV "bis Deadline" rechnerisch reichen würde, muss die Mindeststufe
         * jetzt fahrbar sein (PV+Battery), damit der Pflichtfall nicht auf später driftet.
         */
        const hardNeedsBatteryNow = consumer.mandatory &&
            consumer.thermalBeforeDeadline &&
            usableBat + exports.EPS >= Math.max(minE, exports.EPS) &&
            slot.remainPvKwh + exports.EPS < Math.max(minE, exports.EPS) &&
            slot.remainPvKwh + usableBat + exports.EPS >= Math.max(minE, exports.EPS);
        const softNeedsBattery = consumer.thermalSoftOnly &&
            softThermalBatteryBridgeAllowed(input, state, consumer, slotIdx) &&
            usableBat + exports.EPS >= Math.max(minE, exports.EPS) &&
            slot.remainPvKwh + exports.EPS < Math.max(minE, exports.EPS);
        if (thermalNeedsBattery || hardNeedsBatteryNow || softNeedsBattery)
            sources.push("battery");
    }
    if (consumer.kind === "battery_charge") {
        sources.length = 0;
        if (slot.remainPvKwh > exports.EPS && state.modePolicy.allowPvCharge)
            sources.push("pv_surplus");
        if (consumer.gridEligible &&
            slot.gridAllowed &&
            slot.importCt !== null &&
            (state.gridLimitW != null || (!slot.evGridReserved && wallboxGridInSlotKwh(allocations, slot.startIso) <= exports.EPS))) {
            sources.push("grid");
        }
    }
    for (const source of sources) {
        let take = chunk;
        if (source === "pv_surplus") {
            const shared = consumer.kind === "climate" ? consumer.sharedPowerGroupId ?? null : null;
            if (shared) {
                const groupCap = sharedClimateGroupCapKwh(state.consumers, shared);
                const already = slot.sharedClimateElecKwh[shared] ?? 0;
                const room = Math.max(0, groupCap - already);
                /*
                 * Elektrisch nur room aus PV; Komfort-Chunk trotzdem bis maxPower —
                 * applyCandidate verbucht Unit-Allokation und belastet PV nur incremental.
                 */
                if (room <= exports.EPS) {
                    take = Math.min(take, consumer.remainingKwh);
                }
                else {
                    take = Math.min(take, Math.max(room, energyFromPowerW(consumer.maxPowerW ?? 0)));
                    take = Math.min(take, Math.max(slot.remainPvKwh, room));
                }
            }
            else {
                take = Math.min(take, slot.remainPvKwh);
            }
            take = applyMinPower(take, consumer.minPowerW, take, consumer.remainingKwh);
        }
        else if (source === "battery") {
            take = Math.min(take, usableBat);
            if (consumer.kind === "immersion_heater" && immersionMinE > exports.EPS) {
                const needed = Math.min(consumer.remainingKwh, immersionMinE);
                if (usableBat + exports.EPS < needed)
                    continue;
                /*
                 * Fahrbare IH-Stufe erzwingen: mindestens minE allokieren (Hard/Batterie).
                 */
                take = Math.max(take, needed);
                take = applyMinPower(take, consumer.minPowerW, take, consumer.remainingKwh);
            }
            else {
                take = applyMinPower(take, consumer.minPowerW, take, consumer.remainingKwh);
            }
        }
        else {
            take = applyMinPower(take, consumer.minPowerW, take, consumer.remainingKwh);
        }
        if (consumer.kind === "battery_charge" && source === "grid" && state.gridLimitW != null &&
            (slot.evGridReserved || wallboxGridInSlotKwh(allocations, slot.startIso) > exports.EPS)) {
            take = Math.min(take, batteryGridHeadroomKwh(state, slot, allocations, slot.startIso));
        }
        if (consumer.kind === "battery_charge" && source === "grid" && state.priceBridge?.usable) {
            const alreadyGrid = allocations.filter(a => a.kind === "battery_charge" && a.energySource === "grid")
                .reduce((sum, a) => sum + a.allocatedEnergyKwh, 0);
            take = Math.min(take, Math.max(0, state.priceBridge.gridEnergyKwh - alreadyGrid));
            // Je Viertelstunde nicht mehr als die Rechnung vorsieht (Ladekurve „schonend“).
            const planned = bridgeSlotGridKwh(state.priceBridge, slot.startIso);
            if (planned !== null) {
                const inSlot = allocatedInSlotKwh(allocations, consumer.consumerId, slot.startIso);
                take = Math.min(take, Math.max(0, planned - inSlot));
            }
        }
        if (take <= exports.EPS)
            continue;
        if (consumer.minPowerW &&
            consumer.minPowerW > 0 &&
            take + exports.EPS < energyFromPowerW(consumer.minPowerW)) {
            continue;
        }
        const conservativeGrid = consumer.kind === "wallbox" &&
            source === "grid" &&
            consumer.energyGoalHard &&
            state.pvConfidence < 0.7;
        const base = {
            slotIdx,
            consumerId: consumer.consumerId,
            kind: consumer.kind,
            energyKwh: take,
            source,
            constraintIds: [],
            reasonCodes: [],
            maxPowerW: consumer.maxPowerW,
            deadlineMs: consumer.deadlineMs,
            mandatory: consumer.mandatory,
            conservativeGrid,
        };
        base.reasonCodes = reasonCodesForCandidate(input, base, state, wbPresenceCodes);
        base.constraintIds = constraintIdsForCandidate(base);
        if (consumer.kind === "immersion_heater" && consumer.thermalBeforeDeadline) {
            if (slot.startMs < consumer.deadlineMs) {
                base.constraintIds = ["thermal.flex", "thermal.deadline"];
            }
        }
        out.push(base);
    }
    return out;
}
/** @returns true wenn Energie tatsächlich verbucht wurde. */
function applyCandidate(state, candidate, allocations) {
    const slot = state.slots[candidate.slotIdx];
    const consumer = state.consumers.find((c) => c.consumerId === candidate.consumerId);
    if (!consumer)
        return false;
    const already = alreadyAllocatedForConsumer(allocations, consumer, slot.startIso);
    let e = candidate.energyKwh;
    if (candidate.maxPowerW !== null && candidate.maxPowerW > 0) {
        e = Math.min(e, Math.max(0, energyFromPowerW(candidate.maxPowerW) - already));
    }
    e = Math.min(e, consumer.remainingKwh);
    if (e <= exports.EPS)
        return false;
    if (consumer.minPowerW &&
        consumer.minPowerW > 0 &&
        already <= exports.EPS &&
        e + exports.EPS < energyFromPowerW(consumer.minPowerW)) {
        return false;
    }
    /*
     * Shared Outdoor Unit: elektrische PV-/Batterie-Last pro Gruppe nur einmal.
     * Komfort-Allocation (pushAlloc / remainingKwh) bleibt pro Unit — Runtime braucht
     * allocatedPowerW > 0 je Innengerät. Incremental = max(0, groupCap - alreadyGroup).
     */
    const sharedGroup = consumer.kind === "climate" ? consumer.sharedPowerGroupId ?? null : null;
    let electricalE = e;
    if (sharedGroup && (candidate.source === "pv_surplus" || candidate.source === "battery")) {
        const groupCap = sharedClimateGroupCapKwh(state.consumers, sharedGroup);
        const alreadyGroup = slot.sharedClimateElecKwh[sharedGroup] ?? 0;
        const room = Math.max(0, groupCap - alreadyGroup);
        electricalE = Math.min(e, room);
    }
    if (candidate.source === "pv_surplus") {
        if (sharedGroup && electricalE <= exports.EPS) {
            /* Gruppe elektrisch schon gedeckt — Unit trotzdem freigeben, ohne PV zu belasten. */
        }
        else {
            const taken = takePv(slot, electricalE);
            if (sharedGroup) {
                if (taken + exports.EPS < electricalE)
                    return false;
            }
            else {
                e = taken;
                electricalE = taken;
            }
        }
    }
    else if (candidate.source === "battery") {
        const drawE = sharedGroup ? electricalE : e;
        if (sharedGroup && drawE <= exports.EPS) {
            /* analog PV: keine zusätzliche Batterieentnahme */
        }
        else {
            const draw = drawE / Math.max(state.dischargeEff, 0.1);
            const floor = dischargeFloorKwh(state, candidate.slotIdx);
            const socAt = projectedSocAt(state, candidate.slotIdx);
            if (socAt - draw < floor - exports.EPS)
                return false;
            state.socDeltaBySlot[candidate.slotIdx] =
                (state.socDeltaBySlot[candidate.slotIdx] ?? 0) - draw;
            syncFinalSoc(state);
            if (!sharedGroup) {
                e = drawE;
            }
        }
    }
    else if (candidate.source === "grid") {
        if (candidate.kind === "wallbox" && batteryGridInSlotKwh(allocations, slot.startIso) > exports.EPS) {
            return false;
        }
        if (candidate.kind === "battery_charge" &&
            state.gridLimitW == null &&
            (slot.evGridReserved || wallboxGridInSlotKwh(allocations, slot.startIso) > exports.EPS)) {
            return false;
        }
    }
    if (e <= exports.EPS)
        return false;
    if (consumer.minPowerW &&
        consumer.minPowerW > 0 &&
        already <= exports.EPS &&
        e + exports.EPS < energyFromPowerW(consumer.minPowerW)) {
        if (candidate.source === "pv_surplus" && electricalE > exports.EPS) {
            slot.remainPvKwh += electricalE;
        }
        return false;
    }
    const booked = pushAlloc(allocations, slot, candidate.consumerId, candidate.kind, e, candidate.source, candidate.constraintIds, candidate.reasonCodes, candidate.maxPowerW);
    if (booked <= exports.EPS) {
        if (candidate.source === "pv_surplus" && electricalE > exports.EPS) {
            slot.remainPvKwh += electricalE;
        }
        return false;
    }
    if (candidate.source === "pv_surplus" && !sharedGroup && booked + exports.EPS < e) {
        slot.remainPvKwh += e - booked;
    }
    e = booked;
    if (sharedGroup) {
        const prev = slot.sharedClimateElecKwh[sharedGroup] ?? 0;
        slot.sharedClimateElecKwh[sharedGroup] = Math.max(prev, e);
    }
    if (candidate.kind === "battery_charge") {
        const stored = e * state.chargeEff;
        const socBefore = projectedSocAt(state, candidate.slotIdx);
        const room = Math.max(0, state.capacityKwh - socBefore);
        const storedClamped = Math.min(stored, room);
        state.socDeltaBySlot[candidate.slotIdx] =
            (state.socDeltaBySlot[candidate.slotIdx] ?? 0) + storedClamped;
        syncFinalSoc(state);
    }
    if (candidate.kind === "wallbox" && candidate.source === "grid") {
        slot.evGridReserved = true;
    }
    consumer.remainingKwh = Math.max(0, consumer.remainingKwh - e);
    dropSubMinRemainder([consumer]);
    return true;
}
function buildGoals(input, state, reasonCodes) {
    const goals = [];
    const wb = input.wallbox;
    if (wb) {
        const mode = (0, ev_energy_1.evManagementFromWallbox)(wb);
        const need = resolveVehicleNeedKwh(input);
        const remaining = state.consumers
            .filter((c) => c.kind === "wallbox")
            .reduce((a, c) => a + c.remainingKwh, 0);
        if (mode === "externally_managed") {
            goals.push({
                consumerId: "wallbox",
                goalId: "energy",
                met: true,
                detailDe: "Fahrzeug extern verwaltet — kein konkurrierender EMS-Ladeplan.",
            });
        }
        else if (mode === "unavailable" || need === null || need <= exports.EPS) {
            goals.push({
                consumerId: "wallbox",
                goalId: "energy",
                met: true,
                detailDe: mode === "unavailable"
                    ? "Fahrzeug nicht verfügbar — keine EV-Planung."
                    : "Kein Fahrzeug-Energiebedarf.",
            });
        }
        else {
            const feasibility = (0, vehicle_availability_1.evaluateVehicleGoalFeasibility)(input);
            for (const c of feasibility.reasonCodes)
                reasonCodes.push(c);
            const classes = (0, ev_energy_1.resolveEvEnergyClasses)(wb);
            const met = feasibility.status === "unreachable"
                ? false
                : feasibility.status === "at_risk" || feasibility.status === "at_risk_unknown"
                    ? null
                    : remaining <= 0.05;
            const prefix = mode === "takeover_candidate" ? "Takeover-Kandidat: " : "";
            goals.push({
                consumerId: "wallbox",
                goalId: classes.energyGoalHard ? "energy_deadline" : "energy",
                met,
                detailDe: feasibility.status === "unreachable"
                    ? `${prefix}Fahrzeugziel physisch unerreichbar (max ~${feasibility.maxFeasibleEnergyKwh.toFixed(2)} kWh).`
                    : feasibility.status === "at_risk_unknown"
                        ? `${prefix}Fahrzeugziel unsicher wegen unknown Presence.`
                        : feasibility.status === "at_risk"
                            ? `${prefix}Fahrzeugziel abhängig von predicted Presence.`
                            : remaining <= 0.05
                                ? `${prefix}Fahrzeugziel im Plan gedeckt.`
                                : `${prefix}Fahrzeugziel unvollständig, Rest ~${remaining.toFixed(2)} kWh.`,
            });
        }
    }
    const th = input.thermal;
    if (th) {
        const hardC = state.consumers.find((c) => c.consumerId === exports.IMMERSION_HARD_CONSUMER_ID);
        const softC = state.consumers.find((c) => c.consumerId === exports.IMMERSION_SOFT_CONSUMER_ID);
        const legacyC = state.consumers.find((c) => c.consumerId === "immersion_heater");
        const remaining = (hardC?.remainingKwh ?? 0) + (softC?.remainingKwh ?? 0) + (legacyC?.remainingKwh ?? 0);
        const headroom = th.headroomEnergyKwh ?? 0;
        if (headroom <= exports.EPS && remaining <= exports.EPS) {
            goals.push({
                consumerId: "immersion_heater",
                goalId: "thermal_day",
                met: true,
                detailDe: "Kein thermischer Headroom.",
            });
        }
        else {
            const bridgeRem = hardC?.remainingKwh ?? 0;
            const softRem = softC?.remainingKwh ?? legacyC?.remainingKwh ?? 0;
            const baseT = th.forecastTargetTempC ?? th.minTempC;
            const effT = th.dayTargetTempC;
            const prechargeNote = th.pvPrechargeActive === true && effT != null && baseT != null && effT > baseT + 0.15
                ? ` Basisziel ${baseT} °C, optionales Precharge-Ziel ${effT} °C.`
                : "";
            const parts = [];
            if (hardC) {
                parts.push(bridgeRem <= exports.EPS
                    ? "Hard-Bridge aus PV geplant"
                    : `Hard-Bridge Rest ~${bridgeRem.toFixed(2)} kWh`);
            }
            if (softC || (legacyC && !hardC)) {
                parts.push(softRem <= exports.EPS
                    ? "Soft-Precharge aus PV geplant"
                    : `Soft-Precharge Rest ~${softRem.toFixed(2)} kWh`);
            }
            goals.push({
                consumerId: "immersion_heater",
                goalId: "thermal_day",
                met: remaining <= Math.max(headroom, 0.01) * 0.15,
                detailDe: `${parts.join("; ") || "Thermisch"}.${prechargeNote}`,
            });
        }
    }
    return goals;
}
function rebuildPvActiveIndices(slots) {
    const out = [];
    for (let i = 0; i < slots.length; i++) {
        if (slots[i].remainPvKwh > exports.EPS)
            out.push(i);
    }
    return out;
}
/** Max. PV-Slots pro Consumer/Iteration (Beam) — hält CPU niedrig. */
const PV_BEAM = 20;
/**
 * Slot-Shortlist pro Consumer — kein voller Horizon-Scan jede Iteration.
 * PV: Top-Beam. Grid: ein bester Slot (Preis bzw. Frühe).
 */
function slotIndicesForConsumer(consumer, state, pvActive, allocations) {
    const slots = state.slots;
    const out = [];
    const seen = new Set();
    const push = (si) => {
        if (seen.has(si))
            return;
        seen.add(si);
        out.push(si);
    };
    const pvRanked = [];
    for (const si of pvActive) {
        const slot = slots[si];
        if (slot.startMs >= consumer.deadlineMs)
            continue;
        if (consumer.slotAllowed && !consumer.slotAllowed(slot.startIso))
            continue;
        let h = slot.remainPvKwh;
        if (consumer.kind === "climate" && consumer.mandatory) {
            h += Math.max(0, 2 - (slot.startMs - state.nowMs) / 3600_000);
        }
        else if (consumer.thermalBeforeDeadline && slot.startMs < consumer.deadlineMs) {
            h *= 1.25;
        }
        pvRanked.push({ si, h });
    }
    pvRanked.sort((a, b) => b.h - a.h || a.si - b.si);
    for (let i = 0; i < Math.min(PV_BEAM, pvRanked.length); i++) {
        push(pvRanked[i].si);
    }
    if (consumer.kind === "immersion_heater") {
        /*
         * Alle PV-Slots vor Deadline in die Shortlist (Peak-Beam allein reicht nicht).
         * Auswahl bleibt kontinuierlich über Score/Pressure — keine pressure≥X-Schwelle.
         */
        for (let si = 0; si < slots.length; si++) {
            const slot = slots[si];
            if (slot.startMs < state.nowMs - 60_000)
                continue;
            if (slot.startMs >= consumer.deadlineMs)
                break;
            if (slot.remainPvKwh > exports.EPS)
                push(si);
        }
        // Zusätzlich Batterie-Slots ohne PV, wenn Reserve-Floor Freiraum lässt.
        if (consumer.batteryEligible && projectedSocAt(state, 0) > floorKwhAt(state, 0) + exports.EPS) {
            let added = 0;
            for (let si = 0; si < slots.length && added < 10; si++) {
                const slot = slots[si];
                if (slot.startMs >= consumer.deadlineMs)
                    continue;
                if (slot.startMs < state.nowMs - 60_000)
                    continue;
                if (slot.remainPvKwh > exports.EPS)
                    continue; // PV-Slots bereits via Beam
                push(si);
                added++;
            }
        }
        return out;
    }
    if (consumer.gridEligible) {
        let bestSi = null;
        let bestKey = Number.POSITIVE_INFINITY;
        /*
         * Batterie-Netzladung nur im Ladefenster der Preisrechnung suchen. Sonst wählte die Liste bei
         * gleich teuren Viertelstunden die früheste außerhalb des Fensters, die Bewertung lehnte sie ab —
         * und es wurde gar nicht geladen.
         */
        const bridge = consumer.kind === "battery_charge" && state.priceBridge?.usable ? state.priceBridge : null;
        const winStart = bridge?.chargeStartIso ? Date.parse(bridge.chargeStartIso) : Number.NEGATIVE_INFINITY;
        const winEnd = bridge?.chargeEndIso ? Date.parse(bridge.chargeEndIso) : Number.POSITIVE_INFINITY;
        for (let si = 0; si < slots.length; si++) {
            const slot = slots[si];
            if (slot.startMs >= consumer.deadlineMs)
                continue;
            if (!slot.gridAllowed || slot.importCt === null)
                continue;
            if (bridge && (slot.startMs < winStart || Date.parse(slot.endIso) > winEnd))
                continue;
            if (bridge) {
                const planned = bridgeSlotGridKwh(bridge, slot.startIso);
                if (planned !== null && allocatedInSlotKwh(allocations, consumer.consumerId, slot.startIso) + 0.005 >= planned)
                    continue;
            }
            if (consumer.slotAllowed && !consumer.slotAllowed(slot.startIso))
                continue;
            if (consumer.maxPowerW !== null && consumer.maxPowerW > 0) {
                const already = allocatedInSlotKwh(allocations, consumer.consumerId, slot.startIso);
                if (already + exports.EPS >= energyFromPowerW(consumer.maxPowerW))
                    continue;
            }
            const key = consumer.kind === "climate" && consumer.mandatory
                ? si
                : slot.importCt * 1000 + si * 0.001;
            if (key < bestKey) {
                bestKey = key;
                bestSi = si;
            }
        }
        if (bestSi !== null)
            push(bestSi);
    }
    if (consumer.batteryEligible && projectedSocAt(state, 0) > floorKwhAt(state, 0) + exports.EPS) {
        let added = 0;
        for (let si = 0; si < slots.length && added < 8; si++) {
            const slot = slots[si];
            if (slot.startMs >= consumer.deadlineMs)
                continue;
            if (slot.startMs < state.nowMs - 60_000)
                continue;
            const socAt = projectedSocAt(state, si);
            if ((0, battery_reserve_floor_1.usableBatteryEnergyKwh)(socAt, floorKwhAt(state, si), state.dischargeEff) <= exports.EPS) {
                continue;
            }
            push(si);
            added++;
        }
    }
    return out;
}
function pickBestCandidate(input, state, weights, pvActive, allocations, wbPresenceCodes, blocked, onlyConsumerId) {
    let best = null;
    let bestScore = weights.minScoreThreshold;
    for (const consumer of state.consumers) {
        if (onlyConsumerId && consumer.consumerId !== onlyConsumerId)
            continue;
        if (consumer.remainingKwh <= exports.EPS)
            continue;
        const slotIndices = slotIndicesForConsumer(consumer, state, pvActive, allocations);
        for (const si of slotIndices) {
            const candidates = generateCandidatesForConsumer(input, state, consumer, si, wbPresenceCodes, allocations, weights);
            for (const cand of candidates) {
                const key = `${cand.consumerId}|${cand.slotIdx}|${cand.source}`;
                if (blocked.has(key))
                    continue;
                const sc = scoreCandidate(input, state, cand, weights);
                if (sc > bestScore + exports.EPS) {
                    bestScore = sc;
                    best = cand;
                }
                else if (Math.abs(sc - bestScore) <= exports.EPS && best) {
                    const tie = cand.slotIdx - best.slotIdx ||
                        cand.consumerId.localeCompare(best.consumerId) ||
                        cand.source.localeCompare(best.source);
                    if (tie < 0) {
                        best = cand;
                        bestScore = sc;
                    }
                }
            }
        }
    }
    return best ? { candidate: best, score: bestScore } : null;
}
/**
 * Netzladung, die die Preisrechnung für diese Viertelstunde vorsieht (kWh). 0 = dort keine Netzladung,
 * null = keine Angabe je Viertelstunde (älterer Plan) — dann gilt nur das Ladefenster.
 */
function bridgeSlotGridKwh(bridge, startIso) {
    const acts = bridge.slotActions;
    if (!acts || acts.length === 0 || !acts.some(a => a.gridKwh !== undefined))
        return null;
    const a = acts.find(x => x.startIso === startIso);
    if (!a)
        return null;
    return a.gridKwh ?? 0;
}
function runScoreBasedAllocation(input, slots, opts) {
    const weights = (0, optimize_weights_1.optimizeWeightsFromInput)(input);
    const allocations = [];
    const reasonCodes = opts?.reasonCodes ? [...opts.reasonCodes] : [];
    let bat = input.battery;
    const capacity = bat.usableCapacityKwh ?? 0;
    const socPct = bat.socPct;
    const batteryKnown = capacity > 0 && socPct !== null;
    const policy = (0, mode_policy_1.plannerModePolicyFromGlobalMode)(input.globalMode);
    const endSocPct = bat.endSocTargetPct != null && Number.isFinite(bat.endSocTargetPct)
        ? bat.endSocTargetPct
        : policy.chargeTargetSocPct;
    let targetKwh = batteryKnown ? capacity * (endSocPct / 100) : 0;
    const chargeEff = bat.chargeEfficiency ?? 1;
    const dischargeEff = bat.dischargeEfficiency ?? 1;
    const wb = input.wallbox;
    const wbPresenceCodes = wb ? (0, vehicle_availability_1.collectPresenceReasonCodes)(wb.presenceWindows) : [];
    if (wb) {
        for (const c of wbPresenceCodes)
            reasonCodes.push(c);
        const mode = (0, ev_energy_1.evManagementFromWallbox)(wb);
        if (mode === "externally_managed")
            reasonCodes.push(reason_codes_1.REASON.VEHICLE_EXTERNALLY_MANAGED);
        if (mode === "takeover_candidate")
            reasonCodes.push(reason_codes_1.REASON.VEHICLE_TAKEOVER_CANDIDATE);
        if (mode === "ems_candidate" && !(0, ev_energy_1.resolveEvEnergyClasses)(wb).energyGoalHard) {
            reasonCodes.push(reason_codes_1.REASON.VEHICLE_TARGET_SOFT);
        }
    }
    applyExternalEvReservations(input, slots, reasonCodes);
    const hardBound = hardPvBoundForPlanning(input, slots);
    // Prognosepreise (Energyforecast) für noch nicht veröffentlichte Viertelstunden: nur zur Bewertung der Entladung.
    const forecastPriceByStart = new Map();
    for (const f of (0, run_1.getEnergyforecastPrice15MinSlots)(Date.parse(input.time.nowIso))) {
        if (f.origin === "forecast")
            forecastPriceByStart.set(f.slotStartMs, f.priceCtPerKwh);
    }
    // Fahrzeug-Hold (Grid Rewards, Wallbox) sperrt nur das Entladen — die Preisbrücke plant Netzladung trotzdem.
    const bridge = bat.gridChargeAllowed && bat.allowedModes.includes("charge") &&
        bat.uncertainty.status === "valid" && input.pv.uncertainty.status === "valid" &&
        input.houseLoad.uncertainty.status === "valid"
        ? (0, battery_price_bridge_1.planBatteryPriceBridge)({
            slots: slots.map((s, i) => {
                const fc = s.importCt == null ? forecastPriceByStart.get(s.startMs) : undefined;
                return { startIso: s.startIso, endIso: s.endIso,
                    pvKwh: s.pvKwh, houseKwh: s.houseKwh, committedKwh: hardBound[i] ?? 0,
                    importCt: s.importCt ?? fc ?? null, forecast: fc !== undefined,
                    gridAllowed: s.gridAllowed && (!s.evGridReserved || input.prices.gridImportLimitW != null) };
            }),
            nowMs: Date.parse(input.time.nowIso), socPct: bat.socPct,
            capacityKwh: bat.usableCapacityKwh, maxChargePowerW: bat.maxChargePowerW, minSocPct: bat.minSocPct,
            maxSocPct: bat.maxSocPct, nightKwh: bat.nightReserveKwh,
            pvConfidencePct: input.pv.uncertainty.confidencePct,
            chargeEfficiency: bat.chargeEfficiency, dischargeEfficiency: bat.dischargeEfficiency,
            wearCtPerKwh: bat.wearCtPerKwh ?? null, priceSource: input.prices.source ?? null,
            mode: input.globalMode,
            gentleCharge: bat.gentleGridCharge === true,
            cheapTopOff: bat.cheapTopOff ?? null,
        }) : null;
    if (bridge?.usable && bridge.gridEnergyKwh > exports.EPS && bridge.targetSocPct != null && bridge.chargeEndIso &&
        bat.socPct != null && bat.usableCapacityKwh != null) {
        // Frist = Ende des Ladefensters (nicht Beginn der Entladung): sonst erfüllt späterer PV-Überschuss
        // das Ziel rechnerisch und die geplante Netzladung in der günstigen Phase entfällt.
        bat = { ...bat, endSocTargetPct: bridge.targetSocPct,
            requiredChargeEnergyKwh: bridge.gridEnergyKwh * Math.max(bat.chargeEfficiency ?? 1, 0.1),
            chargeDeadlineIso: bridge.chargeEndIso };
        input = { ...input, battery: bat };
        targetKwh = capacity * bridge.targetSocPct / 100;
        reasonCodes.push("battery_price_bridge");
    }
    const th = input.thermal;
    if (th?.emptyAtSource === "estimated")
        reasonCodes.push(reason_codes_1.REASON.THERMAL_EMPTY_AT_ESTIMATED);
    /** Reserve: freier Surplus nach Pflichtbindung. next-PV: Fenster roh, Check gebunden. */
    const reserveFloor = (0, battery_reserve_floor_1.buildBatteryReserveFloor)(input, (0, next_reliable_pv_1.applyHardPvBoundsToSlots)(slots, hardBound));
    const nowMsPlan = Date.parse(input.time.nowIso);
    const fromIdxPlan = Math.max(0, slots.findIndex((s) => s.startMs + 15 * 60_000 > nowMsPlan));
    const nextPvPlan = (0, next_reliable_pv_1.findNextReliablePvAfterCurrentWindow)(slots, fromIdxPlan, pvConfidenceFactor(input), nowMsPlan, hardBound);
    const modeDischargeMinKwh = weights.batteryMinSocForDeficitPct < 99 && capacity > 0
        ? capacity * (weights.batteryMinSocForDeficitPct / 100)
        : 0;
    const initialSocKwh = opts?.initialSocKwh ?? (batteryKnown ? (socPct / 100) * capacity : 0);
    const consumers = buildConsumerStates(input, slots);
    if (consumers.some((c) => c.kind === "immersion_heater" && c.thermalBeforeDeadline)) {
        reasonCodes.push(reason_codes_1.REASON.THERMAL_DEADLINE_PV_WINDOW);
    }
    const state = {
        slots,
        socKwh: initialSocKwh,
        initialSocKwh,
        socDeltaBySlot: slots.map(() => 0),
        capacityKwh: capacity,
        reserveKwh: opts?.reserveKwh ?? 0,
        reserveFloor,
        batteryTargetKwh: targetKwh,
        chargeEff,
        dischargeEff,
        consumers,
        nowMs: nowMsPlan,
        batteryHold: wb ? wallboxImmediate(wb) : false,
        gridLimitW: input.prices.gridImportLimitW != null && input.prices.gridImportLimitW > 0 ? input.prices.gridImportLimitW : null,
        priceBridge: bridge,
        dischargeLiveSupported: bat.dischargeLiveSupported,
        passiveBatteryEnergyAvailable: bat.passiveBatteryEnergyAvailable === true,
        pvConfidence: pvConfidenceFactor(input),
        modePolicy: policy,
        modeDischargeMinKwh,
        nextReliablePvMs: nextPvPlan.startMs,
    };
    if (!weights.allowOptimization) {
        return {
            allocations,
            goals: buildGoals(input, state, reasonCodes),
            reasonCodes,
            finalSocKwh: state.socKwh,
            batteryPriceBridge: bridge,
        };
    }
    dropSubMinRemainder(state.consumers);
    const totalNeedAc = state.consumers.reduce((a, c) => a + c.remainingKwh, 0);
    const minChunk = 0.05;
    const maxIter = Math.min(2500, Math.ceil(totalNeedAc / minChunk) + slots.length * 4);
    const blocked = new Set();
    let stagnant = 0;
    /** Nur Slots mit Rest-PV — vermeidet O(Horizon) Vollscans (CPU). */
    let pvActive = rebuildPvActiveIndices(slots);
    const touchPv = (si, before) => {
        const after = state.slots[si]?.remainPvKwh ?? 0;
        if (before > exports.EPS && after <= exports.EPS) {
            pvActive = pvActive.filter((i) => i !== si);
        }
    };
    for (let iter = 0; iter < maxIter;) {
        const pick = pickBestCandidate(input, state, weights, pvActive, allocations, wbPresenceCodes, blocked, null);
        if (!pick)
            break;
        const appliedSi = pick.candidate.slotIdx;
        const pvBefore = state.slots[appliedSi]?.remainPvKwh ?? 0;
        const applied = applyCandidate(state, pick.candidate, allocations);
        iter++;
        if (!applied) {
            blocked.add(`${pick.candidate.consumerId}|${pick.candidate.slotIdx}|${pick.candidate.source}`);
            stagnant++;
            if (stagnant >= 64)
                break;
            continue;
        }
        stagnant = 0;
        touchPv(appliedSi, pvBefore);
        /**
         * Local-Fill: denselben Consumer weiter bedienen ohne globalen Rescan.
         * Deutlich weniger CPU bei großen Fahrzeug-/Thermal-Bedarfen.
         */
        const focusId = pick.candidate.consumerId;
        for (let burst = 0; burst < 12 && iter < maxIter; burst++) {
            const local = pickBestCandidate(input, state, weights, pvActive, allocations, wbPresenceCodes, blocked, focusId);
            if (!local || local.score < weights.minScoreThreshold)
                break;
            const si = local.candidate.slotIdx;
            const before = state.slots[si]?.remainPvKwh ?? 0;
            const ok = applyCandidate(state, local.candidate, allocations);
            iter++;
            if (!ok) {
                blocked.add(`${local.candidate.consumerId}|${local.candidate.slotIdx}|${local.candidate.source}`);
                break;
            }
            touchPv(si, before);
        }
    }
    if (batteryKnown && state.socKwh + exports.EPS >= state.reserveKwh && (opts?.reserveKwh ?? 0) > exports.EPS) {
        reasonCodes.push(reason_codes_1.REASON.BATTERY_RESERVE_PROTECTED);
    }
    const nowFloor = floorKwhAt(state, 0);
    if (batteryKnown && (0, battery_reserve_floor_1.usableBatteryEnergyKwh)(state.socKwh, nowFloor, state.dischargeEff) > 0.25) {
        reasonCodes.push(reason_codes_1.REASON.BATTERY_FLEX_USABLE);
    }
    if (allocations.some((a) => a.energySource === "battery" ||
        (a.energySource === "mixed" && a.kind !== "battery_charge"))) {
        reasonCodes.push(reason_codes_1.REASON.BATTERY_FROM_RESERVE_FLEX);
    }
    if (state.consumers.some((c) => c.kind === "battery_charge") &&
        slots.some((s) => s.evGridReserved)) {
        reasonCodes.push(reason_codes_1.REASON.VEHICLE_GRID_MUTEX_BATTERY);
    }
    if (state.thermalOpportunityDeferSeen) {
        reasonCodes.push(reason_codes_1.REASON.THERMAL_OPPORTUNITY_DEFERRED);
    }
    if (state.thermalOpportunityChangedByLearning) {
        reasonCodes.push(reason_codes_1.REASON.THERMAL_OPPORTUNITY_LEARNING_APPLIED);
    }
    const goals = buildGoals(input, state, reasonCodes);
    return {
        allocations,
        goals,
        reasonCodes,
        finalSocKwh: state.socKwh,
        batteryPriceBridge: bridge,
        thermalLearningExplanation: (0, thermal_opportunity_gate_1.toThermalLearningExplanation)(state.thermalOpportunityLastExplanation),
    };
}
