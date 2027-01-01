"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FORECAST_DISCOUNT_CT = exports.MARGIN_MIN_CT = exports.PRICE_HOLD_LOOKAHEAD_MS = exports.CHEAP_TOPOFF_FINISH_SOC_PCT = exports.CHEAP_TOPOFF_BALANCE_SLOTS = exports.CHEAP_TOPOFF_WINDOW_CT = exports.START_NOW_SKIP_MS = exports.GRID_SLOT_MIN_KWH = exports.MIN_SEPARATE_CHARGE_KWH = exports.MIN_BENEFIT_CT_PER_GRID_KWH = void 0;
exports.planBatteryPriceBridge = planBatteryPriceBridge;
exports.cheapTopOffCheck = cheapTopOffCheck;
exports.priceTopOffUntilIso = priceTopOffUntilIso;
exports.priceChargeStopSocPct = priceChargeStopSocPct;
exports.priceHoldUntilIso = priceHoldUntilIso;
/** Preisbrücke aus bekannten Viertelstunden. Keine Gerätebefehle. */
const direct_output_1 = require("../../../addons/battery/direct_output");
function plan0Published(slots, end) {
    let n = 0;
    for (let i = 0; i < end; i++)
        if (!slots[i].forecast)
            n++;
    return n;
}
function unavailable(reasonDe) {
    return { usable: false, slotActions: [], targetSocPct: null, gridEnergyKwh: 0, chargeStartIso: null,
        chargeEndIso: null, peakStartIso: null, holdStartIso: null, holdEndIso: null, reasonDe };
}
/** Mindestvorteil in ct über das ganze Planungsfenster, damit sich Netzladung oder Halten lohnt. */
const MIN_BENEFIT_CT = 3;
/**
 * Netzladung braucht zusätzlich einen Vorteil je geladener Netz-kWh. Ohne diese Schwelle kippte der Plan
 * bei kleinen Änderungen (Wirkungsgrad, Verschleiß) zwischen „fast nichts“ und „Batterie voll“.
 */
exports.MIN_BENEFIT_CT_PER_GRID_KWH = 2;
/** Weniger Netzladung lohnt keine Ladesequenz. */
const MIN_GRID_CHARGE_KWH = 0.2;
/**
 * Ein eigener Ladeblock unter 0,5 kWh (≈5 % bei 10 kWh) lohnt das Ein-/Ausschalten nicht — außer er lädt
 * die Batterie fast voll (oben drosselt die Ladekurve, der Rest ist naturgemäß klein).
 * Fall 1.1.2027: nach dem Ladeblock 04:00–04:50 (bis 40 %) plante eine Neuplanung 0,39 kWh als zweiten
 * Mini-Block um 05:45 (40 → 43 %) für ein paar Zehntel-Cent Vorteil.
 */
exports.MIN_SEPARATE_CHARGE_KWH = 0.5;
const SMALL_BLOCK_OK_FROM_SOC_PCT = 95;
const DEFAULT_EXPORT_CT = 8;
/**
 * Netzanteil je Viertelstunde, ab dem es eine echte Netzladung ist. Darunter sind es Rundungsreste
 * des Rasters bei PV-Überschuss (Fall 17.12.: 0,01 kWh „Netz“ mittags verschob das Haltefenster).
 */
exports.GRID_SLOT_MIN_KWH = 0.05;
/**
 * Preisbrücke: Optimierung über alle bekannten Viertelstunden. Lohnt sich die Netzladung nicht,
 * wird ohne Netzladung neu gerechnet — das Halten allein kann sich trotzdem lohnen.
 */
