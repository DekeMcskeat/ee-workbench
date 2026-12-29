import type { Assumption, CalcResult, TraceStep } from '../domain/trace';
import { ENGINE_VERSION } from '../domain/trace';
import type { PanelPhaseTap } from './panelBalance';
import { kitchenDemandFactor, kitchenDemandVa, receptacleDemandVa, warehouseLightingDemandVa } from '../tables/demand120';

/** Kinds of load the NEC allows a demand factor on. Anything else counts in full. */
export type DemandGroup = 'receptacle' | 'warehouse_lighting' | 'kitchen';

export type LoadItem =
  | { kind: 'va'; name: string; va: number; tap: PanelPhaseTap; continuous: boolean; demand?: DemandGroup;
      /** Office receptacles: 1 VA/ft², which no demand factor may go below (120.43). `va` must already be at least this. */
      minimumVa?: number; beforeMinimumVa?: number }
  /** Three-phase motor. Uses its Table 430.250 current, not VA over the system voltage: 460 V motors run on 480 V systems, and dividing by 480 would come out low. */
  | { kind: 'motor'; name: string; flc: number; voltage: number }
  /** A load already in amps, such as a downstream feeder with its own typed-in load. Counted on every phase. */
  | { kind: 'amps'; name: string; continuousAmps: number; noncontinuousAmps: number };

export interface FeederLoadInput {
  items: LoadItem[];
  /** 3ph and 1ph_3w: line-to-line. 1ph_2w: the circuit's own voltage. */
  voltage: number;
  system: '3ph' | '1ph_3w' | '1ph_2w';
  /** Off counts everything in full. */
  applyDemand: boolean;
}

export interface FeederLoadResult {
  /** On the worst phase, rounded up to 0.1 A. Includes the largest motor, so sizing's 125% covers 430.24. */
  continuousAmps: number;
  /** On the worst phase, rounded up to 0.1 A. */
  noncontinuousAmps: number;
  worstPhase: string;
  /** Whether a demand factor lowered the load. */
  demandApplied: boolean;
}

type Phase = 'A' | 'B' | 'C';
interface Phasor { re: number; im: number }
type VaItem = Extract<LoadItem, { kind: 'va' }>;

const COS30 = Math.sqrt(3) / 2;
// The small allowance stops floating-point noise from adding a tenth.
const roundUp = (amps: number) => Math.max(0, Math.ceil(amps * 10 - 1e-6) / 10);

/** Line currents of one VA load, each relative to its own phase's line-to-neutral voltage. */
function lineCurrents(item: VaItem, voltage: number, system: FeederLoadInput['system']): Partial<Record<Phase, Phasor>> {
  const { va, tap } = item;
  if (system === '1ph_2w') return { A: { re: va / voltage, im: 0 } };
  if (system === '1ph_3w') {
    if (tap === 'A' || tap === 'B') return { [tap]: { re: va / (voltage / 2), im: 0 } };
    if (tap === 'AB') return { A: { re: va / voltage, im: 0 }, B: { re: va / voltage, im: 0 } };
    throw new Error(`"${item.name}" is on phase ${tap}, which a single-phase feeder doesn't have.`);
  }
  if (tap === 'ABC') {
    const i = { re: va / (Math.sqrt(3) * voltage), im: 0 };
    return { A: i, B: i, C: i };
  }
  if (tap.length === 1) return { [tap]: { re: va / (voltage / Math.sqrt(3)), im: 0 } };
  // Line-to-line: 30° ahead of the first phase's voltage and 30° behind the second's.
  const i = va / voltage;
  return { [tap[0]]: { re: i * COS30, im: i / 2 }, [tap[1]]: { re: i * COS30, im: -i / 2 } };
}

interface Demand { connectedVa: number; demandVa: number; step: TraceStep }

const vaText = (va: number) => `${Math.round(va).toLocaleString('en-US')} VA`;

