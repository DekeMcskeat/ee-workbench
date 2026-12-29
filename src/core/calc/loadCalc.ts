import { requireDefined, UnverifiedTableValueError } from '../domain/errors';
import { CalcResult, CalcWarning, TraceStep, ENGINE_VERSION } from '../domain/trace';
import { lookupMotorFlc, MotorVoltage } from '../tables/table430';

/**
 * NEC 2023 Table 220.42(A) — General Lighting Loads by Non-Dwelling Occupancy
 * (VA/ft²). This was Table 220.12 through the 2020 edition.
 * SOURCING NOTE: office 1.3 and warehouse 1.2, checked against secondary
 * sources and the 2020-NEC-based 2022 California Electrical Code — not yet
 * against a physical 2023 copy. Earlier versions of this file used the 2017
 * values (3.5 / 0.25) under a 2023 label. The table's own note says these
 * unit loads already include the 125% continuous-load multiplier.
 * Only these two occupancies are populated; all others throw.
 */
export const TABLE_220_42_A: Record<string, number> = {
  office: 1.3,
  warehouse_storage: 1.2,
};

export interface LoadCalcInput {
  occupancy: keyof typeof TABLE_220_42_A;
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
}

export function calcLoad(input: LoadCalcInput): CalcResult<LoadCalcResult> {
  const trace: TraceStep[] = [];
  const warnings: CalcWarning[] = [];

  const areaFt2 = requireDefined(input.areaFt2, 'areaFt2');
  const vaPerFt2 = TABLE_220_42_A[input.occupancy];
  if (vaPerFt2 === undefined) {
    throw new UnverifiedTableValueError(
      'NEC Table 220.42(A)',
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
    codeRefs: [{ standard: 'NEC', edition: '2023', table: '220.42(A)' }],
  });

  const receptacleVa = requireDefined(input.receptacleYokeCount, 'receptacleYokeCount') * 180;
  trace.push({
    step: 'Receptacle load',
    formulaLatex: 'VA_{recept} = N_{yokes} \\times 180',
    substitution: `${input.receptacleYokeCount} × 180`,
    resultValue: receptacleVa,
    resultUnit: 'VA',
    codeRefs: [{ standard: 'NEC', edition: '2023', section: '220.14(I)' }],
  });

  const miscVa = requireDefined(input.miscVa, 'miscVa');
  trace.push({ step: 'Miscellaneous equipment load (user-entered)', resultValue: miscVa, resultUnit: 'VA' });

  let motorVa = 0;
  for (const m of input.motors) {
    const flc = lookupMotorFlc(m.hp, m.voltage);
    const va = m.phase === 3 ? Math.sqrt(3) * m.voltage * flc : m.voltage * flc;
    motorVa += va;
    trace.push({
      step: `Motor load: ${m.hp} HP, ${m.voltage}V, ${m.phase}ph`,
      formulaLatex: m.phase === 3 ? 'VA = \\sqrt{3} \\cdot V \\cdot FLC' : 'VA = V \\cdot FLC',
      substitution: m.phase === 3 ? `√3 × ${m.voltage} × ${flc}` : `${m.voltage} × ${flc}`,
      resultValue: va,
      resultUnit: 'VA',
      codeRefs: [{ standard: 'NEC', edition: '2023', table: '430.250', note: `FLC=${flc}A from table, not nameplate, per 430.6(A)(1)` }],
    });
  }

  const connectedVa = lightingVa + receptacleVa + miscVa + motorVa;

  return {
    engineVersion: ENGINE_VERSION,
    trace,
    result: { lightingVa, receptacleVa, miscVa, motorVa, connectedVa },
    warnings,
    assumptions: [{
      kind: 'other',
      text: 'General lighting uses the NEC 2023 Table 220.42(A) unit load, a minimum — use the actual connected lighting if it is higher. Per the table note, the unit load already includes the 125% continuous-load multiplier, so do not apply it to this lighting VA again. If your jurisdiction has adopted the 2017 NEC or earlier, its unit loads differ.',
    }],
    codeRefs: [
      { standard: 'NEC', edition: '2023', table: '220.42(A)' },
      { standard: 'NEC', edition: '2023', section: '220.14(I)' },
      { standard: 'NEC', edition: '2023', table: '430.250' },
    ],
  };
}
