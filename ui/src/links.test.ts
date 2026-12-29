import { describe, it, expect } from 'vitest';
import { editInput, linkedInputs } from './links';
import { NODE_TOOLS, liveBomRows, resolveFaultCurrent, runSubTool } from './nodeTools';
import type { NodeType, OneLineNode } from '../../src/core/domain/node';

const n = (id: string, parentId: string | null, type: NodeType, data: Record<string, any> = {}): OneLineNode =>
  ({ id, projectId: 'p', parentId, type, name: id, order: 0, data, result: null, createdAt: '', updatedAt: '' });
const tool = (type: NodeType, id: string) => NODE_TOOLS[type].find(t => t.id === id)!;
const sizing = tool('feeder', 'conductor'), scc = tool('feeder', 'scc');
const get = (nodes: OneLineNode[], id: string) => nodes.find(x => x.id === id)!;
const inputs = (nodes: OneLineNode[], id: string, t = sizing) => linkedInputs(get(nodes, id), t, nodes);
const run = (nodes: OneLineNode[], id: string, t = sizing) => runSubTool(t, get(nodes, id), nodes);
const edit = (nodes: OneLineNode[], id: string, t: typeof sizing, key: string, value?: any) =>
  nodes.map(x => x.id === id ? { ...x, data: x.type === 'feeder' ? { ...x.data, [t.id]: editInput(x, t, nodes, key, value) } : editInput(x, t, nodes, key, value) } : x);

/** 480 V service, transformer to 208 V, panel MDP, feeder F1, panel LP, two circuits. */
const system = (): OneLineNode[] => [
  n('Utility', null, 'utility'),
  n('T1', 'Utility', 'transformer', { kva: '150', primaryVoltage: '480', secondaryVoltage: '208', phase: '3ph', percentZ: '4' }),
  n('MDP', 'T1', 'panel'),
  n('F1', 'MDP', 'feeder', { conductor: { lengthFt: '80', own: [] } }),
  n('LP', 'F1', 'panel'),
  n('Lights', 'LP', 'load', { va: '6000', tap: 'A', continuous: true }),
  n('Plugs', 'LP', 'load', { va: '3000', tap: 'B' }),
];

describe('a feeder takes its values from the system', () => {
  it('load, voltage, length and fault current, with where each came from', () => {
    const s = system();
    // 6000 VA / (208/1.732) = 49.96 A continuous on A
    expect(inputs(s, 'F1').data).toMatchObject({ continuousAmps: '50', noncontinuousAmps: '0', nominalVoltage: '208' });
    expect(inputs(s, 'F1').links.nominalVoltage.from).toBe('T1');
    // 150 kVA / (1.732 × 208 × 0.04) = 10408.96 A, passed on by panel MDP
    expect(inputs(s, 'F1', scc).data).toMatchObject({ upstreamIsc: '10409', lineToLineVoltage: '208', lengthFt: '80', parallelSets: '1' });
    expect(inputs(s, 'F1', scc).links.upstreamIsc.from).toBe('T1');
  });
  it('follows changes made elsewhere', () => {
    const s = system().map(x => x.id === 'Lights' ? { ...x, data: { ...x.data, va: '12000' } } : x.id === 'T1' ? { ...x, data: { ...x.data, kva: '300' } } : x);
    expect(inputs(s, 'F1').data.continuousAmps).toBe('100');
    expect(inputs(s, 'F1', scc).data.upstreamIsc).toBe('20818');
    expect(liveBomRows(get(s, 'F1'), s)[1].value).toBe('125 A');
  });
  it('fault current drops along each feeder and carries through the panel between them', () => {
    const cond = { scc: { conductorConstantC: '4774', own: [] }, conductor: { lengthFt: '80', own: [] } };
    const s = [...system().map(x => x.id === 'F1' ? { ...x, data: cond } : x), n('F2', 'LP', 'feeder', cond), n('LP2', 'F2', 'panel')];
    const atF1 = resolveFaultCurrent(get(s, 'F1'), s)!, atLp2 = resolveFaultCurrent(get(s, 'LP2'), s)!;
    expect(atF1.amps).toBeLessThan(10409);
    expect(inputs(s, 'F2', scc).data.upstreamIsc).toBe(String(Math.ceil(atF1.amps)));
    expect(atLp2.amps).toBeLessThan(atF1.amps);
  });
  it('shows the load steps with the result', () => {
    expect(run(system(), 'F1').trace[0].step).toBe('Lights (continuous)');
  });
  it('a motor gets its source fault current through the panel', () => {
    const s = [...system(), n('Pump', 'MDP', 'motor', { hp: '5', voltage: '208', own: [] })];
    expect(inputs(s, 'Pump', tool('motor', 'motor')).data.sourceAvailableFaultCurrentA).toBe('10409');
  });
});

