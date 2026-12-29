import type { Assumption, CalcResult, TraceStep } from '../domain/trace';
import { ENGINE_VERSION } from '../domain/trace';
import type { PanelPhaseTap } from './panelBalance';

export type LoadItem =
  | { kind: 'va'; name: string; va: number; tap: PanelPhaseTap; continuous: boolean }
  /** Three-phase motor. Uses its Table 430.250 current, not VA over the system voltage: 460 V motors run on 480 V systems, and dividing by 480 would come out low. */
  | { kind: 'motor'; name: string; flc: number; voltage: number }
  /** A load already in amps, such as a downstream feeder with its own typed-in load. Counted on every phase. */
  | { kind: 'amps'; name: string; continuousAmps: number; noncontinuousAmps: number };

export interface FeederLoadInput {
  items: LoadItem[];
  /** 3ph and 1ph_3w: line-to-line. 1ph_2w: the circuit's own voltage. */
  voltage: number;
  system: '3ph' | '1ph_3w' | '1ph_2w';
}

export interface FeederLoadResult {
  /** On the worst phase, rounded up to 0.1 A. Includes the largest motor, so sizing's 125% covers 430.24. */
  continuousAmps: number;
  /** On the worst phase, rounded up to 0.1 A. */
  noncontinuousAmps: number;
  worstPhase: string;
}

type Phase = 'A' | 'B' | 'C';
interface Phasor { re: number; im: number }

const COS30 = Math.sqrt(3) / 2;
// The small allowance stops floating-point noise from adding a tenth.
const roundUp = (amps: number) => Math.max(0, Math.ceil(amps * 10 - 1e-6) / 10);

/** Line currents of one VA load, each relative to its own phase's line-to-neutral voltage. */
function lineCurrents(item: Extract<LoadItem, { kind: 'va' }>, voltage: number, system: FeederLoadInput['system']): Partial<Record<Phase, Phasor>> {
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

/**
 * Continuous and noncontinuous amps on a feeder, from everything it serves.
 * Uses the most heavily loaded phase, since every phase conductor is the same
 * size. The largest motor goes in with the continuous load and the others with
 * the noncontinuous load, so 1.25 × continuous + noncontinuous matches 430.24.
 */
export function calcFeederLoad({ items, voltage, system }: FeederLoadInput): CalcResult<FeederLoadResult> {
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
  const trace: TraceStep[] = [];
  for (const item of items) {
    if (item.kind === 'va') {
      const currents = lineCurrents(item, voltage, system);
      for (const p of phases) if (currents[p]) add(item.continuous ? continuous : noncontinuous, p, currents[p]);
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

  const amps = phases.map(p => ({ p, cont: Math.hypot(continuous[p].re, continuous[p].im), non: Math.hypot(noncontinuous[p].re, noncontinuous[p].im) }));
  const worst = amps.reduce((a, b) => 1.25 * b.cont + b.non > 1.25 * a.cont + a.non + 1e-9 ? b : a);
  const result: FeederLoadResult = { continuousAmps: roundUp(worst.cont), noncontinuousAmps: roundUp(worst.non), worstPhase: worst.p };
  trace.push({
    step: phases.length > 1 ? `Feeder load, phase ${worst.p} (the highest)` : 'Feeder load',
    substitution: `${result.continuousAmps} A continuous + ${result.noncontinuousAmps} A noncontinuous`,
    resultValue: Number((result.continuousAmps + result.noncontinuousAmps).toFixed(1)), resultUnit: 'A',
  });

  const assumptions: Assumption[] = [{ kind: 'engineering_judgment', text: 'Feeder load is the full connected load. No demand factors are applied. Loads are assumed to have similar power factors when their currents are added.' }];
  return { engineVersion: ENGINE_VERSION, trace, result, warnings: [], assumptions, codeRefs: [] };
}

const round = (va: number) => Number(va.toFixed(1));
