"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.directLastMode = directLastMode;
exports.directOutputBusy = directOutputBusy;
exports.__resetDirectRunForTest = __resetDirectRunForTest;
exports.directIdsFromConfig = directIdsFromConfig;
exports.runDirectOutput = runDirectOutput;
exports.isDirectLiveOwned = isDirectLiveOwned;
exports.releaseDirectIfOwned = releaseDirectIfOwned;
/**
 * Laufzeit des Schreibwegs „Sonnen direkt“: liest die Sonnen-Datenpunkte, ruft die reine
 * Ablaufentscheidung (direct_output.ts) auf und schreibt — nur im Live-Modus — über die zentrale
 * Write-Funktion. Im Trockenlauf wird nur protokolliert, was geschrieben würde.
 */
const device_write_1 = require("../../device_write");
const direct_output_1 = require("./direct_output");
let directState = direct_output_1.DIRECT_OUTPUT_INITIAL;
/** Letzter gewünschter Modus — der Netzausgleich pausiert, solange nicht „normal“. */
let lastDesiredMode = "normal";
function directLastMode() {
    return lastDesiredMode;
}
function directOutputBusy() {
    return lastDesiredMode !== "normal";
}
function __resetDirectRunForTest() {
    directState = direct_output_1.DIRECT_OUTPUT_INITIAL;
    lastDesiredMode = "normal";
}
function directIdsFromConfig(config, table) {
    const modeId = table.set_operating_mode.targetState;
    const prefix = (0, direct_output_1.sonnenPrefixFromStateId)(modeId) || (0, direct_output_1.sonnenPrefixFromStateId)(table.set_charge_power.targetState) || "sonnen.0";
    return {
        mode: modeId,
        charge: table.set_charge_power.targetState,
        buffer: config.backupBufferStateId || `${prefix}.configurations.EM_USOC`,
        lastSync: `${prefix}.info.lastSync`,
        connection: `${prefix}.info.connection`,
        dcShutdown: `${prefix}.latestData.dcShutdownReason`,
        systemStatus: `${prefix}.status.systemStatus`,
    };
}
async function readTs(host, id) {
    if (!id)
        return { val: null, ts: null, lc: null };
    try {
        const st = await host.getForeignStateAsync(id);
        return { val: st?.val ?? null, ts: typeof st?.ts === "number" ? st.ts : null, lc: typeof st?.lc === "number" ? st.lc : null };
    }
    catch {
        return { val: null, ts: null, lc: null };
    }
}
async function readVal(host, id) {
    if (!id)
        return null;
    try {
        return (await host.getForeignStateAsync(id))?.val ?? null;
    }
    catch {
        return null;
    }
}
function toNum(v) {
    if (v === null || v === undefined || v === "")
        return null;
    const n = typeof v === "number" ? v : parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
}
function stateIdFor(ids, kind) {
    return kind === "operating_mode" ? ids.mode : kind === "charge_power" ? ids.charge : ids.buffer;
}
async function runDirectOutput(host, input) {
    const ids = directIdsFromConfig(input.config, input.table);
    const [chargeSt, modeSt, bufferRaw, lastSyncRaw, connRaw, dcRaw, sysRaw] = await Promise.all([
        readTs(host, ids.charge),
        readTs(host, ids.mode),
        readVal(host, ids.buffer),
        readVal(host, ids.lastSync),
        readVal(host, ids.connection),
        readVal(host, ids.dcShutdown),
        readVal(host, ids.systemStatus),
    ]);
    const lastSync = toNum(lastSyncRaw);
    const fresh = lastSync == null || input.nowMs - lastSync <= direct_output_1.DIRECT_SYNC_MAX_AGE_MS;
    const reachable = connRaw !== false && fresh;
    lastDesiredMode = input.desired.mode;
    if (input.restartWindow) {
        return {
            step: { writes: [], next: directState, noteDe: "Erwarteter Neustart der Sonnen — EMS schreibt gerade nichts.", restartEpisode: null },
            written: null,
            simulated: false,
        };
    }
    const step = (0, direct_output_1.planDirectOutputStep)(input.desired, {
        modeValue: input.modeValue,
        chargeSetpointW: toNum(chargeSt.val),
        chargeSetpointAtMs: chargeSt.ts,
        modeChangedMs: modeSt.lc,
        backupBufferPct: toNum(bufferRaw),
        socPct: input.socPct,
        reachable,
        deviceFault: (0, direct_output_1.sonnenDeviceFault)({ dcShutdownReason: dcRaw, systemStatus: sysRaw }),
    }, {
        manualModeValue: input.config.sonnenModeValues.manual,
        selfModeValue: input.config.sonnenModeValues.selfConsumption,
        normalBackupBufferPct: input.config.backupBufferNormalPct,
    }, directState, input.nowMs);
    directState = step.next;
    if (step.restartEpisode) {
        const secs = Math.round((step.restartEpisode.endMs - step.restartEpisode.startMs) / 1000);
        host.log.info(`battery direct: Sonnen wieder erreichbar nach ${secs} s (seit ${new Date(step.restartEpisode.startMs).toISOString()})`);
    }
    const w = step.writes[0] ?? null;
    if (!w) {
        // Normalzustand bestätigt → keine EMS-Vorgabe mehr am Gerät.
        if (input.desired.mode === "normal" && !step.noteDe.startsWith("Warte") && reachable) {
            directState = { ...directState, liveOwned: false };
        }
        return { step, written: null, simulated: false };
    }
    const stateId = stateIdFor(ids, w.kind);
    if (!input.live) {
        host.log.debug(`battery direct dryrun would_write ${stateId}=${w.value} (${step.noteDe})`);
        return { step, written: null, simulated: true };
    }
    const r = await (0, device_write_1.writeForeignIfChanged)(host, {
        stateId,
        value: w.value,
        reason: `battery direct: ${step.noteDe}`,
        force: true,
    });
    if (r.written) {
        host.log.info(`battery direct: ${stateId}=${w.value} — ${step.noteDe}`);
        const nonNormal = (w.kind === "operating_mode" && w.value === input.config.sonnenModeValues.manual) ||
            w.kind === "charge_power" ||
            (w.kind === "backup_buffer" && input.desired.mode === "hold");
        if (nonNormal)
            directState = { ...directState, liveOwned: true };
        return { step, written: w, simulated: false };
    }
    if (r.blocked)
        host.log.debug(`battery direct write blocked ${stateId}: ${r.blockReason ?? "?"}`);
    return { step, written: null, simulated: false };
}
function isDirectLiveOwned() {
    return directState.liveOwned;
}
/**
 * Freigabe (Adapter-Stopp, Live verlassen, Failsafe): Sonnen zurück auf Eigenverbrauch und
 * Backup-Puffer auf den Normalwert. Ladewerte werden nicht angefasst. Nur wenn EMS live etwas
 * gesetzt hat.
 */