describe('nothing is made up', () => {
  it('a feeder with nothing below asks for a load instead of showing 80 A', () => {
    const s = [n('Utility', null, 'utility'), n('F', 'Utility', 'feeder')];
    expect(inputs(s, 'F').data.continuousAmps).toBe('');
    expect(() => run(s, 'F')).toThrow(/Continuous load/);
  });
  it('an unedited Load tab is not counted, and an empty panel is pointed out', () => {
    const s = [...system(), n('Spare', 'F1', 'panel')];
    expect(inputs(s, 'F1').data.continuousAmps).toBe('50');
    expect(run(s, 'F1').warnings.some(w => w.level === 'warning' && w.message.includes('Spare'))).toBe(true);
  });
  it('an edited Load tab counts when there are no circuits', () => {
    // 10,000 VA misc. only, balanced: 10000 / (1.732 × 208) = 27.76 A
    const s = system().filter(x => x.type !== 'load').map(x => x.id === 'LP' ? { ...x, data: { load: { occupancy: 'office', areaFt2: '0', receptacleYokeCount: '0', miscVa: '10000', includeMotor: false } } } : x);
    expect(inputs(s, 'F1').data.continuousAmps).toBe('27.8');
  });
  it('warns when the Load tab is higher than the circuits', () => {
    const s = system().map(x => x.id === 'LP' ? { ...x, data: { load: { miscVa: '90000' } } } : x);
    expect(inputs(s, 'F1').data.continuousAmps).toBe('50');
    expect(run(s, 'F1').warnings.some(w => w.message.includes('Load tab on LP is higher'))).toBe(true);
  });
  it('names the feeder that stops fault current from getting through', () => {
    const s = [...system(), n('F2', 'LP', 'feeder')]; // F1 has no C value yet
    expect(inputs(s, 'F2', scc).links.upstreamIsc).toEqual({ problem: expect.stringContaining('"F1"') });
  });
  it('a cleared circuit or a wrong-voltage motor stops the total and says which one', () => {
    const cleared = system().map(x => x.id === 'Plugs' ? { ...x, data: { va: '' } } : x);
    expect(inputs(cleared, 'F1').links.continuousAmps).toEqual({ problem: expect.stringContaining('Plugs') });
    const pump = [...system(), n('Pump', 'LP', 'motor')]; // starts at 460 V, on a 208 V system
    expect(inputs(pump, 'F1').links.continuousAmps.problem).toContain('Pump');
    expect(inputs(pump, 'F1').data.continuousAmps).toBe('');
  });
});

describe('demand factors', () => {
  const plugs = (own: Record<string, any> = {}): OneLineNode[] => [
    ...system().filter(x => x.type !== 'load').map(x => x.id === 'F1' ? { ...x, data: { conductor: { lengthFt: '80', own: [], ...own } } } : x),
    ...['P1', 'P2', 'P3'].map(id => n(id, 'LP', 'load', { va: '10000', tap: 'ABC', demand: 'receptacle' })),
  ];
  it('lower the feeder load by default, and say so', () => {
    expect(inputs(plugs(), 'F1').data.noncontinuousAmps).toBe('55.6');
    expect(inputs(plugs(), 'F1').links.continuousAmps.from).toContain('after demand factors');
    expect(run(plugs(), 'F1').trace.some(t => t.step === 'Receptacles after demand factors' && t.resultValue === 20_000)).toBe(true);
  });
  it('can be turned off for one feeder', () => {
    expect(inputs(plugs({ applyDemand: false }), 'F1').data.noncontinuousAmps).toBe('83.3');
  });
  it('do not touch a load the user typed in', () => {
    expect(inputs(edit(plugs(), 'F1', sizing, 'noncontinuousAmps', '83'), 'F1').data.noncontinuousAmps).toBe('83');
  });
  it('do nothing to loads saved without a kind', () => {
    expect(inputs(system(), 'F1').data.continuousAmps).toBe('50');
  });
});

