/**
 * Config-driven mapping of one-line node type -> calculator sub-tool(s).
 * Each sub-tool describes its own form fields, default data, the kernel
 * calc function it runs, and how to summarize the result for the result
 * card. This keeps the node detail pane generic (one form renderer, one
 * result renderer) instead of hand-duplicating JSX per node type.
 */
import { calcLoad } from '../../src/core/calc/loadCalc';
import { sizeConductor } from '../../src/core/calc/conductorSizing';
import { sizeTransformer, calcDownstreamScc, checkInterruptingRating } from '../../src/core/calc/transformer';
import { calcMotorStarting } from '../../src/core/calc/motorStarting';
import { calcPanelBalance, PanelCircuit, PanelPhaseTap } from '../../src/core/calc/panelBalance';
import { calcFeederVoltageDropVariance, calcPanelBalanceVariance, VarianceResult } from '../../src/core/calc/fieldVariance';
import { lookupMotorFlc, MotorVoltage } from '../../src/core/tables/table430';
import type { CalcResult, Assumption } from '../../src/core/domain/trace';
import { ENGINE_VERSION } from '../../src/core/domain/trace';
import type { NodeType, OneLineNode } from '../../src/core/domain/node';
import type { FieldCheck } from '../../src/core/domain/fieldCheck';
import { conductorSizeLabel, conductorSizeUnit, type TempRating } from '../../src/core/tables/table310_16';
import { motorVoltages, tempRatings, materials, occupancies, raceways, parseRaceway } from './constants';
import { InputValidationError, hasNonFiniteNumber } from './errorPresentation';
import { linkedInputs } from './links';

export type FieldType = 'number' | 'text' | 'select' | 'checkbox';
export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  suffix?: string;
  options?: { value: string; label: string }[];
  showIf?: (data: Record<string, any>) => boolean;
  span2?: boolean;
  /** A blank value is fine (not required before the calc runs) — for genuinely optional nameplate/as-built data this app doesn't otherwise fabricate, e.g. an as-installed breaker rating. */
  optional?: boolean;
}

export interface RunContext {
  node: OneLineNode;
  parent: OneLineNode | null;
  children: OneLineNode[];
}

export interface FieldMeasurementFieldDef {
  key: string;
  label: string;
  suffix?: string;
  /** Same convention as FieldDef.showIf, evaluated against the sub-tool's current (design) data — e.g. hides the C-leg current field for a 1ph_3w panel. */
  showIf?: (data: Record<string, any>) => boolean;
}

/**
 * Marks a sub-tool as field-checkable: the Field view lets someone standing
 * at the node record what they actually measured (`fields`), then compares
 * it against the design result (`computeVariance`, given the live design
 * CalcResult, the stored FieldCheck, and the sub-tool's current data —
 * everything a variance function needs, never re-fetched by it).
 */
export interface FieldCheckConfig {
  fields: FieldMeasurementFieldDef[];
  computeVariance: (design: CalcResult<any>, fieldCheck: FieldCheck | null | undefined, subData: Record<string, any>) => CalcResult<VarianceResult>;
}

export interface BomRow {
  label: string;
  value: string;
}

export interface SubTool {
  id: string;
  label: string;
  reference?: string;
  blurb: string;
  defaultData: Record<string, any>;
  fields: FieldDef[];
  /** True for sub-tools with bespoke (non-field-driven) forms, rendered specially by the UI. */
  custom?: boolean;
  run: (data: Record<string, any>, ctx: RunContext) => CalcResult<any>;
  metric: (result: any) => { value: string; unit: string; label: string; danger?: boolean };
  rows: (result: any) => { label: string; value: string }[];
  /** Present only for sub-tools a field engineer can practically re-measure and compare (see FieldCheckConfig). */
  fieldCheck?: FieldCheckConfig;
  /**
   * Declares this sub-tool as the one that represents its node type on the
   * project-wide Schedule (bill of materials) rollup — a short,
   * type-appropriate spec summary (e.g. a transformer's kVA/voltage, a
   * feeder's chosen size/OCPD). Only one sub-tool per node type should
   * declare this. `result` is null when this sub-tool can't currently
   * calculate (e.g. a blank input), so implementations must check for the
   * specific fields they expect rather than assuming shape.
   */
  bomRow?: (ctx: { data: Record<string, any>; result: any }) => BomRow[];
}

