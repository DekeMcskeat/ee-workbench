/**
 * Values a one-line item takes from the rest of the system instead of having
 * them typed in again: a feeder's load, voltage, length and fault current, and
 * a motor's source fault current. They are worked out on every read and never
 * saved, so they can't go out of date.
 *
 * Typing over a linked value makes it the item's own. Those keys are saved in
 * `own`, next to the sub-tool's other inputs.
 */
import { calcFeederLoad, type FeederLoadInput, type LoadItem } from '../../src/core/calc/feederLoad';
import { calcLoad } from '../../src/core/calc/loadCalc';
import { lookupMotorFlc, type MotorVoltage } from '../../src/core/tables/table430';
import type { PanelCircuit } from '../../src/core/calc/panelBalance';
import type { CalcWarning, TraceStep, Assumption } from '../../src/core/domain/trace';
import type { OneLineNode } from '../../src/core/domain/node';
import { NODE_TOOLS, resolveFaultCurrent, subToolData, type SubTool } from './nodeTools';

export interface Link {
  /** Undefined when the system can't supply it. `problem` then says why. */
  value?: string;
  from?: string;
  problem?: string;
  /** Wording for the button that goes back to the linked value. Empty hides it. */
  offer?: string;
}

/** The load is one value in two boxes: typing over either takes over both. */
const LOAD_KEYS = ['continuousAmps', 'noncontinuousAmps'];
const LINKED_KEYS: Record<string, string[]> = {
  conductor: [...LOAD_KEYS, 'nominalVoltage'],
  scc: ['upstreamIsc', 'lineToLineVoltage', 'lengthFt', 'parallelSets'],
  motor: ['sourceAvailableFaultCurrentA'],
};

const toolOf = (node: OneLineNode, id: string) => NODE_TOOLS[node.type].find(t => t.id === id)!;
const parentOf = (node: OneLineNode, nodes: OneLineNode[]) => nodes.find(n => n.id === node.parentId) ?? null;
const childrenOf = (node: OneLineNode, nodes: OneLineNode[]) => nodes.filter(n => n.parentId === node.id);
const savedData = (node: OneLineNode, tool: SubTool): Record<string, any> | undefined =>
  NODE_TOOLS[node.type].length > 1 ? (node.data as any)?.[tool.id] : (node.data as any);
const messageOf = (e: unknown) => e instanceof Error ? e.message : 'It could not be calculated.';

// ---------------- Voltage ----------------

/** Line-to-line voltage at an item, from the nearest transformer or source above it. */
function systemVoltage(node: OneLineNode | null, nodes: OneLineNode[]): { volts: string; from: string } | null {
  if (!node) return null;
  if (node.type === 'utility' || node.type === 'transformer') {
    const d = subToolData(node, NODE_TOOLS[node.type][0]);
    const volts = node.type === 'utility' ? d.sourceVoltage : d.secondaryVoltage;
    return +volts > 0 ? { volts: String(volts), from: node.name } : null;
  }
  if (node.type === 'feeder') {
    const tool = toolOf(node, 'conductor');
    const d = subToolData(node, tool);
    if (ownKeys(node, tool).includes('nominalVoltage') && d.phase !== '1ph' && +d.nominalVoltage > 0) return { volts: String(d.nominalVoltage), from: node.name };
  }
  return systemVoltage(parentOf(node, nodes), nodes);
}

function voltageLink(node: OneLineNode, nodes: OneLineNode[]): Link {
  const v = systemVoltage(parentOf(node, nodes), nodes);
  return v ? { value: v.volts, from: v.from } : { problem: 'No voltage is entered upstream.' };
}

/** Names the item that stops fault current from getting through. */
function faultProblem(node: OneLineNode | null, nodes: OneLineNode[]): string {
  if (!node) return 'Nothing is upstream.';
  if (node.type === 'panel') return faultProblem(parentOf(node, nodes), nodes);
  if (node.type === 'feeder' && linkedInputs(node, toolOf(node, 'scc'), nodes).data.upstreamIsc === '') return faultProblem(parentOf(node, nodes), nodes);
  return `Finish ${node.type === 'feeder' ? 'the Fault current tab on ' : ''}"${node.name}" first, or type a value here.`;
}

