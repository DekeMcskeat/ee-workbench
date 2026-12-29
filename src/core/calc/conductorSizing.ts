import { OutOfTableRangeError, requireDefined } from '../domain/errors';
import { CalcResult, CalcWarning, TraceStep, ENGINE_VERSION } from '../domain/trace';
import { hasAmpacity, lookupAmpacity, conductorSizeLabel, SIZE_ORDER, ConductorMaterial, TempRating } from '../tables/table310_16';
import { ambientCorrectionFactor, cccAdjustmentFactor } from '../tables/table310_15';
import { hasTable9Row, type Raceway } from '../tables/chapter9';
import { calcVoltageDrop } from './voltageDrop';
import { egcBaseSize, proportionalEgcUpsize, smallestSizeForCmil, AWG_CMIL } from '../tables/table250_122';
import { selectOcpd, SMALL_CONDUCTOR_OCPD_CAP_CU, SMALL_CONDUCTOR_OCPD_CAP_AL } from '../tables/table240_6';

export interface ConductorSizingInput {
  continuousAmps: number;
  noncontinuousAmps: number;
  material: ConductorMaterial;
  insulationRatedTemp: TempRating; // 90 for THHN/XHHW-2
  terminationTempRating: TempRating; // per 110.14(C)
  ambientTempC: number;
  cccCount: number;
  targetPctVd: number;
  phase: '1ph' | '3ph';
  lengthFt: number;
  conduitMagnetic: Raceway;
  powerFactor: number;
  nominalVoltage: number;
  conductorOperatingTempC: number;
  parallelSets: number;
  startingSize?: string; // defaults to smallest usable size if omitted
}

export interface ConductorSizingResult {
  designCurrent: number;
  chosenSize: string;
  /** Per conductor (per parallel set), after derating and the termination limit. */
  finalAmpacity: number;
  /** At the actual load (100% continuous + 100% noncontinuous), not the 125% design current. */
  pctVdExact: number;
  egcSize: string;
  ocpdSize: number;
  iterations: number;
}

/** Smallest size permitted in parallel, 310.10(G). */
const MIN_PARALLEL_SIZE = '1/0';