/**
 * A sub-tool's inputs for a node: its defaults overlaid with whatever the user
 * saved. A node the user never edited has empty `data` but its form SHOWS the
 * defaults, so anything reading a node (its parent panel included) must go
 * through this, or it will disagree with what is on screen. Feeders and motors
 * also have inputs linked to the system: read those through `linkedInputs`.
 */
export function subToolData(node: OneLineNode, tool: SubTool): Record<string, any> {
  const raw = node.data as Record<string, any> | undefined;
  const saved = NODE_TOOLS[node.type].length > 1 ? raw?.[tool.id] : raw;
  return { ...tool.defaultData, ...(saved ?? {}) };
}

/** Runs a sub-tool on a node's current inputs. Throws a user-presentable error if it can't calculate. */
export function runSubTool(tool: SubTool, node: OneLineNode, nodes: OneLineNode[]): CalcResult<any> {
  const { data, load } = linkedInputs(node, tool, nodes);
  if (!tool.custom) {
    const missing = firstInvalidNumericField(tool.fields, data);
    if (missing) throw new InputValidationError(`Enter a value for "${missing}" to calculate.`);
  }
  const out = tool.run(data, {
    node, parent: nodes.find(n => n.id === node.parentId) ?? null, children: nodes.filter(n => n.parentId === node.id),
  });
  if (hasNonFiniteNumber(out.result)) {
    throw new InputValidationError('One of the values above cannot be zero. Check the voltage and length.');
  }
  return load ? { ...out, trace: [...load.trace, ...out.trace], assumptions: [...load.assumptions, ...out.assumptions], warnings: [...out.warnings, ...load.warnings] } : out;
}

/** The circuits on a panel: linked Load and Motor children, then manual rows. Used by the calc, the on-screen table and every export, so they can't drift apart. */
export function panelCircuits(children: OneLineNode[], manualCircuits: PanelCircuit[] = []): PanelCircuit[] {
  const loads = children.filter(c => c.type === 'load').map((c): PanelCircuit => {
    const d = subToolData(c, loadBranchTool);
    if (d.va === '' || d.va === null || !Number.isFinite(+d.va)) throw new InputValidationError(`Enter a VA for "${c.name}". The panel totals need it.`);
    return { name: c.name, va: +d.va, tap: d.tap as PanelPhaseTap, breakerA: d.breakerA ? +d.breakerA : undefined };
  });
  // Motors are 3-phase everywhere in this UI, so they always span all three
  // legs rather than taking a user-chosen tap — see motorChildVa.
  const motors = children.filter(c => c.type === 'motor').map((c): PanelCircuit => ({ name: c.name, va: motorChildVa(c), tap: 'ABC' }));
  return [...loads, ...motors, ...manualCircuits];
}

/** Wraps plain entered/derived values into a CalcResult so every node type — even ones with no real "calculation" — shares the same audit-trail UI. */
export function wrapAsResult(entries: { label: string; value: number | string; unit?: string }[], result: Record<string, any>, note: string): CalcResult<any> {
  return {
    engineVersion: ENGINE_VERSION,
    trace: entries.map(e => ({ step: e.label, resultValue: e.value, resultUnit: e.unit })),
    result,
    warnings: [],
    assumptions: [{ kind: 'user_override', text: note } as Assumption],
    codeRefs: [],
  };
}

/**
 * Checks every currently-visible numeric field has a value that parses to a
 * finite number before the calc even runs. Blank numeric inputs coerce to 0
 * via `+value` (not NaN), which would otherwise silently compute a
 * misleading "valid" result (e.g. "0.00% voltage drop") instead of telling
 * the user a field needs a value. Returns the label of the first field that
 * fails, or null if everything visible is fine.
 */
export function firstInvalidNumericField(fields: FieldDef[], data: Record<string, any>): string | null {
  for (const f of fields) {
    if (f.type !== 'number' || f.optional) continue;
    if (f.showIf && !f.showIf(data)) continue;
    const raw = data[f.key];
    if (raw === undefined || raw === null || raw === '' || !Number.isFinite(+raw)) {
      return f.label;
    }
  }
  return null;
}