function groupDemand(group: DemandGroup, items: VaItem[]): Demand {
  const connectedVa = items.reduce((s, i) => s + i.va, 0);
  const step = (name: string, demandVa: number, substitution: string, codeRef: { section?: string; table?: string }): Demand => ({
    connectedVa, demandVa, step: { step: name, substitution, resultValue: demandVa, resultUnit: 'VA', codeRefs: [{ standard: 'NEC', edition: '2026', ...codeRef }] },
  });
  if (group === 'warehouse_lighting') {
    return step('Warehouse lighting after demand factors', warehouseLightingDemandVa(connectedVa), `${vaText(connectedVa)}: first 12,500 VA at 100%, the rest at 50%`, { table: '120.45' });
  }
  if (group === 'kitchen') {
    const demandVa = kitchenDemandVa(items.map(i => i.va));
    const factor = kitchenDemandFactor(items.length);
    const floor = demandVa > connectedVa * factor + 1e-6;
    return step('Kitchen equipment after demand factors', demandVa, floor ? `The two largest of ${items.length} units, the least allowed` : `${vaText(connectedVa)}, ${items.length} unit${items.length === 1 ? '' : 's'} at ${Math.round(factor * 100)}%`, { table: '120.56' });
  }
  // 120.43: offices use the larger of the reduced outlet load and 1 VA/ft².
  // Receptacles without a floor area might be in another building, so they are
  // added on top of the office minimum instead of being absorbed by it.
  const outletVa = items.reduce((s, i) => s + (i.beforeMinimumVa ?? i.va), 0);
  const minimumVa = items.reduce((s, i) => s + (i.minimumVa ?? 0), 0);
  const otherVa = items.filter(i => i.minimumVa === undefined).reduce((s, i) => s + i.va, 0);
  const reduced = receptacleDemandVa(outletVa), withMinimum = minimumVa > 0 ? minimumVa + receptacleDemandVa(otherVa) : 0;
  return withMinimum > reduced
    ? step('Receptacles after demand factors', withMinimum, `Office minimum of 1 VA/ft²: ${vaText(minimumVa)}${otherVa > 0 ? `, plus ${vaText(receptacleDemandVa(otherVa))} for other receptacles` : ''}`, { section: '120.43' })
    : step('Receptacles after demand factors', reduced, `${vaText(outletVa)}: first 10,000 VA at 100%, the rest at 50%`, { table: '120.47' });
}

/** Demand for a set of loads by group, for the groups present. */
export function demandByGroup(items: VaItem[]): Map<DemandGroup, Demand> {
  const out = new Map<DemandGroup, Demand>();
  for (const group of ['receptacle', 'warehouse_lighting', 'kitchen'] as const) {
    const members = items.filter(i => i.demand === group);
    if (members.length > 0) out.set(group, groupDemand(group, members));
  }
  return out;
}

/**
 * Continuous and noncontinuous amps on a feeder, from everything it serves.
 * Uses the most heavily loaded phase, since every phase conductor is the same
 * size. The largest motor goes in with the continuous load and the others with
 * the noncontinuous load, so 1.25 × continuous + noncontinuous matches 430.24.
 * Demand factors are worked out on the feeder's total for each kind of load, as
 * the NEC tables are written, then applied evenly to that load on every phase.
 */