describe('typing over a linked value', () => {
  it('keeps the typed value, still offers the linked one, and goes back to it', () => {
    let s = edit(system(), 'F1', sizing, 'continuousAmps', '75');
    expect(inputs(s, 'F1').data).toMatchObject({ continuousAmps: '75', noncontinuousAmps: '0' });
    expect(inputs(s, 'F1').links.continuousAmps.value).toBe('50');
    s = edit(s, 'F1', sizing, 'continuousAmps');
    expect(inputs(s, 'F1').own).toEqual([]);
    expect(inputs(s, 'F1').data.continuousAmps).toBe('50');
  });
  it('editing something else does not freeze the linked values', () => {
    const s = edit(system(), 'F1', sizing, 'lengthFt', '200').map(x => x.id === 'Lights' ? { ...x, data: { ...x.data, va: '12000' } } : x);
    expect(inputs(s, 'F1').data).toMatchObject({ lengthFt: '200', continuousAmps: '100' });
    expect(inputs(s, 'F1', scc).data.lengthFt).toBe('200');
  });
  it('clearing the box leaves it empty instead of snapping back', () => {
    expect(inputs(edit(system(), 'F1', scc, 'upstreamIsc', ''), 'F1', scc).data.upstreamIsc).toBe('');
  });
  it('a typed load on a downstream feeder counts upstream in place of what is below it', () => {
    let s = [n('Utility', null, 'utility'), n('Main', 'Utility', 'feeder'), n('DP', 'Main', 'panel'), n('Sub', 'DP', 'feeder'), n('L', 'Sub', 'load', { va: '99999', tap: 'ABC' })];
    s = edit(edit(s, 'Sub', sizing, 'continuousAmps', '30'), 'Sub', sizing, 'noncontinuousAmps', '0');
    expect(inputs(s, 'Main').data).toMatchObject({ continuousAmps: '30', noncontinuousAmps: '0' });
  });
});

describe('projects saved before links existed', () => {
  const old = { conductor: { continuousAmps: '80', noncontinuousAmps: '0', nominalVoltage: '480', lengthFt: '150' }, scc: { upstreamIsc: '20000', lineToLineVoltage: '480', conductorConstantC: '4774', lengthFt: '100', parallelSets: '1' } };
  const s = system().map(x => x.id === 'F1' ? { ...x, data: old } : x);
  it('keep every saved value, and offer the system one', () => {
    expect(inputs(s, 'F1').data).toMatchObject(old.conductor);
    expect(inputs(s, 'F1', scc).data).toMatchObject(old.scc);
    expect(inputs(s, 'F1').links.nominalVoltage.value).toBe('208');
  });
  it('still keep them after an unrelated edit', () => {
    expect(inputs(edit(s, 'F1', scc, 'conductorConstantC', '5000'), 'F1', scc).data).toMatchObject({ upstreamIsc: '20000', lengthFt: '100' });
  });
});

describe('single-phase feeders', () => {
  const s = (panelConfig: string): OneLineNode[] => [n('Utility', null, 'utility'), n('F', 'Utility', 'feeder', { conductor: { phase: '1ph', lengthFt: '50', nominalVoltage: '240', own: ['nominalVoltage'] } }), n('P', 'F', 'panel', { balance: { phaseConfig: panelConfig } }), n('L', 'P', 'load', { va: '2400', tap: 'A' })];
  it('a 120/240 V panel puts a line-to-neutral load at 120 V', () => {
    expect(inputs(s('1ph_3w'), 'F').data.noncontinuousAmps).toBe('20');
  });
  it('refuses a 3-phase panel, and asks for the voltage instead of guessing it', () => {
    expect(inputs(s('3ph_4w'), 'F').links.continuousAmps.problem).toMatch(/single-phase/);
    const blank = s('1ph_3w').map(x => x.id === 'F' ? { ...x, data: { conductor: { phase: '1ph', own: [] } } } : x);
    expect(inputs(blank, 'F').data.nominalVoltage).toBe('');
  });
});