/**
 * A 3-phase motor node's steady-state VA, for panel phase-balance purposes
 * (uses running FLC from NEC Table 430.250 — the connected-load current, not
 * locked-rotor/starting current, which is transient and not what a panel
 * schedule's phase balance is meant to reflect). Every motor tool in this
 * UI is hardcoded 3-phase (see motorTool's `run`), so this mirrors that.
 * Throws (does not fabricate) if the motor's HP/voltage combo isn't in the
 * verified Table 430.250 subset — same as every other table lookup here.
 */
export function motorChildVa(node: OneLineNode): number {
  const d = subToolData(node, motorTool);
  const voltage = +d.voltage as MotorVoltage;
  const flc = lookupMotorFlc(d.hp, voltage);
  return Math.sqrt(3) * voltage * flc;
}

/**
 * Fault current available from a node to whatever it feeds, and which node it
 * comes from. Panels pass on what reaches them. Calculated from current
 * inputs, never read from a saved `.result`: that may be out of date, come
 * from an older engine with a formula bug, or belong to the feeder's other
 * tab. Undefined if it can't be calculated yet.
 */
export function resolveFaultCurrent(node: OneLineNode, nodes: OneLineNode[]): { amps: number; from: string } | undefined {
  if (node.type === 'panel') {
    const parent = nodes.find(n => n.id === node.parentId);
    return parent && resolveFaultCurrent(parent, nodes);
  }
  const tool = node.type === 'utility' ? utilityTool : node.type === 'transformer' ? transformerTool : node.type === 'feeder' ? feederSccTool : null;
  if (!tool) return undefined;
  try {
    const r = runSubTool(tool, node, nodes).result;
    return { amps: r.availableFaultCurrentA ?? r.secondaryAvailableFaultCurrent ?? r.downstreamIscWithMotorContribution ?? r.downstreamIsc, from: node.name };
  } catch {
    return undefined;
  }
}

export const lraSourceLabel: Record<string, string> = { nameplate: 'nameplate', code_letter: 'code letter', design_letter_rule_of_thumb: 'estimate' };

const utilityTool: SubTool = {
  id: 'source', label: 'Source', blurb: 'Voltage and fault current where the system starts.',
  defaultData: { sourceVoltage: '480', availableFaultCurrentA: '25000' },
  fields: [
    { key: 'sourceVoltage', label: 'Source voltage', type: 'number', suffix: 'V' },
    { key: 'availableFaultCurrentA', label: 'Available fault current', type: 'number', suffix: 'A' },
  ],
  run: (data) => wrapAsResult(
    [{ label: 'Source voltage', value: +data.sourceVoltage, unit: 'V' }, { label: 'Available fault current', value: +data.availableFaultCurrentA, unit: 'A' }],
    { sourceVoltage: +data.sourceVoltage, availableFaultCurrentA: +data.availableFaultCurrentA },
    'Utility source parameters as entered, not derived from a utility fault-duty study. Confirm with the serving utility before final design; everything downstream uses this value.',
  ),
  metric: (r) => ({ value: r.availableFaultCurrentA.toLocaleString(), unit: 'A', label: 'available fault current' }),
  rows: (r) => [{ label: 'Source voltage', value: `${r.sourceVoltage} V` }],
  bomRow: ({ result }) => [
    { label: 'Voltage', value: typeof result?.sourceVoltage === 'number' ? `${result.sourceVoltage} V` : 'not yet calculated' },
    { label: 'Available fault current', value: typeof result?.availableFaultCurrentA === 'number' ? `${result.availableFaultCurrentA.toLocaleString()} A` : 'not yet calculated' },
  ],
};

