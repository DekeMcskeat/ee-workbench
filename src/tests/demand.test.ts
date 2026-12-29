import { describe, it, expect } from 'vitest';
import { calcFeederLoad, type DemandGroup, type LoadItem } from '../core/calc/feederLoad';
import { calcLoad } from '../core/calc/loadCalc';
import { sizeConductor } from '../core/calc/conductorSizing';
import { kitchenDemandFactor, kitchenDemandVa, receptacleDemandVa, warehouseLightingDemandVa } from '../core/tables/demand120';

const va = (v: number, tap: any, demand?: DemandGroup, continuous = false): LoadItem => ({ kind: 'va', name: `${v}`, va: v, tap, continuous, demand });
const run = (items: LoadItem[], voltage: number, system: any = '3ph', applyDemand = true) => calcFeederLoad({ items, voltage, system, applyDemand }).result;
const design = (r: { continuousAmps: number; noncontinuousAmps: number }) => 1.25 * r.continuousAmps + r.noncontinuousAmps;
const wire = { material: 'Cu', insulationRatedTemp: 75, terminationTempRating: 75, ambientTempC: 30, cccCount: 3, targetPctVd: 3, lengthFt: 20, conduitMagnetic: true, powerFactor: 0.9, conductorOperatingTempC: 75, parallelSets: 1 } as const;

describe('NEC 2026 Annex D examples', () => {
  it('D3, store, 120/240 V: 136 A, 150 A breaker, 1/0 copper', () => {
    const r = run([
      va(80 * 180, 'AB', 'receptacle'),
      va(4800 * 1.9, 'AB', undefined, true), va(30 * 200, 'AB', undefined, true), va(1200, 'AB', undefined, true),
    ], 240, '1ph_3w');
    expect(r.noncontinuousAmps * 240).toBeCloseTo(12_200, -2); // 14,400 VA before demand
    expect(r.continuousAmps * 240).toBeCloseTo(16_320, -2);
    expect(Math.round(design(r))).toBe(136);
    const sized = sizeConductor({ ...wire, ...r, phase: '1ph', nominalVoltage: 240 }).result;
    expect(sized).toMatchObject({ chosenSize: '1/0', ocpdSize: 150 });
  });
  it('D3(a), industrial feeder with motors, 480 V: 132 A', () => {
    const r = run([
      va(22 * 180, 'ABC', 'receptacle'), va(24_500, 'ABC'), // welders, already reduced by Article 630
      { kind: 'motor', name: 'Compressor, 5 HP', flc: 7.6, voltage: 460 }, { kind: 'motor', name: 'Grinder, 1.5 HP', flc: 3, voltage: 460 },
      va(11_600, 'ABC', undefined, true), va(45_000, 'ABC', undefined, true),
    ], 480);
    expect(Math.round(design(r))).toBe(132);
  });
});

describe('demand tables', () => {
  it('receptacles, 120.47', () => {
    expect([9000, 10_000, 14_400, 30_000].map(receptacleDemandVa)).toEqual([9000, 10_000, 12_200, 20_000]);
  });
  it('warehouse lighting, 120.45', () => {
    expect([12_500, 30_000].map(warehouseLightingDemandVa)).toEqual([12_500, 21_250]);
  });
  it('kitchen equipment, 120.56, never below the two largest', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(kitchenDemandFactor)).toEqual([1, 1, 0.9, 0.8, 0.7, 0.65, 0.65]);
    expect(kitchenDemandVa([5000, 5000, 5000, 5000])).toBe(16_000);
    // 80% of 32,000 is 25,600, but the two largest are 30,000.
    expect(kitchenDemandVa([15_000, 15_000, 1000, 1000])).toBe(30_000);
  });
});

describe('demand on a feeder', () => {
  it('uses the feeder total, so the first 10 kVA is only counted in full once', () => {
    // 3 × 10,000 VA: 20,000 VA after demand / (1.732 × 208) = 55.52 A, rounded up. Per circuit it would stay at 83.3 A.
    const items = [va(10_000, 'ABC', 'receptacle'), va(10_000, 'ABC', 'receptacle'), va(10_000, 'ABC', 'receptacle')];
    expect(run(items, 208)).toMatchObject({ noncontinuousAmps: 55.6, demandApplied: true });
    expect(run(items, 208, '3ph', false)).toMatchObject({ noncontinuousAmps: 83.3, demandApplied: false });
  });
  it('leaves loads without a demand rule in full', () => {
    expect(run([va(30_000, 'ABC')], 208)).toMatchObject({ noncontinuousAmps: 83.3, demandApplied: false });
  });
  it('a phase with only two kitchen units still carries both in full', () => {
    // Six units, 65% overall. Phase A has two at 3000 VA: 6000 / 120.09 = 49.96 A, not 32.5 A.
    const items = ['A', 'A', 'B', 'B', 'C', 'C'].map(p => va(3000, p, 'kitchen'));
    expect(run(items, 208).noncontinuousAmps).toBe(50);
  });
});

describe('Load tab', () => {
  const load = (o: object) => calcLoad({ occupancy: 'office', areaFt2: 0, receptacleYokeCount: 0, miscVa: 0, motors: [], ...o }).result;
  it('office: 1 VA/ft² is the minimum after demand, 120.43', () => {
    // 100 yokes is 18,000 VA, or 14,000 after demand. 15,000 ft² makes the minimum 15,000 VA.
    const r = load({ areaFt2: 15_000, receptacleYokeCount: 100 });
    expect(r.demandVa).toBeCloseTo(15_000 * 1.3 + 15_000, 6);
    expect(r.connectedVa).toBeCloseTo(15_000 * 1.3 + 18_000, 6);
  });
  it('office: the reduced outlet load is used when it is larger', () => {
    expect(load({ areaFt2: 1000, receptacleYokeCount: 200 }).demandVa).toBeCloseTo(1300 + 23_000, 6); // 36,000 VA of outlets
  });
  it('warehouse: lighting and receptacles are both reduced', () => {
    // 1.2 × 20,000 = 24,000 → 18,250. 100 yokes, 18,000 → 14,000.
    expect(load({ occupancy: 'warehouse_storage', areaFt2: 20_000, receptacleYokeCount: 100 }).demandVa).toBeCloseTo(32_250, 6);
  });
  it('an office minimum is not absorbed by receptacles elsewhere on the feeder', () => {
    const office: LoadItem = { kind: 'va', name: 'Office', va: 20_000, tap: 'ABC', continuous: false, demand: 'receptacle', beforeMinimumVa: 5000, minimumVa: 20_000 };
    // 20,000 minimum + (10,000 + 50% of 20,000) = 40,000 VA / (1.732 × 480) = 48.11 A, rounded up
    expect(run([office, va(30_000, 'ABC', 'receptacle')], 480).noncontinuousAmps).toBe(48.2);
  });
});