async function releaseDirectIfOwned(host, config, table, reason) {
    if (!directState.liveOwned)
        return false;
    const ids = directIdsFromConfig(config, table);
    let wrote = false;
    try {
        const mode = toNum(await readVal(host, ids.mode));
        if (mode !== config.sonnenModeValues.selfConsumption && ids.mode) {
            const r = await (0, device_write_1.writeForeignIfChanged)(host, {
                stateId: ids.mode,
                value: config.sonnenModeValues.selfConsumption,
                reason: `battery direct release: ${reason}`,
                force: true,
            });
            wrote = wrote || r.written;
        }
        const buf = toNum(await readVal(host, ids.buffer));
        if (buf == null || Math.round(buf) !== config.backupBufferNormalPct) {
            const r = await (0, device_write_1.writeForeignIfChanged)(host, {
                stateId: ids.buffer,
                value: config.backupBufferNormalPct,
                reason: `battery direct release: ${reason}`,
                force: true,
            });
            wrote = wrote || r.written;
        }
    }
    catch (e) {
        host.log.warn(`battery direct release failed (${reason}): ${String(e)}`);
    }
    directState = { ...direct_output_1.DIRECT_OUTPUT_INITIAL };
    lastDesiredMode = "normal";
    if (wrote)
        host.log.info(`battery direct: Sonnen freigegeben (${reason}) — Eigenverbrauch, Puffer ${config.backupBufferNormalPct} %`);
    return wrote;
}