const transformerTool: SubTool = {
  id: 'transformer', label: 'Transformer sizing', reference: 'Infinite-bus method', blurb: 'Full-load amps and fault current at the secondary.',
  defaultData: { kva: '1000', primaryVoltage: '13800', secondaryVoltage: '480', phase: '3ph', percentZ: '5.75' },
  fields: [
    { key: 'kva', label: 'Rating', type: 'number', suffix: 'kVA' },
    { key: 'phase', label: 'System', type: 'select', options: [{ value: '3ph', label: '3-phase' }, { value: '1ph', label: 'Single-phase' }] },
    { key: 'primaryVoltage', label: 'Primary voltage', type: 'number', suffix: 'V' },
    { key: 'secondaryVoltage', label: 'Secondary voltage', type: 'number', suffix: 'V' },
    { key: 'percentZ', label: 'Impedance (%Z)', type: 'number', suffix: '%' },
  ],
  run: (data) => sizeTransformer({ kva: +data.kva, primaryVoltage: +data.primaryVoltage, secondaryVoltage: +data.secondaryVoltage, phase: data.phase, percentZ: +data.percentZ }),
  metric: (r) => ({ value: r.secondaryAvailableFaultCurrent.toFixed(0), unit: 'A', label: 'secondary available fault current' }),
  rows: (r) => [{ label: 'Primary FLA', value: `${r.primaryFla.toFixed(2)} A` }, { label: 'Secondary FLA', value: `${r.secondaryFla.toFixed(1)} A` }],
  // kVA/voltage are the transformer's entered nameplate spec — not part of
  // TransformerSizingResult (which only carries computed FLA/fault-current
  // values) — so this reads the node's persisted input data instead.
  bomRow: ({ data }) => [
    { label: 'Rating', value: `${data.kva} kVA` },
    { label: 'Voltage', value: `${data.primaryVoltage}/${data.secondaryVoltage} V` },
  ],
};

const panelLoadTool: SubTool = {
  id: 'load', label: 'Load', reference: 'NEC 120.14, 120.42, Table 430.250', blurb: "Lighting, receptacles, equipment and one motor on this panel.",
  defaultData: { occupancy: 'office', areaFt2: '2000', receptacleYokeCount: '40', miscVa: '10000', includeMotor: false, motorHp: '3', motorVoltage: '208' },
  fields: [
    { key: 'occupancy', label: 'Occupancy (120.42(A))', type: 'select', options: occupancies },
    { key: 'areaFt2', label: 'Floor area', type: 'number', suffix: 'ft²' },
    { key: 'receptacleYokeCount', label: 'Receptacle yokes', type: 'number' },
    { key: 'miscVa', label: 'Misc. equipment load', type: 'number', suffix: 'VA' },
    { key: 'includeMotor', label: 'Include one motor (3-phase FLC, Table 430.250)', type: 'checkbox', span2: true },
    { key: 'motorHp', label: 'Motor HP', type: 'number', showIf: (d) => d.includeMotor },
    { key: 'motorVoltage', label: 'Motor voltage', type: 'select', options: motorVoltages.map(v => ({ value: v, label: `${v}V` })), showIf: (d) => d.includeMotor },
  ],
  run: (data) => calcLoad({
    occupancy: data.occupancy, areaFt2: +data.areaFt2, receptacleYokeCount: +data.receptacleYokeCount, miscVa: +data.miscVa,
    motors: data.includeMotor ? [{ hp: data.motorHp, voltage: +data.motorVoltage as MotorVoltage, phase: 3 }] : [],
  }),
  metric: (r) => ({ value: (r.connectedVa / 1000).toFixed(2), unit: 'kVA', label: 'connected load' }),
  rows: (r) => [{ label: 'Lighting', value: `${r.lightingVa.toFixed(0)} VA` }, { label: 'Receptacles', value: `${r.receptacleVa.toFixed(0)} VA` }, { label: 'Misc.', value: `${r.miscVa.toFixed(0)} VA` }, { label: 'Motor', value: `${r.motorVa.toFixed(0)} VA` }, { label: 'After demand factors', value: `${(r.demandVa / 1000).toFixed(2)} kVA` }],
};