// ---------------- Load ----------------

interface Collected {
  items: LoadItem[];
  /** Panels and feeders with nothing entered under them. */
  empty: string[];
  /** Panels with both circuits and an edited Load tab. The circuits are used. */
  both: { name: string; circuits: LoadItem[]; loadTab: LoadItem[] }[];
  panelConfigs: Set<string>;
}

function collectLoads(node: OneLineNode, nodes: OneLineNode[], single: boolean): Collected {
  const out: Collected = { items: [], empty: [], both: [], panelConfigs: new Set() };
  const merge = (c: Collected) => {
    out.items.push(...c.items); out.empty.push(...c.empty); out.both.push(...c.both);
    c.panelConfigs.forEach(p => out.panelConfigs.add(p));
  };
  for (const child of childrenOf(node, nodes)) {
    if (child.type === 'load') {
      const d = subToolData(child, NODE_TOOLS.load[0]);
      out.items.push({ kind: 'va', name: child.name, va: checkedVa(d.va, child.name), tap: d.tap, continuous: !!d.continuous, demand: d.demand || undefined });
    } else if (child.type === 'motor') {
      const d = subToolData(child, NODE_TOOLS.motor[0]);
      out.items.push({ kind: 'motor', name: child.name, flc: lookupMotorFlc(d.hp, +d.voltage as MotorVoltage), voltage: +d.voltage });
    } else if (child.type === 'panel') {
      const below = collectLoads(child, nodes, single);
      const balance = subToolData(child, toolOf(child, 'balance'));
      below.panelConfigs.add(balance.phaseConfig);
      // These have no continuous setting, so count them as continuous.
      for (const c of (balance.manualCircuits ?? []) as PanelCircuit[]) {
        below.items.push({ kind: 'va', name: `${child.name}: ${c.name}`, va: checkedVa(c.va, c.name), tap: c.tap, continuous: true });
      }
      // Only if someone filled it in: the form starts with example numbers.
      const loadTab = (child.data as any)?.load ? loadTabItems(child, single) : [];
      if (below.items.length === 0) {
        if (loadTab.length > 0) { below.items.push(...loadTab); below.empty.length = 0; } else below.empty = [child.name];
      } else if (loadTab.length > 0) below.both.push({ name: child.name, circuits: [...below.items], loadTab });
      merge(below);
    } else if (child.type === 'feeder') {
      const tool = toolOf(child, 'conductor');
      const below = collectLoads(child, nodes, single);
      if (ownKeys(child, tool).includes('continuousAmps')) {
        const d = subToolData(child, tool);
        const amps = [d.continuousAmps, d.noncontinuousAmps];
        if (amps.some(a => a === '' || !Number.isFinite(+a) || +a < 0)) throw new Error(`Enter the load on "${child.name}".`);
        out.items.push({ kind: 'amps', name: child.name, continuousAmps: +amps[0], noncontinuousAmps: +amps[1] });
        below.panelConfigs.forEach(p => out.panelConfigs.add(p));
      } else {
        if (below.items.length === 0) below.empty = [child.name];
        merge(below);
      }
    }
  }
  return out;
}

function checkedVa(va: unknown, name: string): number {
  if (va === '' || va === null || va === undefined || !Number.isFinite(+va) || +va < 0) throw new Error(`Enter a VA for "${name}".`);
  return +va;
}

