import { requireDefined, UnverifiedTableValueError } from '../domain/errors';
import { CalcResult, CalcWarning, TraceStep, ENGINE_VERSION } from '../domain/trace';
import { demandByGroup } from './feederLoad';
import { lookupMotorFlc, MotorVoltage } from '../tables/table430';

/**
 * NEC Table 120.42(A) — general lighting loads by non-dwelling occupancy, VA/ft²
 * (Table 220.42(A) in the 2023 edition). Checked against the NEC 2026 text on 2026-12-28; see VERIFICATION.md.
 * Only these two occupancies are populated; all others throw.
 */
export const TABLE_120_42_A: Record<string, number> = {
  office: 1.3,
  warehouse_storage: 1.2,
};

export interface LoadCalcInput {
  occupancy: keyof typeof TABLE_120_42_A;
  areaFt2: number;
  receptacleYokeCount: number;
  miscVa: number;
  motors: { hp: string; voltage: MotorVoltage; phase: 1 | 3 }[];
}

export interface LoadCalcResult {
  lightingVa: number;
  receptacleVa: number;
  miscVa: number;
  motorVa: number;
  connectedVa: number;
  /** Receptacles at 180 VA per yoke, before the office minimum. */
  yokeVa: number;
  /** Offices only: 1 VA/ft². */
  officeMinimumVa?: number;
  /** Connected load after demand factors, before any 125% for continuous load or motors. */
  demandVa: number;
}

export function calcLoad(input: LoadCalcInput): CalcResult<LoadCalcResult> {
  const trace: TraceStep[] = [];
  const warnings: CalcWarning[] = [];

  const areaFt2 = requireDefined(input.areaFt2, 'areaFt2');
  const vaPerFt2 = TABLE_120_42_A[input.occupancy];
  if (vaPerFt2 === undefined) {
    throw new UnverifiedTableValueError(
      'NEC Table 120.42(A)',
      `occupancy '${input.occupancy}'`,
      'Only office, warehouse_storage are in the verified subset. Add and verify against the codebook before use.'
    );
  }

  const lightingVa = areaFt2 * vaPerFt2;
  trace.push({
    step: 'General lighting load',
    formulaLatex: 'VA_{lighting} = A_{ft^2} \\times VA/ft^2',
    substitution: `${areaFt2} × ${vaPerFt2}`,
    resultValue: lightingVa,
    resultUnit: 'VA',
    codeRefs: [{ standard: 'NEC', edition: '2026', table: '120.42(A)' }],
  });

  const yokeVa = requireDefined(input.receptacleYokeCount, 'receptacleYokeCount') * 180;
  trace.push({
    step: 'Receptacle load',
    formulaLatex: 'VA_{recept} = N_{yokes} \\times 180',
    substitution: `${input.receptacleYokeCount} × 180`,
    resultValue: yokeVa,
    resultUnit: 'VA',
    codeRefs: [{ standard: 'NEC', edition: '2026', section: '120.14(I)' }],
  });

  // 120.14(J) / 120.43: in office buildings, not less than 1 VA/ft².
  const officeMinimumVa = input.occupancy === 'office' ? areaFt2 * 1 : 0;
  const receptacleVa = Math.max(yokeVa, officeMinimumVa);
  if (officeMinimumVa > yokeVa) {
    trace.push({
      step: 'Office receptacle minimum (1 VA/ft² governs)',
      formulaLatex: 'VA_{recept} = \\max(N_{yokes} \\times 180,\\ A_{ft^2} \\times 1)',
      substitution: `max(${yokeVa}, ${areaFt2} × 1)`,
      resultValue: receptacleVa,
      resultUnit: 'VA',
      codeRefs: [{ standard: 'NEC', edition: '2026', section: '120.14(J) / 120.43' }],
    });
    warnings.push({
      level: 'info',
      message: `Receptacle load raised from ${yokeVa} VA to ${receptacleVa} VA: office buildings are calculated at not less than 1 VA/ft².`,
      codeRef: { standard: 'NEC', edition: '2026', section: '120.14(J) / 120.43' },
    });
  }

  const miscVa = requireDefined(input.miscVa, 'miscVa');
  trace.push({ step: 'Miscellaneous equipment load (user-entered)', resultValue: miscVa, resultUnit: 'VA' });

  let motorVa = 0;
  for (const m of input.motors) {
    const flc = lookupMotorFlc(m.hp, m.voltage, m.phase);
    const va = m.phase === 3 ? Math.sqrt(3) * m.voltage * flc : m.voltage * flc;
    motorVa += va;
    trace.push({
      step: `Motor load: ${m.hp} HP, ${m.voltage}V, ${m.phase}ph`,
      formulaLatex: m.phase === 3 ? 'VA = \\sqrt{3} \\cdot V \\cdot FLC' : 'VA = V \\cdot FLC',
      substitution: m.phase === 3 ? `√3 × ${m.voltage} × ${flc}` : `${m.voltage} × ${flc}`,
      resultValue: va,
      resultUnit: 'VA',
      codeRefs: [{ standard: 'NEC', edition: '2026', table: '430.250', note: `FLC=${flc}A from table, not nameplate, per 430.6(A)(1)` }],
    });
  }

  const connectedVa = lightingVa + receptacleVa + miscVa + motorVa;

  let demandVa = connectedVa;
  for (const d of demandByGroup([
    { kind: 'va', name: 'Receptacles', va: receptacleVa, tap: 'ABC', continuous: false, demand: 'receptacle', beforeMinimumVa: yokeVa, minimumVa: input.occupancy === 'office' ? officeMinimumVa : undefined },
    { kind: 'va', name: 'Lighting', va: lightingVa, tap: 'ABC', continuous: true, demand: input.occupancy === 'warehouse_storage' ? 'warehouse_lighting' : undefined },
  ]).values()) {
    demandVa += d.demandVa - d.connectedVa;
    trace.push(d.step);
  }
  trace.push({ step: 'Load after demand factors', resultValue: demandVa, resultUnit: 'VA', codeRefs: [{ standard: 'NEC', edition: '2026', section: '120.40' }] });

  return {
    engineVersion: ENGINE_VERSION,
    trace,
    result: { lightingVa, receptacleVa, miscVa, motorVa, connectedVa, demandVa, yokeVa, officeMinimumVa: input.occupancy === 'office' ? officeMinimumVa : undefined },
    warnings,
    assumptions: [{
      kind: 'other',
      text: 'General lighting uses the NEC 2026 Table 120.42(A) unit load, a minimum: use the actual connected lighting if it is higher. The 2026 unit loads do NOT include the 125% continuous-load factor. Enter lighting as a continuous load when sizing conductors and overcurrent devices (210.19(A)(1), 215.4(A)(1), 215.5). The 2023 table did include it.',
    }, {
      kind: 'other',
      text: 'The load after demand factors uses Table 120.47 for receptacles and Table 120.45 for warehouse lighting. It does not add 25% for continuous load or for the largest motor (430.24), so it is not by itself a feeder or service size.',
    }],
    codeRefs: [
      { standard: 'NEC', edition: '2026', table: '120.42(A)' },
      { standard: 'NEC', edition: '2026', section: '120.14(I)' },
      { standard: 'NEC', edition: '2026', table: '430.250' },
    ],
  };
}