const panelBalanceTool: SubTool = {
  id: 'balance', label: 'Phase balance', blurb: 'Load on each phase, added up from the circuits below this panel.',
  defaultData: { phaseConfig: '3ph_4w', manualCircuits: [] as PanelCircuit[], voltage: '', mainRatingA: '' },
  fields: [],
  custom: true,
  run: (data, ctx) => {
    return calcPanelBalance({ phaseConfig: data.phaseConfig, circuits: panelCircuits(ctx.children, data.manualCircuits) });
  },
  metric: (r) => ({ value: r.imbalancePct.toFixed(1), unit: '%', label: 'phase imbalance', danger: r.imbalancePct > 20 }),
  rows: (r) => [{ label: 'Phase A', value: `${r.phaseVa.A.toFixed(0)} VA` }, { label: 'Phase B', value: `${r.phaseVa.B.toFixed(0)} VA` }, { label: 'Phase C', value: `${r.phaseVa.C.toFixed(0)} VA` }],
  bomRow: ({ data, result }) => [
    { label: 'Configuration', value: data.phaseConfig === '1ph_3w' ? '1-phase, 3-wire' : '3-phase, 4-wire' },
    { label: 'Phase imbalance', value: typeof result?.imbalancePct === 'number' ? `${result.imbalancePct.toFixed(1)}%` : 'not yet calculated' },
  ],
  fieldCheck: {
    fields: [
      { key: 'currentA', label: 'Measured current, phase A', suffix: 'A' },
      { key: 'currentB', label: 'Measured current, phase B', suffix: 'A' },
      { key: 'currentC', label: 'Measured current, phase C', suffix: 'A', showIf: (d) => d.phaseConfig !== '1ph_3w' },
    ],
    computeVariance: (design, fieldCheck, subData) => calcPanelBalanceVariance(design, subData.phaseConfig, fieldCheck),
  },
};

const feederConductorTool: SubTool = {
  id: 'conductor', label: 'Conductor sizing', reference: 'NEC 310.15, 310.16, 250.122', blurb: 'Wire, breaker and ground size for this feeder.',
  defaultData: { applyDemand: true, material: 'Cu', insulationRatedTemp: '90', terminationTempRating: '75', ambientTempC: '30', cccCount: '3', targetPctVd: '3', phase: '3ph', lengthFt: '', conduitMagnetic: 'false', powerFactor: '0.9', conductorOperatingTempC: '75', parallelSets: '1' },
  fields: [
    { key: 'continuousAmps', label: 'Continuous load', type: 'number', suffix: 'A' },
    { key: 'noncontinuousAmps', label: 'Noncontinuous load', type: 'number', suffix: 'A' },
    { key: 'applyDemand', label: 'Apply NEC demand factors to the loads below', type: 'checkbox', span2: true },
    { key: 'material', label: 'Conductor material', type: 'select', options: materials },
    { key: 'insulationRatedTemp', label: 'Insulation rating', type: 'select', options: tempRatings.map(t => ({ value: t, label: `${t}°C` })) },
    { key: 'terminationTempRating', label: 'Termination rating (110.14(C))', type: 'select', options: tempRatings.map(t => ({ value: t, label: `${t}°C` })) },
    { key: 'ambientTempC', label: 'Ambient temp.', type: 'number', suffix: '°C' },
    { key: 'cccCount', label: 'Current-carrying conductors', type: 'number' },
    { key: 'phase', label: 'System', type: 'select', options: [{ value: '3ph', label: '3-phase' }, { value: '1ph', label: 'Single-phase' }] },
    { key: 'lengthFt', label: 'One-way length', type: 'number', suffix: 'ft' },
    { key: 'conduitMagnetic', label: 'Raceway', type: 'select', options: raceways },
    { key: 'powerFactor', label: 'Power factor', type: 'number' },
    { key: 'nominalVoltage', label: 'Nominal voltage', type: 'number', suffix: 'V' },
    { key: 'targetPctVd', label: 'Target voltage drop', type: 'number', suffix: '%' },
    { key: 'conductorOperatingTempC', label: 'Operating temp.', type: 'number', suffix: '°C' },
    { key: 'parallelSets', label: 'Parallel sets', type: 'number' },
  ],
  run: (data) => sizeConductor({
    continuousAmps: +data.continuousAmps, noncontinuousAmps: +data.noncontinuousAmps, material: data.material,
    insulationRatedTemp: +data.insulationRatedTemp as TempRating, terminationTempRating: +data.terminationTempRating as TempRating,
    ambientTempC: +data.ambientTempC, cccCount: +data.cccCount, targetPctVd: +data.targetPctVd, phase: data.phase,
    lengthFt: +data.lengthFt, conduitMagnetic: parseRaceway(data.conduitMagnetic), powerFactor: +data.powerFactor,
    nominalVoltage: +data.nominalVoltage, conductorOperatingTempC: +data.conductorOperatingTempC, parallelSets: +data.parallelSets,
  }),
  metric: (r) => ({ value: r.chosenSize, unit: conductorSizeUnit(r.chosenSize), label: 'wire size' }),
  rows: (r) => [{ label: 'Design current', value: `${r.designCurrent.toFixed(1)} A` }, { label: 'Ampacity (per set)', value: `${r.finalAmpacity.toFixed(1)} A` }, { label: 'Voltage drop', value: `${r.pctVdExact.toFixed(2)}%` }, { label: 'Ground (EGC)', value: conductorSizeLabel(r.egcSize) }, { label: 'Breaker (OCPD)', value: `${r.ocpdSize} A` }],
  bomRow: ({ result }) => [
    { label: 'Conductor size', value: typeof result?.chosenSize === 'string' ? conductorSizeLabel(result.chosenSize) : 'not yet calculated' },
    { label: 'OCPD', value: typeof result?.ocpdSize === 'number' ? `${result.ocpdSize} A` : 'not yet calculated' },
  ],
  fieldCheck: {
    fields: [{ key: 'pctVd', label: 'Measured voltage drop', suffix: '%' }],
    computeVariance: (design, fieldCheck) => calcFeederVoltageDropVariance(design, fieldCheck),
  },
};

