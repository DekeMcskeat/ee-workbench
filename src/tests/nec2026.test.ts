/** Rules and values that the NEC 2026 review changed. Expected values are worked by hand from the code book. */
import { describe, it, expect } from 'vitest';
import { calcLoad } from '../core/calc/loadCalc';
import { calcVoltageDrop } from '../core/calc/voltageDrop';
import { calcMotorStarting } from '../core/calc/motorStarting';
import { sizeConductor, type ConductorSizingInput } from '../core/calc/conductorSizing';
import { lookupMotorFlc } from '../core/tables/table430';
import { egcBaseSize, smallestSizeForCmil } from '../core/tables/table250_122';
import { STANDARD_OCPD_SIZES, selectOcpd } from '../core/tables/table240_6';
import { lookupTable9 } from '../core/tables/chapter9';

describe('load calculation (Article 120)', () => {
  const load = (over: object) => calcLoad({ occupancy: 'office', areaFt2: 10000, receptacleYokeCount: 20, miscVa: 0, motors: [], ...over });

  it('office receptacles are at least 1 VA/ft²: 20 yokes = 3600 VA, 10,000 ft² = 10,000 VA', () => {
    const out = load({});
    expect(out.result.receptacleVa).toBe(10000);
    expect(out.result.connectedVa).toBeCloseTo(23000, 6);
    expect(out.warnings.some(w => w.message.includes('1 VA/ft²'))).toBe(true);
  });
  it('the yoke count governs when it is higher', () => expect(load({ receptacleYokeCount: 80 }).result.receptacleVa).toBe(14400));
  it('the minimum is for offices only', () => expect(load({ occupancy: 'warehouse_storage' }).result.receptacleVa).toBe(3600));
  it('tells the user the 125% factor is not in the lighting value', () => {
    expect(load({}).assumptions.some(a => a.text.includes('do NOT include the 125%'))).toBe(true);
  });
});

describe('Table 430.250', () => {
  it('125-200 HP at 200, 208 and 230 V', () => {
    expect(['125', '150', '200'].map(hp => ([200, 208, 230] as const).map(v => lookupMotorFlc(hp, v))))
      .toEqual([[359, 343, 312], [414, 396, 360], [552, 528, 480]]);
    expect(() => lookupMotorFlc('250', 230)).toThrow();
  });
  it('refuses single-phase motors instead of using three-phase currents', () => {
    expect(() => calcLoad({ occupancy: 'office', areaFt2: 100, receptacleYokeCount: 1, miscVa: 0, motors: [{ hp: '2', voltage: 230, phase: 1 }] })).toThrow(/430\.248/);
    expect(() => calcMotorStarting({
      hp: '2', voltage: 230, phase: 1, nemaDesignLetter: 'B', startingMethod: 'DOL', sourceAvailableFaultCurrentA: 10000,
      feeder: { size: '12', material: 'Cu', lengthFt: 50, conduitMagnetic: false, conductorOperatingTempC: 75, parallelSets: 1 },
    })).toThrow(/430\.248/);
  });
});

describe('Table 250.122 and 240.6(A)', () => {
  it('aluminum ground at 5000 and 6000 A is 1250 kcmil', () => {
    expect(egcBaseSize(5000, 'Al')).toEqual({ size: '1250', cmil: 1250000 });
    expect(egcBaseSize(6000, 'Al').size).toBe('1250');
    expect(smallestSizeForCmil(1100000)).toBe('1250');
  });
  it('10 A is a standard rating, but is not selected automatically', () => {
    expect(STANDARD_OCPD_SIZES[0]).toBe(10);
    expect(selectOcpd(8, 20, 15)).toEqual({ size: 15, usedNextSizeUp: false });
  });
});

describe('Chapter 9 Tables 8 and 9', () => {
  it('aluminum conduit has its own resistance column', () => {
    expect(lookupTable9('500', 'Cu', 'aluminum')).toEqual({ r: 0.032, x: 0.039 });
    expect(lookupTable9('500', 'Cu', false)).toEqual({ r: 0.027, x: 0.039 });
    expect(lookupTable9('500', 'Al', true)).toEqual({ r: 0.045, x: 0.048 });
  });
  it('adjusts aluminum resistance with 0.00330 per °C: 0.085 at 90°C = 0.0892', () => {
    const { result } = calcVoltageDrop({
      size: '250', material: 'Al', ampacityDesignCurrent: 100, lengthFt: 100, phase: '3ph', conduitMagnetic: false,
      powerFactor: 0.9, nominalVoltage: 480, conductorOperatingTempC: 90, parallelSets: 1,
    });
    expect(result.rAdjustedOhmPerKft).toBeCloseTo(0.085 * (1 + 0.0033 * 15), 8);
  });
});

describe('sizeConductor small loads', () => {
  const base: ConductorSizingInput = {
    continuousAmps: 0, noncontinuousAmps: 8, material: 'Cu', insulationRatedTemp: 90, terminationTempRating: 75, ambientTempC: 30, cccCount: 3,
    targetPctVd: 3, phase: '1ph', lengthFt: 10, conduitMagnetic: 'aluminum', powerFactor: 1, nominalVoltage: 120, conductorOperatingTempC: 75, parallelSets: 1,
  };
  it('8 A gets 14 AWG on 15 A, with a note that 10 A exists', () => {
    const out = sizeConductor(base);
    expect(out.result).toMatchObject({ chosenSize: '14', ocpdSize: 15, egcSize: '14' });
    expect(out.warnings.some(w => w.message.startsWith('A 10 A device'))).toBe(true);
  });
  it('no 10 A note above 10 A', () => {
    expect(sizeConductor({ ...base, noncontinuousAmps: 12 }).warnings.some(w => w.message.startsWith('A 10 A device'))).toBe(false);
  });
});