function planBatteryPriceBridge(input) {
    const topOff = cheapTopOffCheck(input);
    if (topOff) {
        const full = planBridgeCore(input, true, topOff);
        if (full.decision.usable)
            return full.decision;
    }
    const withGrid = planBridgeCore(input, true);
    if (withGrid.decision.usable || !withGrid.retryWithoutGrid)
        return withGrid.decision;
    const holdOnly = planBridgeCore(input, false);
    return holdOnly.decision.usable ? holdOnly.decision : withGrid.decision;
}
/** Endet die laufende Viertelstunde in weniger als dieser Zeit, gilt die nächste als „jetzt“. */
exports.START_NOW_SKIP_MS = 180_000;
/** Bis zu so vielen Viertelstunden voraus darf die Ladung auf „jetzt“ vorgezogen werden (6 h). */
const START_NOW_MAX_SLOTS = 24;
/** … wenn „jetzt“ höchstens so viel teurer ist als die gewählte Viertelstunde. */
const START_NOW_FLAT_CT = 0.3;
/** Toleranz: so viel teurer als der Tiefstpreis darf eine Viertelstunde im günstigen Ladefenster sein. */
exports.CHEAP_TOPOFF_WINDOW_CT = 1.5;
/** Zeit (Viertelstunden) für den Zellausgleich des BMS bei 99 %, bevor es 100 % meldet. */
exports.CHEAP_TOPOFF_BALANCE_SLOTS = 4;
/** Ladefenster für die vorgezogene Volladung muss innerhalb dieser Zeit beginnen. */
const CHEAP_TOPOFF_START_WITHIN_MS = 24 * 3_600_000;
/** Ab diesem Ladestand gilt eine laufende Volladung als „Rest bis 100 %“ (BMS-Ausgleich). */
exports.CHEAP_TOPOFF_FINISH_SOC_PCT = 98;
/** Rest bis 100 %: höchstens so viele Viertelstunden je Planung im Voraus, Preis höchstens so viel über dem jetzigen. */
const CHEAP_TOPOFF_FINISH_MAX_SLOTS = 8;
function median(v) {
    const a = [...v].sort((x, y) => x - y);
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
/**
 * Pflege-Volladung vorziehen? Das EMS rechnet selbst:
 * – Volladung ist in der zweiten Hälfte des Top-Off-Intervalls,
 * – das günstige Ladefenster beginnt innerhalb von 24 h und ist der günstigste bis zur Fälligkeit
 *   bekannte Preis (veröffentlicht und Prognose),
 * – der Strom ist nach Verlusten und Verschleiß günstiger als der mittlere Preis der Stunden danach.
 * Rückgabe: Index (im veröffentlichten Planfenster) nach dem die Batterie voll sein soll.
 */
function cheapTopOffCheck(input) {
    const regular = cheapTopOffRegular(input);
    if (regular)
        return regular;
    return cheapTopOffFinishing(input);
}
/** Gemeinsame Vorbedingungen und das veröffentlichte Planfenster. */
function topOffBase(input) {
    const t = input.cheapTopOff;
    if (!t || t.daysRemaining == null || t.intervalDays == null || !(t.intervalDays > 0))
        return null;
    if (t.daysRemaining > t.intervalDays / 2)
        return null;
    if (input.socPct == null || input.socPct >= 99.95 || input.maxSocPct == null || input.maxSocPct < 100)
        return null;
    const etaC = input.chargeEfficiency, etaD = input.dischargeEfficiency, wear = input.wearCtPerKwh;
    if (etaC == null || etaD == null || !(etaC > 0) || !(etaD > 0) || wear == null)
        return null;
    const slots = input.slots.filter(s => Date.parse(s.endIso) > input.nowMs);
    const pricedEnd = slots.findIndex(s => s.importCt == null || !Number.isFinite(s.importCt));
    const plan = slots.slice(0, pricedEnd < 0 ? slots.length : pricedEnd);
    if (plan.filter(s => !s.forecast).length < 4)
        return null;
    return { plan, etaC, etaD, wear, daysRemaining: t.daysRemaining };
}
function laterMedianAfter(plan, b) {
    const laterEnd = Date.parse(plan[b].endIso) + 24 * 3_600_000;
    const later = plan.slice(b + 1).filter(s => Date.parse(s.startIso) < laterEnd).map(s => s.importCt);
    return later.length < 8 ? null : median(later);
}
/**
 * Rest bis 100 %: Die Batterie steht schon bei 98–99 % (BMS gleicht die Zellen aus). Weiterladen,
 * solange der Strom jetzt noch günstig ist — egal ob später irgendwann noch günstiger.
 */
function cheapTopOffFinishing(input) {
    if (input.socPct == null || input.socPct < exports.CHEAP_TOPOFF_FINISH_SOC_PCT)
        return null;
    const base = topOffBase(input);
    if (!base)
        return null;
    const { plan, etaC, etaD, wear } = base;
    const s0 = plan[0];
    if (!s0 || s0.forecast || !s0.gridAllowed)
        return null;
    const p0 = s0.importCt;
    let b = 0;
    while (b + 1 < plan.length && b + 1 < CHEAP_TOPOFF_FINISH_MAX_SLOTS) {
        const n = plan[b + 1];
        if (n.forecast || !n.gridAllowed || n.importCt > p0 + exports.CHEAP_TOPOFF_WINDOW_CT + 1e-9)
            break;
        b++;
    }
    const avg = plan.slice(0, b + 1).reduce((x, s) => x + s.importCt, 0) / (b + 1);
    const effectiveCt = avg / (etaC * etaD) + wear;
    const laterMedianCt = laterMedianAfter(plan, b);
    if (laterMedianCt == null || effectiveCt > laterMedianCt)
        return null;
    return {
        fullByIndex: b,
        untilIndex: b,
        windowStartIndex: 0,
        finishing: true,
        priceCt: Math.round(avg * 10) / 10,
        effectiveCt: Math.round(effectiveCt * 10) / 10,
        laterMedianCt: Math.round(laterMedianCt * 10) / 10,
    };
}
function cheapTopOffRegular(input) {
    const t = input.cheapTopOff;
    if (!t || t.daysRemaining == null || t.intervalDays == null || !(t.intervalDays > 0))
        return null;
    if (t.daysRemaining > t.intervalDays / 2)
        return null;
    if (input.socPct == null || input.socPct >= 99.95 || input.maxSocPct == null || input.maxSocPct < 100)
        return null;
    const etaC = input.chargeEfficiency, etaD = input.dischargeEfficiency, wear = input.wearCtPerKwh;
    if (etaC == null || etaD == null || !(etaC > 0) || !(etaD > 0) || wear == null)
        return null;
    const slots = input.slots.filter(s => Date.parse(s.endIso) > input.nowMs);
    const pricedEnd = slots.findIndex(s => s.importCt == null || !Number.isFinite(s.importCt));
    const plan = slots.slice(0, pricedEnd < 0 ? slots.length : pricedEnd);
    const published = plan.filter(s => !s.forecast);
    if (published.length < 4)
        return null;
    let minP = Infinity, minI = -1;
    for (let i = 0; i < plan.length; i++) {
        const s = plan[i];
        if (s.forecast || !s.gridAllowed)
            continue;
        if (s.importCt < minP - 1e-9) {
            minP = s.importCt;
            minI = i;
        }
    }
    if (minI < 0)
        return null;
    // Fenster rund um den Tiefstpreis: zusammenhängende veröffentlichte Viertelstunden nahe am Tiefstpreis.
    const near = (i) => {
        const s = plan[i];
        return !!s && !s.forecast && s.gridAllowed && s.importCt <= minP + exports.CHEAP_TOPOFF_WINDOW_CT + 1e-9;
    };
    let a = minI, b = minI;
    while (a > 0 && near(a - 1))
        a--;
    while (b + 1 < plan.length && near(b + 1))
        b++;
    if (Date.parse(plan[a].startIso) - input.nowMs > CHEAP_TOPOFF_START_WITHIN_MS)
        return null;
    // Bis zur Fälligkeit nirgends (bekannt) günstiger.
    const dueMs = input.nowMs + Math.max(1, t.daysRemaining) * 86_400_000;
    for (let i = b + 1; i < plan.length; i++) {
        if (Date.parse(plan[i].startIso) >= dueMs)
            break;
        if (plan[i].importCt < minP - 0.5)
            return null;
    }
    const windowAvg = plan.slice(a, b + 1).reduce((x, s) => x + s.importCt, 0) / (b - a + 1);
    const effectiveCt = windowAvg / (etaC * etaD) + wear;
    const laterMedianCt = laterMedianAfter(plan, b);
    if (laterMedianCt == null || effectiveCt > laterMedianCt)
        return null;
    // Das BMS steht vor 100 % oft eine Weile auf 99 % (Zellausgleich): voll sein soll sie eine Stunde
    // vor Ende des günstigen Fensters, wenn das Fenster lang genug ist.
    const fullByIndex = b - exports.CHEAP_TOPOFF_BALANCE_SLOTS >= a + 3 ? b - exports.CHEAP_TOPOFF_BALANCE_SLOTS : b;
    return {
        fullByIndex,
        untilIndex: b,
        finishing: false,
        windowStartIndex: a,
        priceCt: Math.round(windowAvg * 10) / 10,
        effectiveCt: Math.round(effectiveCt * 10) / 10,
        laterMedianCt: Math.round(laterMedianCt * 10) / 10,
    };
}
function planBridgeCore(input, allowGrid, topOff) {
    const done = (decision, retryWithoutGrid = false) => ({ decision, retryWithoutGrid });
    if (input.mode === "off")
        return done(unavailable("Batterieoptimierung ausgeschaltet."));
    if (input.priceSource !== "dynamic_tariff")
        return done(unavailable("Keine veröffentlichten Tibber-Preise für eine verbindliche Netzladung."));
    const { capacityKwh: cap, chargeEfficiency: etaC, dischargeEfficiency: etaD } = input;
    if (cap == null || cap <= 0 || input.socPct == null || input.minSocPct == null || input.maxSocPct == null ||
        etaC == null || etaC <= 0 || etaC > 1 || etaD == null || etaD <= 0 || etaD > 1 ||
        input.wearCtPerKwh == null || input.wearCtPerKwh < 0 || input.nightKwh == null ||
        input.pvConfidencePct == null) {
        const missing = [];
        if (cap == null || cap <= 0)
            missing.push("Batteriegröße");
        if (input.socPct == null)
            missing.push("Ladestand");
        if (input.minSocPct == null || input.maxSocPct == null)
            missing.push("Ladegrenzen");
        if (etaC == null || etaC <= 0 || etaC > 1 || etaD == null || etaD <= 0 || etaD > 1)
            missing.push("Wirkungsgrad");
        if (input.wearCtPerKwh == null || input.wearCtPerKwh < 0)
            missing.push("Verschleißkosten");
        if (input.nightKwh == null)
            missing.push("gelernter Nachtverbrauch");
        if (input.pvConfidencePct == null)
            missing.push("Sicherheit der PV-Prognose");
        return done(unavailable(`Noch nicht berechenbar, es fehlt: ${missing.join(", ")}.`));
    }
    const slots = input.slots.filter(s => Date.parse(s.endIso) > input.nowMs);
    if (slots.length < 4)
        return done(unavailable("PV- oder Hausprognose im Planungsfenster unvollständig."));
    // Tibber veröffentlicht kürzer als der PV-Ausblick: unbekannte spätere Preise werden nie geschätzt.
    const pricedEnd = slots.findIndex(s => s.importCt == null || !Number.isFinite(s.importCt));
    const publishedEnd = pricedEnd < 0 ? slots.length : pricedEnd;
    const publishedCount = plan0Published(slots, publishedEnd);
    if (publishedCount < 4)
        return done(unavailable("Veröffentlichte Preise reichen nicht für eine Netzladeentscheidung."));
    /**
     * Die laufende Viertelstunde zählt nur mit ihrem Rest: Um 02:13:30 sind in der Viertelstunde 02:00 nur
     * noch 90 s übrig — vorher rechnete die Planung dort eine volle Viertelstunde Netzladung ein, und alle
     * späteren Ziel-Ladestände lagen um bis zu 10 % zu hoch (Tagessimulation Plan ↔ Ausführung).
     */
    const p0 = slots[0];
    const rem0 = Math.max(0, Math.min(1, (Date.parse(p0.endIso) - Math.max(input.nowMs, Date.parse(p0.startIso))) / 900_000));
    const scale0 = (v) => (v == null ? v : v * rem0);
    const plan = [
        { ...p0, pvKwh: scale0(p0.pvKwh), houseKwh: scale0(p0.houseKwh), committedKwh: (scale0(p0.committedKwh) ?? 0) },
        ...slots.slice(1, publishedEnd),
    ].slice(0, Math.max(1, publishedEnd));
    if (plan.some(s => s.pvKwh == null || s.houseKwh == null || !Number.isFinite(s.pvKwh) || !Number.isFinite(s.houseKwh)))
        return done(unavailable("PV- oder Hausprognose im Planungsfenster unvollständig."));
    const confidence = Math.max(0.2, Math.min(1, input.pvConfidencePct / 100));
    const eMin = cap * input.minSocPct / 100;
    const eMax = cap * input.maxSocPct / 100;
    if (!(eMax > eMin))
        return done(unavailable("Ladegrenzen der Batterie ungültig."));
    // Raster ~0,02 kWh, damit auch kleine Viertelstunden-Defizite (um 0,1 kWh) abbildbar sind.
    const levels = Math.max(8, Math.min(900, Math.ceil((eMax - eMin) / 0.02)));
    const step = (eMax - eMin) / levels;
    const stepPct = step / cap * 100;
    const exportCt = input.exportCt ?? DEFAULT_EXPORT_CT;
    const wearCt = input.wearCtPerKwh;
    const cMaxKwh = Math.max(0, input.maxChargePowerW ?? 0) * 0.25 / 1000;
    /** Netzladen je Viertelstunde (kWh Eingang) ab Speicherstufe k — mit Ladekurve kleiner an den Rändern. */
    const gridCapIn = (k) => input.gentleCharge
        ? (0, direct_output_1.directChargePowerW)({
            maxChargeW: Math.max(0, input.maxChargePowerW ?? 0),
            socPct: ((eMin + k * step) / cap) * 100,
            gentle: true,
        }) * 0.25 / 1000
        : cMaxKwh;
    const eps = 1e-9;
    const modeFactor = input.mode === "eco" ? 2 : input.mode === "comfort" ? 0.5 : 1;
    // Sicherheitsabstand je kWh Netzladung (27.12.): früher max(2, 5 % + Verschleiß) — der Verschleiß war
    // damit doppelt gezählt (steht schon in den Kosten je entladener kWh). Jetzt nur noch 5 % vom
    // Ladepreis nach Verlusten, mindestens 2 ct. Unsicherheit der Vorhersage steckt in FORECAST_DISCOUNT_CT.
    const rawMargin = Math.max(exports.MARGIN_MIN_CT, 0.05 * Math.min(...plan.map(s => s.importCt)) / (etaC * etaD));
    const marginCt = rawMargin * modeFactor;
    const minPrice = Math.min(...plan.map(s => s.importCt));
    const terminalCtPerKwhStored = minPrice * etaD;
    const nSlots = plan.length;
    const houseNet = plan.map(s => s.houseKwh - s.pvKwh * confidence);
    const committed = plan.map(s => Math.max(0, s.committedKwh));
    const demand = plan.map((_, i) => houseNet[i] + committed[i]);
    const pvFree = demand.map(d => Math.max(0, -d));
    const outMax = houseNet.map(h => Math.max(0, h));
    /** Kosten einer Viertelstunde bei Speicheränderung dS (kWh gespeichert); null = unzulässig. */
    const slotCost = (i, dS, k = -1) => {
        const s = plan[i];
        let inKwh = 0, out = 0;
        if (dS > eps) {
            inKwh = dS / etaC;
            if (inKwh > cMaxKwh * (i === 0 ? rem0 : 1) + eps)
                return null;
        }
        else if (dS < -eps) {
            out = -dS * etaD;
            if (out > outMax[i] + eps)
                return null;
        }
        const gridPart = Math.max(0, inKwh - pvFree[i]);
        if (gridPart > eps && (!allowGrid || !s.gridAllowed || s.forecast))
            return null;
        // Im Handbetrieb gilt der Ladewert für die ganze Ladung (Netz + PV) — Ladekurve begrenzt.
        // Maßgeblich ist der Ladestand in der Mitte der Viertelstunde (nicht am Anfang): sonst lädt eine
        // Viertelstunde ab 88 % rechnerisch mit voller Leistung bis 98 %, die Sonnen drosselt aber ab 90 %.
        if (gridPart > eps && k >= 0 && inKwh > gridCapIn(k + dS / step / 2) * (i === 0 ? rem0 : 1) + eps)
            return null;
        const net = demand[i] + inKwh - out;
        // Vorhergesagte Preise zählen etwas weniger: Strom für eine vorhergesagte Hochpreisphase vorzuladen
        // muss sich auch lohnen, wenn die Vorhersage ein Stück daneben liegt. Echte Tibber-Preise voll.
        const importCt = s.forecast ? s.importCt - exports.FORECAST_DISCOUNT_CT : s.importCt;
        const cost = (net > 0 ? net * importCt : net * exportCt) + wearCt * out + marginCt * gridPart;
        return { cost, flow: { dS, input: inKwh, out, gridPart } };
    };
    const startE = cap * input.socPct / 100;
    const k0 = Math.max(0, Math.min(levels, Math.round((startE - eMin) / step)));
    const INF = Number.POSITIVE_INFINITY;
    let cur = new Float64Array(levels + 1).fill(INF);
    cur[k0] = 0;
    const parent = new Int16Array(nSlots * (levels + 1)).fill(-1);
    for (let i = 0; i < nSlots; i++) {
        const next = new Float64Array(levels + 1).fill(INF);
        const maxUp = Math.floor(cMaxKwh * etaC / step + eps);
        const maxDown = Math.floor(outMax[i] / etaD / step + eps);
        for (let k = 0; k <= levels; k++) {
            const base = cur[k];
            if (base === INF)
                continue;
            // aufsteigend: Entladen vor Halten vor Laden (bei Gleichstand gewinnt der kleinere Zielstand)
            for (let k2 = Math.max(0, k - maxDown); k2 <= Math.min(levels, k + maxUp); k2++) {
                const sc = slotCost(i, (k2 - k) * step, k);
                if (!sc)
                    continue;
                const total = base + sc.cost;
                if (total < next[k2] - 1e-9) {
                    next[k2] = total;
                    parent[i * (levels + 1) + k2] = k;
                }
            }
        }
        // Vorgezogene Volladung: nach dem günstigen Fenster muss die Batterie voll sein.
        if (topOff && i === topOff.fullByIndex)
            for (let k = 0; k < levels; k++)
                next[k] = INF;
        cur = next;
    }
    let bestK = -1, bestCost = INF;
    for (let k = 0; k <= levels; k++) {
        const total = cur[k] - terminalCtPerKwhStored * k * step;
        if (cur[k] < INF && total < bestCost - 1e-9) {
            bestCost = total;
            bestK = k;
        }
    }
    if (bestK < 0)
        return done(unavailable("Kein zulässiger Batterieplan im bekannten Preisfenster."));
    const path = new Array(nSlots + 1);
    path[nSlots] = bestK;
    for (let i = nSlots - 1; i >= 0; i--)
        path[i] = parent[i * (levels + 1) + path[i + 1]];
    const flows = [];
    for (let i = 0; i < nSlots; i++)
        flows.push(slotCost(i, (path[i + 1] - path[i]) * step, path[i]).flow);
    /*
     * Ladung ohne Unterbrechung: Die Rechnung legt Netzladung in die billigsten Viertelstunden — bei
     * Preisunterschieden von Zehntel-Cent entstehen Lücken (Fall 24.12.: 03:30 ausgelassen). Netzladungen,
     * die höchstens zwei Viertelstunden auseinanderliegen, werden zu einem Block ab der ersten Ladeviertelstunde
     * zusammengeschoben (volle Leistung nach Ladekurve), wenn das kaum etwas kostet.
     */
    {
        const isGrid = (i) => flows[i].gridPart >= exports.GRID_SLOT_MIN_KWH;
        let f = -1;
        for (let i = 0; i < nSlots; i++)
            if (isGrid(i)) {
                f = i;
                break;
            }
        let l = f;
        if (f >= 0)
            for (let i = f + 1; i < nSlots && i - l <= 3; i++)
                if (isGrid(i))
                    l = i;
        /*
         * Beginnt die Ladung erst in ein paar Viertelstunden (billigere um Zehntel-Cent), wird zuerst versucht,
         * gleich jetzt anzufangen — sonst verschiebt jede Neuplanung den Beginn um eine Viertelstunde
         * (laden, halten, laden, halten …).
         */
        // „Jetzt“ ist die nächste Viertelstunde, wenn die laufende gleich endet: Neu geplant wird bis zu
        // 90 s vor Viertelbeginn — eine Ladung in der endenden Viertelstunde würde nie ausgeführt
        // (Fall 27.12.: alle 15 Minuten „Netzladen 07:00–07:15“ geplant, aber nicht geladen).
        const s0 = nSlots > 1 && Date.parse(plan[0].endIso) - input.nowMs <= exports.START_NOW_SKIP_MS ? 1 : 0;
        // Bei fast gleichen Preisen (Zehntel-Cent) springt die billigste Viertelstunde bei jeder Neuplanung
        // woandershin und die Ladung findet nie statt (Fall 27.12.: geplant 06:00, dann 04:15, 03:00, 06:00 …).
        // Ist „jetzt“ höchstens so viel teurer, wird jetzt angefangen.
        const startNowOk = f > s0 &&
            f - s0 <= START_NOW_MAX_SLOTS &&
            plan[s0].importCt <= plan[f].importCt + (f - s0 <= 4 ? 0.5 : START_NOW_FLAT_CT) + 1e-9;
        const starts = startNowOk ? [s0, f] : f >= 0 ? [f] : [];
        for (const f0 of starts) {
            const f = f0;
            if (!plan[f].gridAllowed || plan[f].forecast)
                continue;
            const target = path[l + 1];
            const newPath = path.slice();
            let ok = true, oldCost = 0, newCost = 0;
            for (let i = f; i <= l; i++) {
                const k = newPath[i];
                let chosen = null;
                for (let k2 = Math.min(target, k + Math.floor(cMaxKwh * etaC / step + eps)); k2 >= k; k2--) {
                    const sc = slotCost(i, (k2 - k) * step, k);
                    if (sc) {
                        chosen = { k2, cost: sc.cost };
                        break;
                    }
                }
                if (!chosen) {
                    ok = false;
                    break;
                }
                newPath[i + 1] = chosen.k2;
                newCost += chosen.cost;
                oldCost += slotCost(i, (path[i + 1] - path[i]) * step, path[i]).cost;
            }
            let gridIn = 0;
            for (let i = f; i <= l; i++)
                gridIn += flows[i].gridPart;
            const delta = newCost - oldCost;
            const tolerated = topOff ? Infinity : 1 + 0.3 * gridIn;
            if (ok && newPath[l + 1] === target && delta <= tolerated) {
                for (let i = f; i <= l; i++) {
                    path[i + 1] = newPath[i + 1];
                    flows[i] = slotCost(i, (path[i + 1] - path[i]) * step, path[i]).flow;
                }
                bestCost += delta;
                break;
            }
        }
    }
    // Vergleich: reine Eigenverbrauchsregelung (PV-Überschuss laden, Defizit entladen, nie halten oder Netz laden).
    let kB = k0, baseCost = 0;
    for (let i = 0; i < nSlots; i++) {
        let k2 = kB;
        if (pvFree[i] > eps) {
            const up = Math.floor(Math.min(pvFree[i] * etaC, cMaxKwh * etaC) / step + eps);
            k2 = Math.min(levels, kB + up);
        }
        else if (outMax[i] > eps) {
            const down = Math.floor(outMax[i] / etaD / step + eps);
            k2 = Math.max(0, kB - down);
        }
        baseCost += slotCost(i, (k2 - kB) * step)?.cost ?? 0;
        kB = k2;
    }
    baseCost -= terminalCtPerKwhStored * kB * step;
    const benefitCt = baseCost - bestCost;
    let first = -1, last = -1, gridKwh = 0, gridKwhAll = 0;
    for (let i = 0; i < nSlots; i++)
        if (flows[i].gridPart >= exports.GRID_SLOT_MIN_KWH)
            gridKwhAll += flows[i].gridPart;
    if (topOff) {
        // Volladung: alle Netz-Viertelstunden bis zum Ende des günstigen Fensters gehören zur Ladung
        // (die Ladekurve verteilt sie evtl. mit Lücken).
        for (let i = 0; i <= Math.min(nSlots - 1, topOff.fullByIndex); i++) {
            const g = flows[i].gridPart;
            if (g >= exports.GRID_SLOT_MIN_KWH) {
                if (first < 0)
                    first = i;
                last = i;
                gridKwh += g;
            }
        }
    }
    else {
        // Erster zusammenhängender Ladeblock, der groß genug ist. Ein winziger Block davor (z. B. 0,06 kWh jetzt,
        // die eigentliche Ladung erst mittags) ließ früher die ganze Netzladung verwerfen — Fall 1.1.2027:
        // „Netzladung zu klein für eine Ladesequenz“, dann nur Halten, obwohl mittags 15 ct und abends 30 ct.
        for (let i = 0; i < nSlots; i++) {
            if (flows[i].gridPart < exports.GRID_SLOT_MIN_KWH)
                continue;
            let j = i, sum = 0;
            while (j < nSlots && flows[j].gridPart >= exports.GRID_SLOT_MIN_KWH) {
                sum += flows[j].gridPart;
                j++;
            }
            if (sum >= MIN_GRID_CHARGE_KWH) {
                first = i;
                last = j - 1;
                gridKwh = sum;
                break;
            }
            i = j - 1;
        }
    }
    /** Rechnung entlädt in dieser Viertelstunde (mindestens die Hälfte dessen, was das Haus bräuchte). */
    const dischargeSlot = (i) => houseNet[i] > eps && flows[i].out >= 0.5 * outMax[i] && flows[i].out > eps;
    /**
     * Wird die Batterie ab Viertelstunde i vor der nächsten Entladephase ohnehin voll?
     * Dann lohnt das Nachziehen des Puffers bei PV nicht (Sommer); sonst schon (Winter).
     */
    const fullBeforeNextDischarge = (i) => {
        for (let j = i; j < nSlots; j++) {
            if (path[j + 1] >= levels * 0.98)
                return true;
            if (dischargeSlot(j))
                return false;
        }
        return false;
    };
    /**
     * Viertelstunde halten: Die Rechnung will hier nicht entladen. Das gilt auch in PV-Viertelstunden
     * (Halten sperrt nur das Entladen, PV lädt weiter, der Puffer wird nachgezogen) — außer die Batterie
     * wird vor der nächsten Entladephase ohnehin voll. Sonst kippte es bei PV ≈ Hausverbrauch
     * Viertelstunde für Viertelstunde zwischen halten und normal (Fall 19.12.).
     */
    const holdSlot = (i) => {
        if (flows[i].gridPart >= exports.GRID_SLOT_MIN_KWH || path[i] <= 0)
            return false;
        if (dischargeSlot(i))
            return false;
        if (houseNet[i] <= eps || flows[i].dS > eps)
            return !fullBeforeNextDischarge(i);
        return true;
    };
    const slotActions = plan.map((s, i) => ({
        startIso: s.startIso,
        endIso: s.endIso,
        // Spätere Netzladeblöcke führt erst ein späterer Plan aus; bis dahin dort nicht entladen.
        action: flows[i].gridPart >= exports.GRID_SLOT_MIN_KWH
            ? (first >= 0 && i >= first && i <= last ? "grid_charge" : "hold")
            : holdSlot(i) ? "hold" : "normal",
        ...(flows[i].gridPart >= exports.GRID_SLOT_MIN_KWH ? { gridKwh: Math.round(flows[i].gridPart * 1000) / 1000 } : {}),
        socEndPct: Math.round(((eMin + path[i + 1] * step) / cap) * 1000) / 10,
    }));
    let holdFrom = -1, holdTo = -1;
    for (let i = first >= 0 ? last + 1 : 0; i < nSlots; i++) {
        if (holdSlot(i)) {
            if (holdFrom < 0)
                holdFrom = i;
            holdTo = i;
        }
        else if (holdFrom >= 0)
            break;
    }
    // Volladung: auch der kleine Rest bis 100 % (Ladekurve oben gedrosselt) zählt, sonst bliebe sie bei 98–99 % stehen.
    const blockEndSoc = first >= 0 ? ((eMin + path[last + 1] * step) / cap) * 100 : 0;
    const hasCharge = first >= 0 &&
        gridKwh >= (topOff ? exports.GRID_SLOT_MIN_KWH : MIN_GRID_CHARGE_KWH) &&
        (topOff || gridKwh >= exports.MIN_SEPARATE_CHARGE_KWH || blockEndSoc >= SMALL_BLOCK_OK_FROM_SOC_PCT);
    const hasHold = slotActions.some((a) => a.action === "hold");
    // Die Rechnung hat mit Netzladung geplant, die wir nicht ausführen → ohne Netz neu rechnen.
    const chargeRejected = gridKwhAll > 0 && (!hasCharge || benefitCt < exports.MIN_BENEFIT_CT_PER_GRID_KWH * gridKwh || benefitCt < MIN_BENEFIT_CT);
    // Vorgezogene Volladung: Wirtschaftlichkeit hat cheapTopOffCheck schon geprüft (Pflege, nicht Gewinn).
    if (topOff && !hasCharge)
        return done(unavailable("Volladung: keine Netzladung nötig."));
    if (!topOff && ((!hasCharge && !hasHold) || benefitCt < MIN_BENEFIT_CT))
        return done(unavailable("Preisvorteil nach Verlusten und Verschleiß nicht ausreichend."), chargeRejected);
    if (!topOff && hasCharge && benefitCt < exports.MIN_BENEFIT_CT_PER_GRID_KWH * gridKwh)
        return done(unavailable(`Preisvorteil zu klein: rund ${Math.round(benefitCt)} ct für ${gridKwh.toFixed(1)} kWh Netzladung (mindestens ${exports.MIN_BENEFIT_CT_PER_GRID_KWH} ct je kWh nötig).`), true);
    if (!topOff && !hasCharge && gridKwhAll > 0)
        return done(unavailable("Netzladung zu klein für eine Ladesequenz."), true);
    let useFrom = -1;
    for (let i = (hasCharge ? last + 1 : 0); i < nSlots; i++)
        if (flows[i].out > eps) {
            useFrom = i;
            break;
        }
    const endIndex = hasCharge ? last : holdFrom >= 0 ? holdFrom : 0;
    const targetStored = eMin + path[endIndex + 1] * step;
    return done({
        usable: true,
        benefitCt: Math.round(benefitCt),
        slotActions,
        targetSocPct: hasCharge ? Math.round(targetStored / cap * 1000) / 10 : null,
        gridEnergyKwh: hasCharge ? Math.round(gridKwh * 1000) / 1000 : 0,
        chargeStartIso: hasCharge ? plan[first].startIso : null,
        chargeEndIso: hasCharge ? plan[last].endIso : null,
        peakStartIso: useFrom >= 0 ? plan[useFrom].startIso : (holdTo >= 0 ? plan[holdTo].endIso : plan[nSlots - 1].endIso),
        holdStartIso: holdFrom >= 0 ? plan[holdFrom].startIso : null,
        holdEndIso: holdFrom >= 0 ? plan[holdTo].endIso : null,
        topOffFull: topOff
            ? {
                priceCt: topOff.priceCt,
                effectiveCt: topOff.effectiveCt,
                laterMedianCt: topOff.laterMedianCt,
                untilIso: plan[Math.min(topOff.untilIndex, nSlots - 1)].endIso,
                finishing: topOff.finishing,
            }
            : null,
        reasonDe: `${topOff?.finishing ? `Pflege-Volladung: Rest bis 100 % (BMS gleicht aus), Strom jetzt Ø ${topOff.priceCt.toFixed(1)} ct — weiterladen. ` : topOff ? `Pflege-Volladung vorgezogen: Strom im Ladefenster besonders günstig (Ø ${topOff.priceCt.toFixed(1)} ct, nach Verlusten und Verschleiß ${topOff.effectiveCt.toFixed(1)} ct, mittlerer Preis danach ${topOff.laterMedianCt.toFixed(1)} ct) — Ladung auf 100 %. ` : ""}Optimierung über ${nSlots} bekannte Viertelstunden (Haus ${houseNet.reduce((a, b) => a + Math.max(0, b), 0).toFixed(1)} kWh Netto-Bedarf nach PV, PV ${plan.reduce((a, s) => a + s.pvKwh * confidence, 0).toFixed(1)} kWh gewichtet, Preis ${minPrice.toFixed(0)}–${Math.max(...plan.map(s => s.importCt)).toFixed(0)} ct, Verluste ${Math.round((1 - etaC * etaD) * 100)} %, Verschleiß ${wearCt} ct/kWh, Sicherheitsmarge ${marginCt.toFixed(1)} ct/kWh): ${hasCharge ? `${gridKwh.toFixed(2)} kWh Netzladung bis ${Math.round(targetStored / cap * 100)} % Ziel-SOC` : "keine Netzladung"}${hasHold ? ", Entladung in günstigen Viertelstunden aussetzen" : ""}; Vorteil gegenüber Eigenverbrauch rund ${Math.round(benefitCt)} ct.`,
    });
}
/**
 * Pflege-Volladung: bis wann ab Ladebeginn ohne Unterbrechung durchgeladen wird (ISO), "" = keine.
 * Die Steuerung lädt ab der ersten geplanten Ladeviertelstunde durch, bis das BMS 100 % meldet oder
 * diese Zeit erreicht ist — auch wenn die Rechnung den Rest später einplant (BMS-Ausgleich bei 99 %).
 */
function priceTopOffUntilIso(bridge, nowMs) {
    const t = bridge?.usable ? bridge.topOffFull : null;
    if (!t?.untilIso)
        return "";
    return Date.parse(t.untilIso) > nowMs ? t.untilIso : "";
}
/**
 * Bis wann die Batterie jetzt laut Rechnung halten soll (ISO), "" = nicht halten.
 * Maßgeblich ist die Entscheidung der laufenden Viertelstunde; aufeinanderfolgende
 * Halte-Viertelstunden werden zusammengefasst.
 */
/**
 * So weit vor Viertelbeginn gilt schon die Entscheidung der nächsten Viertelstunde: Der Plan wird bis zu
 * 90 s vorher geschrieben, die Steuerung prüft um Viertelbeginn evtl. bevor der nächste Planungs-Takt das
 * Halten nachführt (Fall 24.12., 05:00:03: noch „nicht halten“ gelesen → 15 Minuten Entladen bei 16 ct).
 */
exports.PRICE_HOLD_LOOKAHEAD_MS = 120_000;
/**
 * Ladestand, bei dem geplantes Netzladen in dieser Viertelstunde aufhört (Endstand der Rechnung),
 * null = keine Netzladung jetzt. Fall 27.12., 07:15: Plan „bis 22 %“, geladen wurde aber weiter.
 * In den letzten 2 Minuten zählt auch die nächste Ladeviertelstunde mit (höherer Wert), damit der
 * Übergang nicht kurz stoppt, bevor der Planungs-Takt nachgeführt hat.
 */
/** Kleinster Sicherheitsabstand je kWh Netzladung (ct). */
exports.MARGIN_MIN_CT = 2;
/** Abschlag auf vorhergesagte Preise (ct/kWh) — später aus dem gemessenen Vorhersagefehler (Stufe 1/2). */
exports.FORECAST_DISCOUNT_CT = 1.5;
function priceChargeStopSocPct(bridge, nowMs) {
    // Ziel des ganzen zusammenhängenden Ladeblocks, nicht der einzelnen Viertelstunde: Die Sonnen lädt oft etwas
    // besser als gerechnet und erreichte das Viertelstunden-Ziel 1–2 Minuten zu früh — dann Stopp, Moduswechsel
    // auf Eigenverbrauch und mit der nächsten Viertelstunde wieder Laden (Nacht 27./28.12., 6 Aussetzer).
    if (!bridge?.usable || !bridge.slotActions?.length)
        return null;
    const acts = bridge.slotActions;
    let idx = acts.findIndex((a) => Date.parse(a.startIso) <= nowMs && nowMs < Date.parse(a.endIso) && a.action === "grid_charge");
    if (idx < 0) {
        idx = acts.findIndex((a) => {
            const st = Date.parse(a.startIso);
            return a.action === "grid_charge" && st > nowMs && st - nowMs <= exports.PRICE_HOLD_LOOKAHEAD_MS;
        });
    }
    if (idx < 0)
        return null;
    let end = idx;
    while (end + 1 < acts.length && acts[end + 1].action === "grid_charge" && acts[end + 1].startIso === acts[end].endIso)
        end++;
    let best = null;
    for (let i = idx; i <= end; i++) {
        const v = acts[i].socEndPct;
        if (typeof v === "number")
            best = best == null ? v : Math.max(best, v);
    }
    return best;
}
function priceHoldUntilIso(bridge, nowMs) {
    if (!bridge?.usable)
        return "";
    const acts = bridge.slotActions;
    if (acts && acts.length > 0) {
        // Netzlade-Viertelstunden zählen mit: Ist das Ziel der Viertelstunde erreicht, wird gehalten, nicht
        // entladen (Tagessimulation: nach Erreichen des Ziels kurz Eigenverbrauch bei billigem Strom).
        const noDischarge = (a) => a.action === "hold" || a.action === "grid_charge";
        let idx = acts.findIndex((a) => Date.parse(a.startIso) <= nowMs && nowMs < Date.parse(a.endIso));
        if ((idx < 0 || !noDischarge(acts[idx]))) {
            const next = acts.findIndex((a) => Date.parse(a.startIso) > nowMs && Date.parse(a.startIso) - nowMs <= exports.PRICE_HOLD_LOOKAHEAD_MS);
            if (next >= 0 && acts[next].action === "hold")
                idx = next;
        }
        if (idx < 0 || !noDischarge(acts[idx]))
            return "";
        let end = idx;
        while (end + 1 < acts.length && noDischarge(acts[end + 1]) && acts[end + 1].startIso === acts[end].endIso)
            end++;
        return acts[end].endIso;
    }
    // Älterer Plan ohne Viertelstunden-Entscheidung: ein Haltefenster.
    if (bridge.holdStartIso && bridge.holdEndIso && nowMs >= Date.parse(bridge.holdStartIso) && nowMs < Date.parse(bridge.holdEndIso))
        return bridge.holdEndIso;
    return "";
}