const feederSccTool: SubTool = {
  id: 'scc', label: 'Fault current', reference: 'Point-to-point method (Eaton/Bussmann)', blurb: 'Fault current at the far end of this feeder.',
  defaultData: { conductorConstantC: '', includeMotorContribution: false, totalMotorFla: '0', deviceInterruptingRating: '' },
  fields: [
    { key: 'upstreamIsc', label: 'Upstream available fault current', type: 'number', suffix: 'A' },
    { key: 'lineToLineVoltage', label: 'System voltage (line-to-line)', type: 'number', suffix: 'V' },
    { key: 'conductorConstantC', label: 'C value (from Bussmann or similar tables)', type: 'number' },
    { key: 'lengthFt', label: 'One-way length', type: 'number', suffix: 'ft' },
    { key: 'parallelSets', label: 'Parallel sets', type: 'number' },
    { key: 'includeMotorContribution', label: 'Add motor contribution (4 × FLA estimate)', type: 'checkbox', span2: true },
    { key: 'totalMotorFla', label: 'Total downstream motor FLA', type: 'number', suffix: 'A', showIf: (d) => d.includeMotorContribution },
    { key: 'deviceInterruptingRating', label: 'Device interrupting rating (optional)', type: 'number', suffix: 'A', optional: true },
  ],
  run: (data) => {
    if (!data.conductorConstantC) {
      throw new Error('Enter the C value for this wire. You can find it in the Bussmann or IEEE point-to-point tables.');
    }
    const out = calcDownstreamScc({
      upstreamIsc: +data.upstreamIsc, lengthFt: +data.lengthFt, lineToLineVoltage: +data.lineToLineVoltage,
      conductorConstantC: +data.conductorConstantC, parallelSets: +data.parallelSets,
      includeMotorContribution: data.includeMotorContribution ? { totalMotorFla: +data.totalMotorFla } : undefined,
    });
    if (data.deviceInterruptingRating) {
      const isc = out.result.downstreamIscWithMotorContribution ?? out.result.downstreamIsc;
      out.warnings.push(...checkInterruptingRating(isc, +data.deviceInterruptingRating));
    } else {
      out.warnings.push({ level: 'info', message: 'No device interrupting rating was entered, so its adequacy has NOT been checked.' });
    }
    return out;
  },
  metric: (r) => ({ value: (r.downstreamIscWithMotorContribution ?? r.downstreamIsc).toFixed(0), unit: 'A', label: 'downstream available fault current' }),
  rows: (r) => [{ label: 'f-factor', value: r.f.toFixed(4) }, { label: 'M multiplier', value: r.m.toFixed(4) }],
};