function loadTabItems(panel: OneLineNode, single: boolean): LoadItem[] {
  const tool = toolOf(panel, 'load');
  const d = subToolData(panel, tool);
  const missing = ['areaFt2', 'receptacleYokeCount', 'miscVa'].some(k => d[k] === '' || !Number.isFinite(+d[k]));
  if (missing) throw new Error(`Finish the Load tab on "${panel.name}".`);
  const { result } = calcLoad({ occupancy: d.occupancy, areaFt2: +d.areaFt2, receptacleYokeCount: +d.receptacleYokeCount, miscVa: +d.miscVa, motors: [] });
  const tap = single ? 'AB' : 'ABC';
  const items: LoadItem[] = [
    { kind: 'va', name: `${panel.name}: lighting`, va: result.lightingVa, tap, continuous: true, demand: d.occupancy === 'warehouse_storage' ? 'warehouse_lighting' : undefined },
    { kind: 'va', name: `${panel.name}: receptacles`, va: result.receptacleVa, tap, continuous: false, demand: 'receptacle', beforeMinimumVa: result.yokeVa, minimumVa: result.officeMinimumVa },
    { kind: 'va', name: `${panel.name}: misc.`, va: result.miscVa, tap, continuous: true },
  ];
  if (d.includeMotor) items.push({ kind: 'motor', name: `${panel.name}: motor`, flc: lookupMotorFlc(d.motorHp, +d.motorVoltage as MotorVoltage), voltage: +d.motorVoltage });
  return items;
}

interface FeederLoad { link: Record<string, Link>; trace: TraceStep[]; assumptions: Assumption[]; warnings: CalcWarning[] }

function feederLoad(feeder: OneLineNode, nodes: OneLineNode[], voltage: string): FeederLoad {
  const failed = (problem: string): FeederLoad => ({ link: { continuousAmps: { problem }, noncontinuousAmps: {} }, trace: [], assumptions: [], warnings: [] });
  try {
    const settings = subToolData(feeder, toolOf(feeder, 'conductor'));
    const single = settings.phase === '1ph', applyDemand = !!settings.applyDemand;
    const { items, empty, both, panelConfigs } = collectLoads(feeder, nodes, single);
    if (items.length === 0) return failed('Add loads below this feeder, or type a load here.');
    if (single && panelConfigs.has('3ph_4w')) throw new Error('This feeder is single-phase, but a panel below it is 3-phase.');
    const system: FeederLoadInput['system'] = !single ? '3ph' : panelConfigs.size > 0 ? '1ph_3w' : '1ph_2w';
    const total = (list: LoadItem[]) => calcFeederLoad({ items: list, voltage: +voltage, system, applyDemand });
    const out = total(items);
    const design = (list: LoadItem[]) => { const r = total(list).result; return 1.25 * r.continuousAmps + r.noncontinuousAmps; };

    const warnings: CalcWarning[] = both.filter(b => design(b.loadTab) > design(b.circuits)).map(b => ({
      level: 'warning', message: `The Load tab on ${b.name} is higher than the circuits under it. This feeder uses the circuits.`,
    }));
    if (empty.length > 0) warnings.push({ level: 'warning', message: `No load is entered for ${empty.join(', ')}, so it counts as zero here.` });
    if (out.result.demandApplied && items.some(i => i.kind === 'va' && i.demand === 'receptacle' && i.minimumVa === undefined)) {
      warnings.push({ level: 'info', message: 'Receptacle demand factors were applied. In an office building, receptacles can\'t count for less than 1 VA/ft² (120.43), so check that too.' });
    }
    if (items.some(i => i.kind === 'motor')) warnings.push({ level: 'info', message: 'The breaker size does not allow for motor starting. Check it against NEC Article 430.' });

    const from = `the loads below${out.result.demandApplied ? ', after demand factors' : ''}`;
    return {
      link: {
        continuousAmps: { value: String(out.result.continuousAmps), from, offer: `${out.result.continuousAmps} A continuous and ${out.result.noncontinuousAmps} A noncontinuous` },
        noncontinuousAmps: { value: String(out.result.noncontinuousAmps), from, offer: '' },
      },
      trace: out.trace, assumptions: out.assumptions, warnings,
    };
  } catch (e) {
    return failed(messageOf(e));
  }
}

// ---------------- Putting it together ----------------

