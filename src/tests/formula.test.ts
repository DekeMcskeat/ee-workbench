import { describe, it, expect } from 'vitest';
import { formulaParts, plainFormula, stepValue } from '../core/report/formula';
import { calcLoad } from '../core/calc/loadCalc';
import { calcVoltageDrop } from '../core/calc/voltageDrop';
import { calcMotorStarting } from '../core/calc/motorStarting';
import { sizeConductor } from '../core/calc/conductorSizing';
import { calcPfCorrection } from '../core/calc/pfCorrection';
import { calcConduitFill } from '../core/calc/conduitFill';

describe('formula text', () => {
  it('replaces LaTeX commands with symbols', () => {
    expect(plainFormula('R_2 = R_1 [1 + \\alpha(T_2 - 75)]')).toBe('R_2 = R_1 [1 + α(T_2 - 75)]');
    expect(plainFormula('h = \\sqrt{kVA_{sc} / kVAR_{cap}}')).toBe('h = √(kVA_sc / kVAR_cap)');
    expect(plainFormula('VA_{lighting} = A_{ft^2} \\times VA/ft^2')).toBe('VA_lighting = A_ft² × VA/ft²');
  });
  it('shortens long decimals but not whole numbers', () => {
    expect([0.010623244953089115, 14697, 1234567, 'A'].map(stepValue)).toEqual(['0.0106232', '14697', '1234567', 'A']);
  });
  it('marks subscripts', () => {
    expect(formulaParts('I_{sc} = 1')).toEqual([{ text: 'I', sub: false }, { text: 'sc', sub: true }, { text: ' = 1', sub: false }]);
  });
  it('leaves no LaTeX behind in real calculations', () => {
    const wire = { material: 'Cu', phase: '3ph', lengthFt: 100, conduitMagnetic: false, powerFactor: 0.9, nominalVoltage: 480, conductorOperatingTempC: 75, parallelSets: 1 } as const;
    const traces = [
      calcLoad({ occupancy: 'office', areaFt2: 10000, receptacleYokeCount: 1, miscVa: 0, motors: [{ hp: '3', voltage: 208, phase: 3 }] }),
      calcVoltageDrop({ ...wire, size: '4', ampacityDesignCurrent: 80 }),
      sizeConductor({ ...wire, continuousAmps: 80, noncontinuousAmps: 0, insulationRatedTemp: 90, terminationTempRating: 75, ambientTempC: 30, cccCount: 3, targetPctVd: 3 }),
      calcPfCorrection({ kw: 500, existingPf: 0.8, targetPf: 0.95, kvaScAtBus: 15000 }),
      calcConduitFill({ conductors: [{ size: '3', count: 6 }], conduitType: 'EMT', tradeSize: '1-1/2' } as never),
      calcMotorStarting({ hp: '50', voltage: 460, phase: 3, nemaDesignLetter: 'B', startingMethod: 'DOL', sourceAvailableFaultCurrentA: 25000, feeder: { size: '1/0', material: 'Cu', lengthFt: 100, conduitMagnetic: true, conductorOperatingTempC: 75, parallelSets: 1 } }),
    ].flatMap(r => r.trace);
    for (const t of traces) if (t.formulaLatex) expect(plainFormula(t.formulaLatex)).not.toMatch(/[\\{}]/);
  });
});