const motorTool: SubTool = {
  id: 'motor', label: 'Motor starting', reference: 'NEC Table 430.250, NEMA MG 1', blurb: 'Starting current, and voltage dip at the motor and upstream.',
  defaultData: { hp: '50', voltage: '460', lraSource: 'design_letter', nameplateLra: '', nemaDesignLetter: 'B', startingMethod: 'DOL', currentLimitMultipleOfFlc: '4', feederMaterial: 'Cu', feederSize: '1/0', lengthFt: '100', conduitMagnetic: 'true', conductorOperatingTempC: '75', parallelSets: '1' },
  fields: [
    { key: 'hp', label: 'Motor HP', type: 'number' },
    { key: 'voltage', label: 'System voltage', type: 'select', options: motorVoltages.map(v => ({ value: v, label: `${v}V, 3-phase` })) },
    { key: 'lraSource', label: 'LRA source', type: 'select', options: [{ value: 'design_letter', label: 'Estimate from NEMA design letter' }, { value: 'nameplate', label: 'Manufacturer nameplate' }] },
    { key: 'nameplateLra', label: 'Nameplate LRA', type: 'number', suffix: 'A', showIf: (d) => d.lraSource === 'nameplate' },
    { key: 'nemaDesignLetter', label: 'NEMA design letter', type: 'select', options: [{ value: 'B', label: 'B (~6-7x FLC)' }, { value: 'C', label: 'C (~4.5-5x FLC)' }, { value: 'D', label: 'D (~6-8x FLC)' }], showIf: (d) => d.lraSource !== 'nameplate' },
    { key: 'startingMethod', label: 'Starting method', type: 'select', options: [{ value: 'DOL', label: 'Across-the-line (DOL)' }, { value: 'star_delta', label: 'Star-delta' }, { value: 'soft_start', label: 'Soft starter' }, { value: 'VFD', label: 'VFD' }] },
    { key: 'currentLimitMultipleOfFlc', label: 'Current limit setpoint', type: 'number', suffix: '× FLC', showIf: (d) => d.startingMethod === 'soft_start' || d.startingMethod === 'VFD' },
    { key: 'sourceAvailableFaultCurrentA', label: 'Source available fault current', type: 'number', suffix: 'A' },
    { key: 'feederMaterial', label: 'Feeder material', type: 'select', options: materials },
    { key: 'feederSize', label: 'Feeder size', type: 'select', options: ['12', '10', '8', '6', '4', '2', '1/0', '4/0', '250', '500'].map(s => ({ value: s, label: s })) },
    { key: 'lengthFt', label: 'Feeder length', type: 'number', suffix: 'ft' },
    { key: 'conduitMagnetic', label: 'Raceway', type: 'select', options: raceways },
    { key: 'conductorOperatingTempC', label: 'Operating temp.', type: 'number', suffix: '°C' },
    { key: 'parallelSets', label: 'Parallel sets', type: 'number' },
  ],
  run: (data) => calcMotorStarting({
    hp: data.hp, voltage: +data.voltage as MotorVoltage, phase: 3,
    nameplateLra: data.lraSource === 'nameplate' ? +data.nameplateLra : undefined,
    nemaDesignLetter: data.lraSource === 'nameplate' ? undefined : data.nemaDesignLetter,
    startingMethod: data.startingMethod,
    currentLimitMultipleOfFlc: data.startingMethod === 'soft_start' || data.startingMethod === 'VFD' ? +data.currentLimitMultipleOfFlc : undefined,
    sourceAvailableFaultCurrentA: +data.sourceAvailableFaultCurrentA,
    feeder: { size: data.feederSize, material: data.feederMaterial, lengthFt: +data.lengthFt, conduitMagnetic: parseRaceway(data.conduitMagnetic), conductorOperatingTempC: +data.conductorOperatingTempC, parallelSets: +data.parallelSets },
  }),
  metric: (r) => ({ value: r.terminalVoltageDipPct.toFixed(2), unit: '%', label: 'terminal starting dip', danger: r.terminalVoltageDipPct > 15 }),
  rows: (r) => [{ label: 'FLC', value: `${r.flc.toFixed(1)} A` }, { label: `LRA (${lraSourceLabel[r.lraSource] ?? r.lraSource})`, value: `${r.lra.toFixed(1)} A` }, { label: 'Actual starting current', value: `${r.actualStartingCurrent.toFixed(1)} A` }, { label: 'Bus dip', value: `${r.busVoltageDipPct.toFixed(2)}%` }],
  // HP/voltage are the motor's entered nameplate spec — MotorStartingResult
  // doesn't echo them back (only computed FLC/LRA/dip values), so this
  // reads the node's persisted input data instead.
  bomRow: ({ data }) => [{ label: 'Rating', value: `${data.hp} HP, ${data.voltage} V` }],
};