export function calcFeederLoad({ items, voltage, system, applyDemand }: FeederLoadInput): CalcResult<FeederLoadResult> {
  if (items.length === 0) throw new Error('Nothing is connected below this feeder.');
  if (!(voltage > 0)) throw new Error('Enter the feeder voltage.');

  const vaItems = items.filter(i => i.kind === 'va');
  const motors = items.filter(i => i.kind === 'motor');
  if (motors.length > 0 && system !== '3ph') throw new Error(`"${motors[0].name}" is a 3-phase motor, but this feeder is single-phase.`);
  for (const m of motors) {
    // 460 on 480, 230 on 240 and 200 on 208 are normal pairs, all about 96%.
    const ratio = m.voltage / voltage;
    if (ratio < 0.93 || ratio > 1.07) throw new Error(`"${m.name}" is a ${m.voltage} V motor, but this feeder is ${voltage} V.`);
  }
  if (system === '1ph_2w' && new Set(vaItems.map(i => i.tap)).size > 1) {
    throw new Error('The loads below are on different phases, so a two-wire feeder can\'t serve them.');
  }

  const phases: Phase[] = system === '3ph' ? ['A', 'B', 'C'] : system === '1ph_3w' ? ['A', 'B'] : ['A'];
  const zero = (): Record<Phase, Phasor> => ({ A: { re: 0, im: 0 }, B: { re: 0, im: 0 }, C: { re: 0, im: 0 } });
  const continuous = zero(), noncontinuous = zero();
  const add = (into: Record<Phase, Phasor>, p: Phase, i: Phasor) => { into[p] = { re: into[p].re + i.re, im: into[p].im + i.im }; };

  const largest = motors.reduce<typeof motors[number] | undefined>((a, m) => !a || m.flc > a.flc ? m : a, undefined);
  const demand = applyDemand ? demandByGroup(vaItems) : new Map<DemandGroup, Demand>();
  const factorFor = (group: DemandGroup | undefined, p: Phase): number => {
    const d = group && demand.get(group);
    if (!d || d.connectedVa === 0) return 1;
    const factor = d.demandVa / d.connectedVa;
    if (group !== 'kitchen') return factor;
    // The table looks at the whole feeder. A phase carrying only one or two
    // units still has to carry all of them, so check the two largest there too.
    const onPhase = vaItems.filter(i => i.demand === 'kitchen').map(i => lineCurrents(i, voltage, system)[p]).filter(i => i !== undefined)
      .sort((a, b) => Math.hypot(b.re, b.im) - Math.hypot(a.re, a.im));
    const size = (list: Phasor[]) => Math.hypot(list.reduce((s, i) => s + i.re, 0), list.reduce((s, i) => s + i.im, 0));
    const all = size(onPhase);
    return all === 0 ? 1 : Math.min(1, Math.max(factor, size(onPhase.slice(0, 2)) / all));
  };
  const trace: TraceStep[] = [];
  for (const item of items) {
    if (item.kind === 'va') {
      const currents = lineCurrents(item, voltage, system);
      for (const p of phases) {
        const c = currents[p], k = factorFor(item.demand, p);
        if (c) add(item.continuous ? continuous : noncontinuous, p, { re: c.re * k, im: c.im * k });
      }
      const i = Object.values(currents)[0]!;
      trace.push({
        step: `${item.name} (${item.continuous ? 'continuous' : 'noncontinuous'})`,
        substitution: system === '1ph_2w' ? `${round(item.va)} VA at ${voltage} V` : `${round(item.va)} VA on ${item.tap}, ${voltage} V system`,
        resultValue: Math.hypot(i.re, i.im), resultUnit: 'A',
      });
    } else if (item.kind === 'motor') {
      for (const p of phases) add(item === largest ? continuous : noncontinuous, p, { re: item.flc, im: 0 });
      trace.push({
        step: `${item.name}${item === largest ? ' (largest motor, counted with the continuous load)' : ' (motor)'}`,
        resultValue: item.flc, resultUnit: 'A',
        codeRefs: [{ standard: 'NEC', edition: '2026', table: '430.250' }, { standard: 'NEC', edition: '2026', section: '430.24' }],
      });
    } else {
      for (const p of phases) {
        add(continuous, p, { re: item.continuousAmps, im: 0 });
        add(noncontinuous, p, { re: item.noncontinuousAmps, im: 0 });
      }
      trace.push({ step: `${item.name} (load typed in there)`, substitution: `${item.continuousAmps} A continuous + ${item.noncontinuousAmps} A noncontinuous`, resultValue: item.continuousAmps + item.noncontinuousAmps, resultUnit: 'A' });
    }
  }

  for (const d of demand.values()) trace.push(d.step);

  const amps = phases.map(p => ({ p, cont: Math.hypot(continuous[p].re, continuous[p].im), non: Math.hypot(noncontinuous[p].re, noncontinuous[p].im) }));
  const worst = amps.reduce((a, b) => 1.25 * b.cont + b.non > 1.25 * a.cont + a.non + 1e-9 ? b : a);
  const result: FeederLoadResult = { continuousAmps: roundUp(worst.cont), noncontinuousAmps: roundUp(worst.non), worstPhase: worst.p,
    demandApplied: [...demand.values()].some(d => d.demandVa < d.connectedVa - 1e-6) };
  trace.push({
    step: phases.length > 1 ? `Feeder load, phase ${worst.p} (the highest)` : 'Feeder load',
    substitution: `${result.continuousAmps} A continuous + ${result.noncontinuousAmps} A noncontinuous`,
    resultValue: Number((result.continuousAmps + result.noncontinuousAmps).toFixed(1)), resultUnit: 'A',
  });

  const assumptions: Assumption[] = [{ kind: 'engineering_judgment', text: `${applyDemand ? 'NEC demand factors are applied to receptacles, warehouse lighting and commercial kitchen equipment. Everything else counts in full.' : 'Feeder load is the full connected load. No demand factors are applied.'} Loads are assumed to have similar power factors when their currents are added.` }];
  return { engineVersion: ENGINE_VERSION, trace, result, warnings: [], assumptions, codeRefs: [] };
}

const round = (va: number) => Number(va.toFixed(1));
