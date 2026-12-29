import { describe, it, expect } from 'vitest';
import { calcFeederLoad, type LoadItem } from '../core/calc/feederLoad';
import { sizeConductor } from '../core/calc/conductorSizing';

const va = (v: number, tap: any, continuous = false): LoadItem => ({ kind: 'va', name: `${v} on ${tap}`, va: v, tap, continuous });
const motor = (name: string, flc: number, voltage = 460): LoadItem => ({ kind: 'motor', name, flc, voltage });
const load = (items: LoadItem[], voltage = 208, system: any = '3ph', applyDemand = true) => {
  const { demandApplied: _, ...r } = calcFeederLoad({ items, voltage, system, applyDemand }).result;
  return r;
};

describe('feeder load, worked by hand', () => {
  it('uses the heaviest phase, not the average', () => {
    // 208 V: line-to-neutral is 120.09 V. 6000/120.09 = 49.96 A on A. Averaging would give 25 A.
    expect(load([va(6000, 'A'), va(3000, 'B')])).toEqual({ continuousAmps: 0, noncontinuousAmps: 50, worstPhase: 'A' });
  });
  it('one line-to-line load draws VA / V on both of its phases', () => {
    // 4160 / 208 = 20 A
    expect(load([va(4160, 'AB')]).noncontinuousAmps).toBe(20);
  });
  it('three equal line-to-line loads add up to a balanced three-phase load', () => {
    // 3 × 4160 = 12480 VA. 12480 / (1.732 × 208) = 34.64 A, not 20 + 20.
    expect(load([va(4160, 'AB'), va(4160, 'BC'), va(4160, 'CA')]).noncontinuousAmps).toBe(34.7);
    expect(load([va(12480, 'ABC')]).noncontinuousAmps).toBe(34.7);
  });
  it('keeps continuous and noncontinuous load apart', () => {
    // 480 V, balanced: 83138 VA is 100 A and 41569 VA is 50 A.
    const r = load([va(83138, 'ABC', true), va(41569, 'ABC')], 480);
    expect(r.continuousAmps).toBeCloseTo(100, 0);
    expect(r.noncontinuousAmps).toBeCloseTo(50, 0);
  });
  it('motors: 125% of the largest plus 100% of the rest (430.24)', () => {
    // 50 HP is 65 A and 25 HP is 34 A at 460 V. 1.25 × 65 + 34 = 115.25 A.
    const r = load([motor('25 HP', 34), motor('50 HP', 65)], 480);
    expect(r).toMatchObject({ continuousAmps: 65, noncontinuousAmps: 34 });
    const sized = sizeConductor({ ...r, material: 'Cu', insulationRatedTemp: 90, terminationTempRating: 75, ambientTempC: 30, cccCount: 3, targetPctVd: 3, phase: '3ph', lengthFt: 50, conduitMagnetic: true, powerFactor: 0.9, nominalVoltage: 480, conductorOperatingTempC: 75, parallelSets: 1 });
    expect(sized.result.designCurrent).toBeCloseTo(115.25, 6);
  });
  it('single-phase, 3-wire: half the voltage for a line-to-neutral load', () => {
    // 240 V: 2400/120 = 20 A on A, plus 4800/240 = 20 A across both.
    expect(load([va(2400, 'A'), va(4800, 'AB')], 240, '1ph_3w')).toEqual({ continuousAmps: 0, noncontinuousAmps: 40, worstPhase: 'A' });
  });
  it('single-phase, two-wire: VA over the circuit voltage', () => {
    expect(load([va(2770, 'B')], 277, '1ph_2w').noncontinuousAmps).toBe(10);
  });
  it('refuses combinations that cannot work', () => {
    expect(() => load([motor('Pump', 65)], 208)).toThrow(/460 V motor/);
    expect(() => load([motor('Pump', 65)], 240, '1ph_3w')).toThrow(/3-phase motor/);
    expect(() => load([va(100, 'C')], 240, '1ph_3w')).toThrow(/phase C/);
    expect(() => load([va(100, 'A'), va(100, 'B')], 120, '1ph_2w')).toThrow(/two-wire/);
    expect(() => load([])).toThrow();
    expect(() => load([va(100, 'A')], 0)).toThrow(/voltage/);
  });
});