/** What the NEC lets a feeder count at less than 100%. */
const loadKinds = [
  { value: '', label: 'None, counts in full' },
  { value: 'receptacle', label: 'General-use receptacles (120.47)' },
  { value: 'warehouse_lighting', label: 'Warehouse general lighting (120.45)' },
  { value: 'kitchen', label: 'Commercial kitchen equipment, one unit (120.56)' },
];

const loadBranchTool: SubTool = {
  id: 'branch', label: 'Branch circuit', blurb: "Load and phase for this circuit. The panel above picks these up.",
  defaultData: { va: '1500', tap: 'A', demand: '', continuous: false, breakerA: '' },
  fields: [
    { key: 'va', label: 'Load', type: 'number', suffix: 'VA' },
    { key: 'tap', label: 'Phase tap', type: 'select', options: ['A', 'B', 'C', 'AB', 'BC', 'CA', 'ABC'].map(t => ({ value: t, label: t })) },
    { key: 'demand', label: 'Demand factor', type: 'select', span2: true, options: loadKinds },
    { key: 'continuous', label: 'Continuous load (3+ hours)', type: 'checkbox', span2: true },
    { key: 'breakerA', label: 'Installed breaker (optional)', type: 'number', suffix: 'A', optional: true },
  ],
  run: (data) => wrapAsResult(
    [{ label: 'Branch load', value: +data.va, unit: 'VA' }, { label: 'Phase tap', value: data.tap }],
    { va: +data.va, tap: data.tap, continuous: !!data.continuous, breakerA: data.breakerA ? +data.breakerA : undefined },
    'Load as entered. If it is continuous, apply 125% when sizing the wire and breaker (210.19(A)(1), 215.4(A)(1)).',
  ),
  metric: (r) => ({ value: r.va.toFixed(0), unit: 'VA', label: 'branch load' }),
  rows: (r) => [{ label: 'Phase tap', value: r.tap }, { label: 'Continuous', value: r.continuous ? 'Yes' : 'No' }, { label: 'Breaker/OCPD', value: r.breakerA ? `${r.breakerA} A` : 'not entered' }],
  bomRow: ({ result }) => [{ label: 'Load', value: typeof result?.va === 'number' ? `${result.va.toFixed(0)} VA` : 'not yet calculated' }],
};

export const NODE_TOOLS: Record<NodeType, SubTool[]> = {
  utility: [utilityTool],
  transformer: [transformerTool],
  panel: [panelLoadTool, panelBalanceTool],
  feeder: [feederConductorTool, feederSccTool],
  motor: [motorTool],
  load: [loadBranchTool],
};

/**
 * The Schedule (bill of materials) row for a given sub-tool list + a node's
 * persisted data/result — split out from `bomRowsForNode` so it's testable
 * against a hand-built tool list (e.g. one with no `bomRow`-declaring
 * sub-tool at all) without needing a real NodeType/NODE_TOOLS entry.
 */
export function bomRowFromTools(tools: SubTool[], rawData: Record<string, unknown> | undefined, result: unknown): BomRow[] {
  const target = tools.find(t => t.bomRow);
  if (!target) return [];
  const isNamespaced = tools.length > 1;
  const scoped = isNamespaced ? (rawData as any)?.[target.id] : rawData;
  const data = { ...target.defaultData, ...(scoped ?? {}) };
  try {
    return target.bomRow!({ data, result });
  } catch {
    // A bomRow implementation should already tolerate a null/mismatched
    // result, but a malformed legacy node's data shouldn't take down the
    // whole Schedule view.
    return [];
  }
}

/** A node's Schedule (bill of materials) row for a given result. Returns `[]` for a node type with no `bomRow`-declaring sub-tool. */
export function bomRowsForNode(node: OneLineNode): BomRow[] {
  return bomRowFromTools(NODE_TOOLS[node.type], node.data as any, node.result);
}

/** A node's Schedule row, calculated from current inputs so it can't show an outdated size or imbalance. */
export function liveBomRows(node: OneLineNode, nodes: OneLineNode[]): BomRow[] {
  const tool = NODE_TOOLS[node.type].find(t => t.bomRow);
  let result: any = null;
  try { if (tool) result = runSubTool(tool, node, nodes).result; } catch { /* shown as "not yet calculated" */ }
  return bomRowsForNode({ ...node, result });
}