export interface LinkedInputs {
  /** What the form shows and the calculation uses. */
  data: Record<string, any>;
  links: Record<string, Link>;
  own: string[];
  /** Steps and warnings behind a linked load, to go with the result. */
  load?: Pick<FeederLoad, 'trace' | 'assumptions' | 'warnings'>;
}

const NO_LINKS: string[] = [];

/**
 * Which linkable inputs the user typed in. Data saved before links existed has
 * no `own` list, and there's no telling typed values from starting ones, so
 * all of it is kept: opening an old project must not change its results.
 */
function ownKeys(node: OneLineNode, tool: SubTool): string[] {
  const saved = savedData(node, tool);
  if (!saved) return [];
  if (Array.isArray(saved.own)) return saved.own;
  const kept = (LINKED_KEYS[tool.id] ?? NO_LINKS).filter(k => saved[k] !== undefined && saved[k] !== '');
  return LOAD_KEYS.some(k => kept.includes(k)) ? [...new Set([...kept, ...LOAD_KEYS])] : kept;
}

export function linkedInputs(node: OneLineNode, tool: SubTool, nodes: OneLineNode[]): LinkedInputs {
  const data = subToolData(node, tool);
  const keys = LINKED_KEYS[tool.id] ?? NO_LINKS;
  if (keys.length === 0) return { data, links: {}, own: [] };

  const links: Record<string, Link> = {};
  let load: FeederLoad | undefined;
  if (tool.id === 'conductor') {
    links.nominalVoltage = data.phase === '1ph' ? { problem: 'Enter the circuit voltage for a single-phase feeder.' } : voltageLink(node, nodes);
    const voltage = ownKeys(node, tool).includes('nominalVoltage') ? data.nominalVoltage : links.nominalVoltage.value ?? '';
    load = feederLoad(node, nodes, voltage);
    Object.assign(links, load.link);
  } else {
    const parent = parentOf(node, nodes);
    const fault = parent ? resolveFaultCurrent(parent, nodes) : undefined;
    // Rounded up: this is compared with interrupting ratings.
    links[keys[0]] = fault ? { value: String(Math.ceil(fault.amps - 1e-6)), from: fault.from } : { problem: faultProblem(parent, nodes) };
    if (tool.id === 'scc') {
      const sizing = linkedInputs(node, toolOf(node, 'conductor'), nodes).data;
      const from = 'Conductor sizing';
      links.lineToLineVoltage = sizing.phase !== '1ph' && sizing.nominalVoltage !== '' ? { value: String(sizing.nominalVoltage), from } : voltageLink(node, nodes);
      for (const k of ['lengthFt', 'parallelSets']) links[k] = sizing[k] !== '' ? { value: String(sizing[k]), from } : { problem: 'Enter it under Conductor sizing.' };
    }
  }

  const own = ownKeys(node, tool);
  for (const k of keys) if (!own.includes(k)) data[k] = links[k].value ?? '';
  if (own.includes('continuousAmps')) for (const k of LOAD_KEYS) if (data[k] === undefined) data[k] = '0';
  return { data, links, own, load: load && !own.includes('continuousAmps') && links.continuousAmps.value !== undefined ? load : undefined };
}

/** A sub-tool's saved data after an edit. Without a value, goes back to the linked one. */
export function editInput(node: OneLineNode, tool: SubTool, nodes: OneLineNode[], key: string, value?: any): Record<string, any> {
  const { data, own } = linkedInputs(node, tool, nodes);
  const keys = LINKED_KEYS[tool.id] ?? NO_LINKS;
  if (keys.length === 0) return { ...data, [key]: value };

  const group = LOAD_KEYS.includes(key) ? LOAD_KEYS : [key];
  const nextOwn = !keys.includes(key) ? own : value === undefined ? own.filter(k => !group.includes(k)) : [...new Set([...own, ...group])];
  const next: Record<string, any> = { ...data };
  if (value !== undefined) {
    if (keys.includes(key)) for (const k of group) if (next[k] === '') next[k] = '0';
    next[key] = value;
  }
  for (const k of keys) if (!nextOwn.includes(k)) delete next[k];
  return { ...next, own: nextOwn };
}
