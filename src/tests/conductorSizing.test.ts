/**
 * Known-answer tests for sizeConductor. Expected sizes are worked by hand from
 * Table 310.16 (75°C column unless noted), 240.4, 240.6(A), 250.122 and
 * Chapter 9 Table 9 — not copied from the code's output.
 */
import { describe, it, expect } from 'vitest';
import { sizeConductor, type ConductorSizingInput } from '../core/calc/conductorSizing';
import { calcVoltageDrop } from '../core/calc/voltageDrop';
import { maxOcpdForAmpacity, selectOcpd } from '../core/tables/table240_6';
import { conductorSizeLabel } from '../core/tables/table310_16';
import { ambientCorrectionFactor } from '../core/tables/table310_15';
import { OutOfTableRangeError } from '../core/domain/errors';

// 90°C insulation, 75°C terminations, no derating, and a 10 ft run so voltage drop never governs.
const base: ConductorSizingInput = {
  continuousAmps: 0, noncontinuousAmps: 0, material: 'Cu', insulationRatedTemp: 90, terminationTempRating: 75,
  ambientTempC: 30, cccCount: 3, targetPctVd: 3, phase: '3ph', lengthFt: 10, conduitMagnetic: false,
  powerFactor: 0.9, nominalVoltage: 480, conductorOperatingTempC: 75, parallelSets: 1,
};
const size = (over: Partial<ConductorSizingInput>) => sizeConductor({ ...base, ...over });
const upsized = (out: ReturnType<typeof size>) => out.warnings.some(w => w.message.includes('250.122(D)'));

describe('sizeConductor', () => {
  it('80 A continuous, copper: 100 A design -> 3 AWG, 100 A device, 8 AWG ground', () => {
    const { result } = size({ continuousAmps: 80 });
    expect(result).toMatchObject({ designCurrent: 100, chosenSize: '3', ocpdSize: 100, egcSize: '8' });
  });

  it('18 A load: 14 AWG has the ampacity (20 A) but is capped at a 15 A device, so 12 AWG on 20 A', () => {
    const { result } = size({ noncontinuousAmps: 18 });
    expect(result).toMatchObject({ chosenSize: '12', ocpdSize: 20, egcSize: '12' });
  });

  it('never selects a device smaller than the design current', () => {
    for (const material of ['Cu', 'Al'] as const) {
      for (const parallelSets of [1, 2, 4]) {
        for (let amps = 1; amps <= 380 * parallelSets; amps += 3) {
          const { result } = size({ noncontinuousAmps: amps, material, parallelSets });
          expect(result.ocpdSize).toBeGreaterThanOrEqual(amps);
          expect(result.finalAmpacity * parallelSets).toBeGreaterThanOrEqual(amps);
        }
      }
    }
  });

  it('80 A continuous, aluminum: 1 AWG (100 A), 100 A device, 6 AWG aluminum ground', () => {
    const { result } = size({ continuousAmps: 80, material: 'Al' });
    expect(result).toMatchObject({ chosenSize: '1', ocpdSize: 100, egcSize: '6' });
  });

  it('450 A copper: steps past 700 kcmil (no Table 9 data) to 750, and says so', () => {
    const out = size({ noncontinuousAmps: 450 });
    expect(out.result).toMatchObject({ chosenSize: '750', ocpdSize: 450 });
    expect(out.warnings.some(w => w.message.startsWith('700 kcmil would carry this load'))).toBe(true);
    expect(upsized(out)).toBe(false);
  });

  it('above 800 A the conductors must carry the full device rating (240.4(C))', () => {
    // 900 A needs a 1000 A device. 3 x 350 kcmil = 930 A carries the load but not the device; 3 x 400 = 1005 A does.
    expect(size({ noncontinuousAmps: 900, parallelSets: 3 }).result).toMatchObject({ chosenSize: '400', ocpdSize: 1000 });
  });

  it('a size set by the termination limit is not reported as a voltage-drop upsize', () => {
    // 95 A: 4 AWG at 90°C (95 A) but 75°C terminations require 3 AWG (100 A). Ground stays at the table value.
    const out = size({ noncontinuousAmps: 95 });
    expect(out.result).toMatchObject({ chosenSize: '3', ocpdSize: 100, egcSize: '8' });
    expect(upsized(out)).toBe(false);
  });

  it('voltage drop upsizes 12 -> 6 AWG, scales the ground, and leaves no warning from the rejected sizes', () => {
    // 20 A, 120 V 1ph, 150 ft, PF 1: 12=10.0%, 10=6.0%, 8=3.9%, 6=2.45%
    const out = size({ noncontinuousAmps: 20, phase: '1ph', nominalVoltage: 120, lengthFt: 150, powerFactor: 1 });
    expect(out.result).toMatchObject({ chosenSize: '6', ocpdSize: 20, egcSize: '6' });
    expect(out.result.pctVdExact).toBeCloseTo(2.45, 2);
    expect(upsized(out)).toBe(true);
    expect(out.warnings.filter(w => w.level === 'warning')).toEqual([]);
  });

  it('still warns when no size can meet the voltage-drop target', () => {
    const out = size({ noncontinuousAmps: 100, lengthFt: 20000 });
    expect(out.result.chosenSize).toBe('1000');
    expect(out.warnings.some(w => w.level === 'warning' && w.message.startsWith('Cannot upsize'))).toBe(true);
  });

  it('computes voltage drop at the actual load, not the 125% design current', () => {
    const { result } = size({ continuousAmps: 80, lengthFt: 150 });
    const atLoad = calcVoltageDrop({ ...base, size: result.chosenSize, ampacityDesignCurrent: 80, lengthFt: 150 });
    expect(result.pctVdExact).toBeCloseTo(atLoad.result.pctVdExact, 10);
  });

  it('does not parallel conductors smaller than 1/0 AWG', () => {
    expect(size({ noncontinuousAmps: 100, parallelSets: 2 }).result.chosenSize).toBe('1/0');
  });

  it('refuses, rather than under-sizes, a load no tabulated size can carry', () => {
    expect(() => size({ noncontinuousAmps: 2000 })).toThrow(OutOfTableRangeError);
    expect(() => size({})).toThrow(/greater than zero/);
    expect(() => size({ noncontinuousAmps: 100, parallelSets: 0 })).toThrow(/Parallel sets/);
  });
});

describe('OCPD rules', () => {
  it('rounds up to the next standard size through 800 A, and down above it', () => {
    expect(maxOcpdForAmpacity(85)).toBe(90);
    expect(maxOcpdForAmpacity(100)).toBe(100);
    expect(maxOcpdForAmpacity(760)).toBe(800);
    expect(maxOcpdForAmpacity(930)).toBe(800);
    expect(maxOcpdForAmpacity(1005)).toBe(1000);
  });

  it('returns nothing when a small-conductor cap is below the load', () => {
    expect(selectOcpd(18, 20, 15)).toBeUndefined();
    expect(selectOcpd(18, 25, 20)).toEqual({ size: 20, usedNextSizeUp: false });
  });
});

describe('labels and ambient bands', () => {
  it('labels small sizes AWG and large ones kcmil', () => {
    expect(['14', '6', '4', '1/0', '4/0', '250', '1000'].map(conductorSizeLabel))
      .toEqual(['14 AWG', '6 AWG', '4 AWG', '1/0 AWG', '4/0 AWG', '250 kcmil', '1000 kcmil']);
  });

  it('a temperature between two whole-degree bands uses the hotter band', () => {
    expect(ambientCorrectionFactor(30.5, 90)).toBe(ambientCorrectionFactor(31, 90));
  });
});
