import { describe, it, expect } from 'vitest';
import { calcDownstreamScc, checkInterruptingRating } from '../core/calc/transformer';
import { MissingRequiredInputError } from '../core/domain/errors';

describe('calcDownstreamScc (point-to-point method)', () => {
  // f = 1.732 x L x I / (C x n x E_L-L), M = 1/(1+f), Isc_downstream = Isc_upstream x M.

  it("matches Eaton/Bussmann's published worked example (f = 0.4050)", () => {
    // 50 ft, 49,803 A, C = 22,185, 480 V
    const out = calcDownstreamScc({ upstreamIsc: 49803, lengthFt: 50, conductorConstantC: 22185, parallelSets: 1, lineToLineVoltage: 480 });
    expect(out.result.f).toBeCloseTo(0.405, 4);
    expect(out.result.downstreamIsc).toBeCloseTo(49803 / 1.405, -1);
  });

  it('matches the second published example, with six conductors per phase (f = 0.0349)', () => {
    const out = calcDownstreamScc({ upstreamIsc: 51540, lengthFt: 25, conductorConstantC: 22185, parallelSets: 6, lineToLineVoltage: 480 });
    expect(out.result.f).toBeCloseTo(0.0349, 4);
  });

  it('20 kA over 100 ft at 480 V leaves about 14.7 kA — not ~115 A, as when voltage was left out', () => {
    const out = calcDownstreamScc({ upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 20000, parallelSets: 1, lineToLineVoltage: 480 });
    expect(out.result.downstreamIsc).toBeGreaterThan(14600);
    expect(out.result.downstreamIsc).toBeLessThan(14800);
  });

  it('requires a usable voltage and never defaults it', () => {
    const input = { upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 20000, parallelSets: 1 };
    // @ts-expect-error intentional omission to test guard
    expect(() => calcDownstreamScc(input)).toThrow(MissingRequiredInputError);
    expect(() => calcDownstreamScc({ ...input, lineToLineVoltage: 0 })).toThrow(/greater than zero/);
  });

  it('more parallel sets reduce f and raise downstream Isc (less attenuation)', () => {
    const oneSet = calcDownstreamScc({ upstreamIsc: 15000, lengthFt: 75, conductorConstantC: 22000, parallelSets: 1, lineToLineVoltage: 480 });
    const twoSets = calcDownstreamScc({ upstreamIsc: 15000, lengthFt: 75, conductorConstantC: 22000, parallelSets: 2, lineToLineVoltage: 480 });
    expect(twoSets.result.f).toBeCloseTo(oneSet.result.f / 2, 6);
    expect(twoSets.result.downstreamIsc).toBeGreaterThan(oneSet.result.downstreamIsc);
  });

  it('a zero-length conductor run has no attenuation (f=0, M=1, downstream Isc = upstream Isc)', () => {
    const out = calcDownstreamScc({ upstreamIsc: 15000, lengthFt: 0, conductorConstantC: 20000, parallelSets: 1, lineToLineVoltage: 480 });
    expect(out.result.f).toBe(0);
    expect(out.result.m).toBe(1);
    expect(out.result.downstreamIsc).toBe(15000);
  });

  it('adds motor contribution as exactly 4x total motor FLA on top of the point-to-point result', () => {
    const withoutMotor = calcDownstreamScc({ upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 20000, parallelSets: 1, lineToLineVoltage: 480 });
    const withMotor = calcDownstreamScc({
      upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 20000, parallelSets: 1, lineToLineVoltage: 480,
      includeMotorContribution: { totalMotorFla: 50 },
    });
    expect(withMotor.result.downstreamIscWithMotorContribution).toBeCloseTo(withoutMotor.result.downstreamIsc + 4 * 50, 6);
    expect(withMotor.assumptions.some(a => a.kind === 'engineering_judgment' && /4.*FLA/.test(a.text))).toBe(true);
  });

  it('omits downstreamIscWithMotorContribution when no motor contribution is requested', () => {
    const out = calcDownstreamScc({ upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 20000, parallelSets: 1, lineToLineVoltage: 480 });
    expect(out.result.downstreamIscWithMotorContribution).toBeUndefined();
  });

  it('logs the conductor constant C used as an explicit assumption, never silently defaulted', () => {
    const out = calcDownstreamScc({ upstreamIsc: 20000, lengthFt: 100, conductorConstantC: 22800, parallelSets: 1, lineToLineVoltage: 480 });
    const assumption = out.assumptions.find(a => a.kind === 'other');
    expect(assumption).toBeDefined();
    expect(assumption!.text).toContain('22800');
    expect(assumption!.text).toMatch(/point-to-point method/);
  });
});

describe('checkInterruptingRating', () => {
  it('returns a violation warning when available fault current exceeds the device rating', () => {
    const warnings = checkInterruptingRating(25000, 22000);
    expect(warnings.length).toBe(1);
    expect(warnings[0].level).toBe('violation');
    expect(warnings[0].message).toMatch(/25000|25,000/);
  });

  it('returns no warnings when the device rating is sufficient', () => {
    expect(checkInterruptingRating(18000, 22000)).toEqual([]);
  });

  it('returns no warnings at exactly the rated value (not a violation)', () => {
    expect(checkInterruptingRating(22000, 22000)).toEqual([]);
  });
});