export function sizeConductor(input: ConductorSizingInput): CalcResult<ConductorSizingResult> {
  const trace: TraceStep[] = [];
  const warnings: CalcWarning[] = [];
  const assumptions: CalcResult<unknown>['assumptions'] = [];

  const cont = requireDefined(input.continuousAmps, 'continuousAmps');
  const noncont = requireDefined(input.noncontinuousAmps, 'noncontinuousAmps');
  const targetVd = requireDefined(input.targetPctVd, 'targetPctVd');
  const sets = requireDefined(input.parallelSets, 'parallelSets');
  const { material } = input;

  if (!Number.isInteger(sets) || sets < 1) throw new Error('Parallel sets must be a whole number of 1 or more.');
  if (!(cont >= 0) || !(noncont >= 0) || !(cont + noncont > 0)) throw new Error('Enter a load greater than zero (neither load may be negative).');

  // Step 1: design current (ampacity + OCPD) and load current (voltage drop)
  const designCurrent = 1.25 * cont + 1.0 * noncont;
  const loadCurrent = cont + noncont;
  trace.push({
    step: 'Design current (continuous 125% + noncontinuous 100%)',
    formulaLatex: 'I_{design} = 1.25 I_{cont} + 1.00 I_{noncont}',
    substitution: `I_design = 1.25×${cont} + 1.00×${noncont}`,
    resultValue: designCurrent,
    resultUnit: 'A',
    codeRefs: [{ standard: 'NEC', edition: '2026', section: '210.19(A)(1) / 215.4(A)(1) / 230.42(A)' }],
  });

  const ambientFactor = ambientCorrectionFactor(input.ambientTempC, input.insulationRatedTemp);
  const cccFactor = cccAdjustmentFactor(input.cccCount);
  const smallCaps = material === 'Cu' ? SMALL_CONDUCTOR_OCPD_CAP_CU : SMALL_CONDUCTOR_OCPD_CAP_AL;

  const evaluate = (size: string) => {
    const base = lookupAmpacity(size, material, input.insulationRatedTemp);
    const adjusted = base * ambientFactor * cccFactor;
    const termination = lookupAmpacity(size, material, input.terminationTempRating);
    const perSet = Math.min(adjusted, termination);
    const total = perSet * sets;
    const ampacityOk = total >= designCurrent;
    // An OCPD must both carry the design current and protect the conductor
    // (240.4). A size with enough ampacity but no such device — e.g. 14 AWG
    // at 18 A, capped to 15 A by 240.4(D) — is not usable.
    const ocpd = ampacityOk ? selectOcpd(designCurrent, total, smallCaps[size]) : undefined;
    return { base, adjusted, termination, perSet, total, ampacityOk, ocpd };
  };

  const meetsParallelMinimum = (size: string) => sets === 1 || SIZE_ORDER.indexOf(size) >= SIZE_ORDER.indexOf(MIN_PARALLEL_SIZE);
  // Only sizes with BOTH an ampacity (310.16) and R/X data (Ch. 9 Table 9)
  // can be fully checked. Table 9 has no 700/800/900 kcmil or >1000 kcmil
  // rows, so those are stepped over rather than aborting the whole search.
  const candidates = SIZE_ORDER.filter(s => hasAmpacity(s, material) && hasTable9Row(s, material) && meetsParallelMinimum(s));

  const minimumSize = candidates.find(s => evaluate(s).ocpd !== undefined);
  if (minimumSize === undefined) {
    throw new OutOfTableRangeError(
      'NEC Table 310.16 / Chapter 9 Table 9',
      `no ${material} size up to 1000 kcmil carries ${designCurrent.toFixed(1)}A with ${sets} set${sets === 1 ? '' : 's'} under these conditions — add parallel sets`,
    );
  }

  const startIndex = input.startingSize === undefined ? 0 : candidates.indexOf(input.startingSize);
  if (startIndex === -1) {
    throw new OutOfTableRangeError('NEC Table 310.16 / Chapter 9 Table 9', `starting size '${input.startingSize}' is not usable for ${sets} set(s) of ${material}`);
  }

  // Steps 2-6: iterative ampacity + OCPD + VD check
  let iterations = 0;
  let chosenSize = '';
  let finalAmpacity = 0;
  let pctVdExact = 0;
  let ocpd: { size: number; usedNextSizeUp: boolean } | undefined;

  for (let i = startIndex; i < candidates.length; i++) {
    const size = candidates[i];
    const e = evaluate(size);
    iterations++;

    trace.push({
      step: `[Iteration ${iterations}] Ampacity check for ${size} ${material}`,
      formulaLatex: 'I_{final} = \\min(I_{base} \\times CF_{amb} \\times CF_{ccc},\\ I_{termination})',
      substitution: `min(${e.base}×${ambientFactor}×${cccFactor}=${e.adjusted.toFixed(2)}, term=${e.termination}) × ${sets} set(s) = ${e.total.toFixed(1)}A vs ${designCurrent}A design${
        !e.ampacityOk ? ' — too small' : e.ocpd === undefined ? ` — ampacity adequate, but no standard OCPD of at least ${designCurrent}A is permitted on this size (240.4)` : ''}`,
      resultValue: e.perSet,
      resultUnit: 'A',
      codeRefs: [
        { standard: 'NEC', edition: '2026', table: '310.16' },
        { standard: 'NEC', edition: '2026', table: '310.15(B)(1)(1)' },
        { standard: 'NEC', edition: '2026', table: '310.15(C)(1)' },
        { standard: 'NEC', edition: '2026', section: '110.14(C)' },
        { standard: 'NEC', edition: '2026', section: '240.4' },
      ],
    });
    if (e.ocpd === undefined) continue;

    const vdOut = calcVoltageDrop({
      size,
      material,
      ampacityDesignCurrent: loadCurrent,
      lengthFt: input.lengthFt,
      phase: input.phase,
      conduitMagnetic: input.conduitMagnetic,
      powerFactor: input.powerFactor,
      nominalVoltage: input.nominalVoltage,
      conductorOperatingTempC: input.conductorOperatingTempC,
      parallelSets: sets,
      targetPctVd: targetVd,
    });
    trace.push(...vdOut.trace);

    chosenSize = size;
    finalAmpacity = e.perSet;
    pctVdExact = vdOut.result.pctVdExact;
    ocpd = e.ocpd;

    const isLast = i === candidates.length - 1;
    if (pctVdExact > targetVd && !isLast) continue;

    // Only the chosen size's warnings apply — not those of rejected sizes.
    warnings.push(...vdOut.warnings);
    if (pctVdExact > targetVd) {
      warnings.push({ level: 'warning', message: 'Cannot upsize further within tabulated range to meet target %VD — consider parallel sets or a shorter run.' });
    }
    break;
  }

  // Unreachable while minimumSize exists at or after the start, but a caller
  // may pass a startingSize above every workable candidate.
  if (ocpd === undefined) {
    throw new OutOfTableRangeError('NEC Table 310.16 / Chapter 9 Table 9', `no size from '${input.startingSize}' up satisfies the ampacity and OCPD checks`);
  }

  const steppedOver = SIZE_ORDER.slice(0, SIZE_ORDER.indexOf(chosenSize)).filter(s =>
    !hasTable9Row(s, material) && hasAmpacity(s, material) && meetsParallelMinimum(s) && evaluate(s).ocpd !== undefined);
  if (chosenSize === minimumSize && steppedOver.length > 0) {
    warnings.push({
      level: 'info',
      message: `${steppedOver.join(', ')} kcmil would carry this load, but NEC Chapter 9 Table 9 has no R/X data for it, so voltage drop cannot be checked. ${conductorSizeLabel(chosenSize)} was selected instead.`,
    });
  }

  const totalAmpacity = finalAmpacity * sets;
  const ocpdSize = ocpd.size;
  trace.push({
    step: 'OCPD selection (smallest standard size that carries the design current, 240.6(A))',
    formulaLatex: 'I_{design} \\le OCPD \\le \\text{maximum permitted for } I_{final}\\ \\text{(240.4(B), (C), (D))}',
    substitution: `design=${designCurrent}A, conductor ampacity=${totalAmpacity.toFixed(1)}A -> ${ocpdSize}A${ocpd.usedNextSizeUp ? ' (next standard size above conductor ampacity, 240.4(B))' : ''}`,
    resultValue: ocpdSize,
    resultUnit: 'A',
    codeRefs: [{ standard: 'NEC', edition: '2026', section: '240.6(A) / 240.4(B) / 240.4(C) / 240.4(D)' }],
  });
  if (ocpd.usedNextSizeUp) {
    warnings.push({
      level: 'info',
      message: `The ${ocpdSize}A device is above the conductor ampacity (${totalAmpacity.toFixed(1)}A), using the 240.4(B) next-size-up rule. That rule does not apply to multi-outlet branch circuits supplying receptacles for cord-and-plug loads.`,
      codeRef: { standard: 'NEC', edition: '2026', section: '240.4(B)' },
    });
  }

  if (designCurrent <= 10) {
    warnings.push({
      level: 'info',
      message: 'A 10 A device is also a standard rating (Table 240.6(A)). It is permitted only for the loads in 210.23(A), never for receptacles, so 15 A is shown.',
      codeRef: { standard: 'NEC', edition: '2026', section: '210.18 / 210.23(A)' },
    });
  }

  // 250.122(D): if the chosen phase conductor is larger than the smallest one
  // that satisfies ampacity, terminations, and OCPD, upsize EGC proportionally.
  const egcBase = egcBaseSize(ocpdSize, material);
  let egcCmil = egcBase.cmil;
  let egcSize = egcBase.size;
  if (SIZE_ORDER.indexOf(chosenSize) > SIZE_ORDER.indexOf(minimumSize)) {
    egcCmil = proportionalEgcUpsize(egcBase.cmil, AWG_CMIL[chosenSize] / AWG_CMIL[minimumSize]);
    egcSize = smallestSizeForCmil(egcCmil);
    warnings.push({
      level: 'info',
      message: `Phase conductor increased from the ${conductorSizeLabel(minimumSize)} minimum to ${conductorSizeLabel(chosenSize)}. EGC increased proportionally from ${egcBase.size} to ${egcSize} per 250.122(D).`,
      codeRef: { standard: 'NEC', edition: '2026', section: '250.122(D)' },
    });
  }
  trace.push({
    step: 'EGC sizing from OCPD rating',
    formulaLatex: 'EGC = Table\\ 250.122(OCPD),\\ \\text{upsized proportionally if phase conductors upsized (250.122(D))}',
    substitution: `OCPD=${ocpdSize}A -> base ${egcBase.size}, final ${egcSize}`,
    resultValue: egcCmil,
    resultUnit: 'cmil',
    codeRefs: [{ standard: 'NEC', edition: '2026', table: '250.122' }],
  });

  assumptions.push(
    { kind: 'engineering_judgment', text: `Voltage drop is computed at the actual load current (${loadCurrent}A); the 125% continuous-load factor applies to ampacity and OCPD only.` },
    { kind: 'engineering_judgment', text: 'OCPD follows the general rules of 240.4. Motor, HVAC, transformer and other special circuits (240.4(E)-(G)) have their own rules, which are not applied here.' },
  );

  return {
    engineVersion: ENGINE_VERSION,
    trace,
    result: { designCurrent, chosenSize, finalAmpacity, pctVdExact, egcSize, ocpdSize, iterations },
    warnings,
    assumptions,
    codeRefs: [
      { standard: 'NEC', edition: '2026', table: '310.16' },
      { standard: 'NEC', edition: '2026', table: '250.122' },
      { standard: 'NEC', edition: '2026', section: '110.14(C)' },
    ],
  };
}
