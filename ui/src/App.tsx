import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown, ChevronRight, FileDown, Moon, Pencil, Plus, Sun, Trash2, Upload, X,
} from 'lucide-react';
import { calcVoltageDrop } from '../../src/core/calc/voltageDrop';
import { calcConduitFill } from '../../src/core/calc/conduitFill';
import { sizeConductor } from '../../src/core/calc/conductorSizing';
import { calcLoad } from '../../src/core/calc/loadCalc';
import { sizeTransformer } from '../../src/core/calc/transformer';
import { calcPfCorrection } from '../../src/core/calc/pfCorrection';
import { calcMotorStarting } from '../../src/core/calc/motorStarting';
import type { CalcResult, CalcWarning } from '../../src/core/domain/trace';
import { listProjects, createProject, renameProject, deleteProject, getActiveProjectId, setActiveProjectId, updateProjectBranding, type Project, type ProjectBranding } from '../../src/core/persistence/projectStore';
import { ALLOWED_CHILDREN, NODE_TYPE_LABEL, type NodeType, type OneLineNode } from '../../src/core/domain/node';
import { listNodesForProject, createNode, updateNodeData, updateNodeResult, renameNode as renameNodeStore, deleteNode as deleteNodeStore } from '../../src/core/persistence/nodeStore';
import { exportProjectBackup, importProjectBackup } from '../../src/core/persistence/projectBackup';
import { conductorSizeLabel, conductorSizeUnit } from '../../src/core/tables/table310_16';
import { editInput, linkedInputs, type Link } from './links';
import { NODE_TOOLS, lraSourceLabel, motorChildVa, liveBomRows, panelCircuits, runSubTool, subToolData, type FieldDef, type SubTool } from './nodeTools';
import { resultStatus } from './resultStatus';
import type { PanelCircuit } from '../../src/core/calc/panelBalance';
import { panelScheduleCsv, calcTraceCsv, fieldCheckHistoryCsv, bomCsv, type BomEntry } from '../../src/core/report/csv';
import type { FieldCheckHistoryRow } from '../../src/core/calc/fieldVariance';
import { listFieldChecksForNode } from '../../src/core/persistence/fieldCheckStore';
import { sizes, allSizes, motorVoltages, tempRatings, materials, occupancies, raceways, parseRaceway } from './constants';
import { presentError, fmt, hasNonFiniteNumber, InputValidationError, type PresentedError } from './errorPresentation';
import { Input, Select, downloadBlob, ErrorState, WARNING_STYLE, AuditModal } from './uiKit';
import { FieldView } from './FieldView';
import { NodeSymbol } from './symbols';
import { fieldViewHash, shortNodeRef, parseFieldViewHash, findNodeByShortRef } from './nodeRef';

type Tool = 'voltage' | 'conduit' | 'conductor' | 'load' | 'transformer' | 'pf' | 'motor';
type View = 'workbench' | 'oneline' | 'field' | 'schedule';

const TOOLS: { id: Tool; label: string; reference: string; blurb: string }[] = [
  { id: 'voltage', label: 'Voltage drop', reference: 'NEC Chapter 9, Table 9', blurb: 'Voltage drop for one run of wire.' },
  { id: 'conduit', label: 'Conduit fill', reference: 'NEC Chapter 9, Tables 1, 4 and 5', blurb: 'How full the conduit is, against the NEC limit.' },
  { id: 'conductor', label: 'Conductor sizing', reference: 'NEC 310.15, 310.16, 250.122', blurb: 'Wire, breaker and ground size for a load.' },
  { id: 'load', label: 'Load', reference: 'NEC 120.14, 120.42, Table 430.250', blurb: 'Connected load for lighting, receptacles, equipment and a motor.' },
  { id: 'transformer', label: 'Transformer', reference: 'Infinite-bus method', blurb: 'Full-load amps and fault current at the secondary.' },
  { id: 'pf', label: 'Power factor', reference: 'NEC Article 460', blurb: 'Capacitor size to reach a target power factor.' },
  { id: 'motor', label: 'Motor starting', reference: 'NEC Table 430.250, NEMA MG 1', blurb: 'Starting current and voltage dip.' },
];

const VIEWS: { id: View; label: string; blurb: string }[] = [
  { id: 'oneline', label: 'One-line', blurb: 'Build the system from the utility down. Loads, voltage and fault current carry through.' },
  { id: 'workbench', label: 'Calculators', blurb: 'Quick checks that aren’t part of a project. Nothing here is saved.' },
  { id: 'field', label: 'Field', blurb: 'Record measurements and compare them with the design.' },
  { id: 'schedule', label: 'Schedule', blurb: 'Everything in the project, in one list.' },
];
const PHASE_TAPS = ['A', 'B', 'C', 'AB', 'BC', 'CA', 'ABC'];

const vdDefault = { size: '4', material: 'Cu', ampacityDesignCurrent: '85', lengthFt: '180', phase: '3ph', conduitMagnetic: 'false', powerFactor: '.9', nominalVoltage: '480', conductorOperatingTempC: '75', parallelSets: '1', targetPctVd: '3' };
const fillDefault = { size: '3', count: '6', tradeSize: '1-1/2', isNipple: false };
const condDefault = { continuousAmps: '80', noncontinuousAmps: '0', material: 'Cu', insulationRatedTemp: '90', terminationTempRating: '75', ambientTempC: '30', cccCount: '3', targetPctVd: '3', phase: '3ph', lengthFt: '150', conduitMagnetic: 'false', powerFactor: '0.9', nominalVoltage: '480', conductorOperatingTempC: '75', parallelSets: '1' };
const loadDefault = { occupancy: 'office', areaFt2: '2000', receptacleYokeCount: '40', miscVa: '10000', includeMotor: true, motorHp: '3', motorVoltage: '208' };
const xfmrDefault = { kva: '1000', primaryVoltage: '13800', secondaryVoltage: '480', phase: '3ph', percentZ: '5.75' };
const pfDefault = { kw: '500', existingPf: '0.80', targetPf: '0.95', kvaScAtBus: '15000' };
const motorDefault = { hp: '50', voltage: '460', lraSource: 'design_letter', nameplateLra: '', nemaDesignLetter: 'B', startingMethod: 'DOL', currentLimitMultipleOfFlc: '4', sourceAvailableFaultCurrentA: '25000', feederMaterial: 'Cu', feederSize: '1/0', lengthFt: '100', conduitMagnetic: 'true', conductorOperatingTempC: '75', parallelSets: '1' };

type Theme = 'dark' | 'light';

export function App() {
  // The inline script in index.html already set document.documentElement.dataset.theme
  // before first paint (saved localStorage choice, else OS preference, else dark) —
  // this just reads that back into React state so the toggle button reflects it.
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch { /* localStorage unavailable — theme still applies for this session */ }
    setTheme(next);
  };

  const [view, setView] = useState<View>('oneline');
  const [tool, setTool] = useState<Tool>('voltage');
  const [showAudit, setShowAudit] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [infoPanel, setInfoPanel] = useState<'standards' | 'help' | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectIdState] = useState<string | null>(null);

  useEffect(() => {
    // Guarded against React StrictMode's dev-mode double-invoke: without the
    // `cancelled` checks, two concurrent effect runs can each see zero
    // projects and both call createProject(), producing two "Untitled
    // Project" rows. Each check runs right after the preceding await so the
    // superseded run bails out before its next persistence call, not just
    // before its final setState.
    let cancelled = false;
    (async () => {
      let all = await listProjects();
      if (cancelled) return;
      if (all.length === 0) all = [await createProject('Untitled Project')];
      if (cancelled) return;
      const storedActive = await getActiveProjectId();
      if (cancelled) return;
      const active = (storedActive && all.find(p => p.id === storedActive)) ? storedActive : all[0].id;
      void setActiveProjectId(active);
      setProjects(all);
      setActiveProjectIdState(active);
    })();
    return () => { cancelled = true; };
  }, []);

  const activeProject = projects.find(p => p.id === activeProjectId) ?? null;

  const selectProject = (id: string) => { void setActiveProjectId(id); setActiveProjectIdState(id); };
  const addProject = async (name: string) => {
    const p = await createProject(name || `Project ${projects.length + 1}`);
    setProjects(await listProjects());
    selectProject(p.id);
  };
  const rename = async (id: string, name: string) => { await renameProject(id, name); setProjects(await listProjects()); };
  const updateBranding = async (id: string, branding: ProjectBranding) => { await updateProjectBranding(id, branding); setProjects(await listProjects()); };
  const removeProject = async (id: string) => {
    await deleteProject(id);
    let all = await listProjects();
    if (all.length === 0) all = [await createProject('Untitled Project')];
    setProjects(all);
    if (activeProjectId === id) selectProject(all[0].id);
  };

  // --- One-line node tree state ---
  const [nodes, setNodes] = useState<OneLineNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [subToolId, setSubToolId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [addingUnder, setAddingUnder] = useState<string | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [nodeEditDraft, setNodeEditDraft] = useState('');
  const [fieldSelectedNodeId, setFieldSelectedNodeId] = useState<string | null>(null);

  // Deep link support: a "#field/<shortRef>" hash (see ui/src/nodeRef.ts) —
  // e.g. from a QR code or a link shared with a field engineer — jumps
  // straight to that node's Field view once it's loaded. Re-runs on `nodes`
  // changes so a hash present before the project finishes loading still
  // resolves once it does. It is followed once, then dropped — otherwise
  // every later edit (which also changes `nodes`) would jump back here.
  const [pendingFieldRef, setPendingFieldRef] = useState(() => parseFieldViewHash(window.location.hash));
  useEffect(() => {
    const onHashChange = () => setPendingFieldRef(parseFieldViewHash(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  useEffect(() => {
    const node = pendingFieldRef ? findNodeByShortRef(nodes, pendingFieldRef) : undefined;
    if (!node) return;
    setView('field');
    setFieldSelectedNodeId(node.id);
    setPendingFieldRef(null);
  }, [pendingFieldRef, nodes]);

  // replaceState keeps the address bar matching the screen without firing hashchange.
  const openFieldNode = (id: string) => {
    setFieldSelectedNodeId(id);
    setView('field');
    setPendingFieldRef(null);
    window.history.replaceState(null, '', fieldViewHash(id));
  };
  const goToView = (next: View) => {
    setView(next);
    setPendingFieldRef(null);
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  };

  useEffect(() => {
    if (!activeProjectId) return;
    let cancelled = false;
    (async () => {
      const ns = await listNodesForProject(activeProjectId);
      if (cancelled) return;
      setNodes(ns);
      const root = ns.find(n => n.parentId === null);
      setSelectedNodeId(root ? root.id : (ns[0]?.id ?? null));
      setExpanded(new Set(ns.filter(n => n.parentId === null).map(n => n.id)));
      setSubToolId(null);
    })();
    return () => { cancelled = true; };
  }, [activeProjectId]);

  const selectedNode = nodes.find(n => n.id === selectedNodeId) ?? null;
  const parentNode = selectedNode ? nodes.find(n => n.id === selectedNode.parentId) ?? null : null;
  const childNodes = selectedNode ? nodes.filter(n => n.parentId === selectedNode.id) : [];
  const availableTools: SubTool[] = selectedNode ? NODE_TOOLS[selectedNode.type] : [];
  const activeSubTool: SubTool | null = availableTools.find(t => t.id === subToolId) ?? availableTools[0] ?? null;
  const inputs = selectedNode && activeSubTool ? linkedInputs(selectedNode, activeSubTool, nodes) : null;
  const subData: Record<string, any> = inputs?.data ?? {};

  /** Without a value, goes back to the one linked from the system. */
  const updateSubField = (key: string, value?: any) => {
    if (!selectedNode || !activeSubTool) return;
    const newSubData = editInput(selectedNode, activeSubTool, nodes, key, value);
    const newData = availableTools.length > 1 ? { ...(selectedNode.data as any), [activeSubTool.id]: newSubData } : newSubData;
    void updateNodeData(selectedNode.id, newData);
    setNodes(nds => nds.map(n => n.id === selectedNode.id ? { ...n, data: newData } : n));
  };

  const updateChildTap = (childId: string, tap: string) => {
    const child = nodes.find(n => n.id === childId);
    if (!child) return;
    const newData = { ...(child.data as any), tap };
    void updateNodeData(childId, newData);
    setNodes(nds => nds.map(n => n.id === childId ? { ...n, data: newData } : n));
  };

  const onelineResult: CalcResult<any> | { error: PresentedError } | null = useMemo(() => {
    if (!selectedNode || !activeSubTool) return null;
    try {
      return runSubTool(activeSubTool, selectedNode, nodes);
    } catch (error) {
      return { error: presentError(error) };
    }
    // Any item can affect this one through its links, so depend on all of them.
  }, [selectedNode, activeSubTool, nodes]);

  useEffect(() => {
    if (!selectedNode || !activeSubTool || !onelineResult) return;
    const nextResult = 'error' in onelineResult ? null : onelineResult.result;
    if (JSON.stringify(selectedNode.result) === JSON.stringify(nextResult)) return;
    void updateNodeResult(selectedNode.id, nextResult);
    setNodes(prev => prev.map(n => n.id === selectedNode.id ? { ...n, result: nextResult } : n));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNode?.id, activeSubTool?.id, onelineResult]);

  const addNode = async (parentId: string | null, type: NodeType) => {
    if (!activeProjectId) return;
    const siblingCount = nodes.filter(n => n.parentId === parentId).length;
    const created = await createNode(activeProjectId, parentId, type, `${NODE_TYPE_LABEL[type]} ${siblingCount + 1}`);
    setNodes(await listNodesForProject(activeProjectId));
    setSelectedNodeId(created.id);
    setSubToolId(null);
    if (parentId) setExpanded(prev => new Set(prev).add(parentId));
    setAddingUnder(null);
  };
  const renameNodeHandler = (id: string, name: string) => {
    void renameNodeStore(id, name);
    setNodes(nds => nds.map(n => n.id === id ? { ...n, name: name.trim() || n.name } : n));
    setEditingNodeId(null);
  };
  const deleteNodeHandler = async (id: string) => {
    const name = nodes.find(n => n.id === id)?.name ?? 'this node';
    const hasChildren = nodes.some(n => n.parentId === id);
    if (!window.confirm(`Delete "${name}"${hasChildren ? ' and everything under it' : ''}? Its inputs and field measurements will be permanently removed.`)) return;
    await deleteNodeStore(id);
    const refreshed = activeProjectId ? await listNodesForProject(activeProjectId) : [];
    setNodes(refreshed);
    if (!refreshed.find(n => n.id === selectedNodeId)) {
      const root = refreshed.find(n => n.parentId === null);
      setSelectedNodeId(root ? root.id : (refreshed[0]?.id ?? null));
      setSubToolId(null);
    }
  };
  const toggleExpand = (id: string) => setExpanded(prev => { const s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s; });

  /** Field-check history for the currently selected node+sub-tool, compared against the live design result — used by both exports to add an optional extra section, never a separate report. */
  const fieldCheckHistoryForExport = async (): Promise<FieldCheckHistoryRow[]> => {
    if (!selectedNode || !activeSubTool?.fieldCheck || !onelineResult || 'error' in onelineResult) return [];
    const checks = (await listFieldChecksForNode(selectedNode.id)).filter(c => c.subToolId === activeSubTool.id);
    const rows: FieldCheckHistoryRow[] = [];
    for (const c of checks) {
      try {
        const variance = activeSubTool.fieldCheck.computeVariance(onelineResult, c, subData);
        rows.push({
          timestamp: c.timestamp, note: c.note, designValue: variance.result.designValue, measuredValue: variance.result.measuredValue,
          absoluteVariance: variance.result.absoluteVariance, percentVariance: variance.result.percentVariance,
          warningLevel: variance.warnings[0]?.level ?? null,
        });
      } catch { /* skip a historical row that no longer computes (e.g. incomplete legacy data) rather than failing the whole export */ }
    }
    return rows;
  };

  const exportPdf = () => reportFailure('export this PDF', async () => {
    if (!selectedNode || !activeSubTool || !onelineResult || 'error' in onelineResult) return;
    const { generateCalcPackagePdf } = await import('../../src/core/report/pdf');
    const fieldCheckHistory = await fieldCheckHistoryForExport();
    const bytes = await generateCalcPackagePdf({
      projectName: activeProject?.name ?? 'Untitled project', nodeName: selectedNode.name, calcLabel: activeSubTool.label,
      engineVersion: onelineResult.engineVersion, generatedAt: new Date(), trace: onelineResult.trace, warnings: onelineResult.warnings, assumptions: onelineResult.assumptions,
      fieldCheckHistory, branding: activeProject?.branding,
    });
    downloadBlob(`${selectedNode.name.replace(/\s+/g, '_')}_${activeSubTool.id}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  });
  const exportCsv = () => reportFailure('export this CSV', async () => {
    if (!selectedNode || !activeSubTool || !onelineResult || 'error' in onelineResult) return;
    let csv: string;
    if (activeSubTool.id === 'balance') {
      csv = panelScheduleCsv(panelCircuits(childNodes, subData.manualCircuits), onelineResult.result, activeProject?.branding);
    } else {
      csv = calcTraceCsv(onelineResult, activeProject?.branding);
    }
    const fieldCheckHistory = await fieldCheckHistoryForExport();
    if (fieldCheckHistory.length > 0) csv = `${csv}\n\n${fieldCheckHistoryCsv(fieldCheckHistory)}`;
    downloadBlob(`${selectedNode.name.replace(/\s+/g, '_')}_${activeSubTool.id}.csv`, new Blob([csv], { type: 'text/csv' }));
  });

  const exportPanelDirectory = () => reportFailure('export the panel directory', async () => {
    if (!selectedNode || !activeSubTool || activeSubTool.id !== 'balance' || !onelineResult || 'error' in onelineResult) return;
    const { generatePanelDirectoryPdf } = await import('../../src/core/report/pdf');
    const bytes = await generatePanelDirectoryPdf({
      projectName: activeProject?.name ?? 'Untitled project', panelName: selectedNode.name,
      voltage: subData.voltage ? +subData.voltage : undefined, phaseConfig: subData.phaseConfig,
      mainRatingA: subData.mainRatingA ? +subData.mainRatingA : undefined, generatedAt: new Date(),
      circuits: panelCircuits(childNodes, subData.manualCircuits), balance: onelineResult.result, branding: activeProject?.branding,
    });
    downloadBlob(`${selectedNode.name.replace(/\s+/g, '_')}_panel_directory.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  });

  // --- Workbench (quick, project-independent calculators) state ---
  const [vd, setVd] = useState(vdDefault);
  const [fill, setFill] = useState(fillDefault);
  const [cond, setCond] = useState(condDefault);
  const [load, setLoad] = useState(loadDefault);
  const [xfmr, setXfmr] = useState(xfmrDefault);
  const [pfIn, setPfIn] = useState(pfDefault);
  const [motor, setMotor] = useState(motorDefault);

  const wbResult = useMemo((): CalcResult<any> | { error: PresentedError } => {
    try {
      let out: CalcResult<any>;
      if (tool === 'voltage') {
        out = calcVoltageDrop({ ...vd, material: vd.material as 'Cu' | 'Al', phase: vd.phase as '1ph' | '3ph', conduitMagnetic: parseRaceway(vd.conduitMagnetic), ampacityDesignCurrent: +vd.ampacityDesignCurrent, lengthFt: +vd.lengthFt, powerFactor: +vd.powerFactor, nominalVoltage: +vd.nominalVoltage, conductorOperatingTempC: +vd.conductorOperatingTempC, parallelSets: +vd.parallelSets, targetPctVd: +vd.targetPctVd });
      } else if (tool === 'conduit') {
        out = calcConduitFill({ conductors: [{ size: fill.size, count: +fill.count }], conduitType: 'EMT', tradeSize: fill.tradeSize, isNipple: fill.isNipple });
      } else if (tool === 'conductor') {
        out = sizeConductor({
          continuousAmps: +cond.continuousAmps, noncontinuousAmps: +cond.noncontinuousAmps, material: cond.material as 'Cu' | 'Al',
          insulationRatedTemp: +cond.insulationRatedTemp as 60 | 75 | 90, terminationTempRating: +cond.terminationTempRating as 60 | 75 | 90,
          ambientTempC: +cond.ambientTempC, cccCount: +cond.cccCount, targetPctVd: +cond.targetPctVd, phase: cond.phase as '1ph' | '3ph',
          lengthFt: +cond.lengthFt, conduitMagnetic: parseRaceway(cond.conduitMagnetic), powerFactor: +cond.powerFactor,
          nominalVoltage: +cond.nominalVoltage, conductorOperatingTempC: +cond.conductorOperatingTempC, parallelSets: +cond.parallelSets,
        });
      } else if (tool === 'load') {
        out = calcLoad({
          occupancy: load.occupancy as 'office' | 'warehouse_storage', areaFt2: +load.areaFt2, receptacleYokeCount: +load.receptacleYokeCount,
          miscVa: +load.miscVa, motors: load.includeMotor ? [{ hp: load.motorHp, voltage: +load.motorVoltage as any, phase: 3 }] : [],
        });
      } else if (tool === 'transformer') {
        out = sizeTransformer({ kva: +xfmr.kva, primaryVoltage: +xfmr.primaryVoltage, secondaryVoltage: +xfmr.secondaryVoltage, phase: xfmr.phase as '1ph' | '3ph', percentZ: +xfmr.percentZ });
      } else if (tool === 'pf') {
        out = calcPfCorrection({ kw: +pfIn.kw, existingPf: +pfIn.existingPf, targetPf: +pfIn.targetPf, kvaScAtBus: pfIn.kvaScAtBus ? +pfIn.kvaScAtBus : undefined });
      } else {
        out = calcMotorStarting({
          hp: motor.hp, voltage: +motor.voltage as any, phase: 3,
          nameplateLra: motor.lraSource === 'nameplate' ? +motor.nameplateLra : undefined,
          nemaDesignLetter: motor.lraSource === 'design_letter' ? (motor.nemaDesignLetter as 'B' | 'C' | 'D') : undefined,
          startingMethod: motor.startingMethod as 'DOL' | 'star_delta' | 'soft_start' | 'VFD',
          currentLimitMultipleOfFlc: motor.startingMethod === 'soft_start' || motor.startingMethod === 'VFD' ? +motor.currentLimitMultipleOfFlc : undefined,
          sourceAvailableFaultCurrentA: +motor.sourceAvailableFaultCurrentA,
          feeder: { size: motor.feederSize, material: motor.feederMaterial as 'Cu' | 'Al', lengthFt: +motor.lengthFt, conduitMagnetic: parseRaceway(motor.conduitMagnetic), conductorOperatingTempC: +motor.conductorOperatingTempC, parallelSets: +motor.parallelSets },
        });
      }
      if (hasNonFiniteNumber(out.result)) {
        throw new InputValidationError('One of the values above cannot be zero. Check the voltage and length.');
      }
      return out;
    } catch (error) { return { error: presentError(error) }; }
  }, [tool, vd, fill, cond, load, xfmr, pfIn, motor]);

  const updateVd = (key: keyof typeof vd) => (value: string) => setVd(current => ({ ...current, [key]: value }));
  const updateCond = (key: keyof typeof cond) => (value: string) => setCond(current => ({ ...current, [key]: value }));
  const updateLoad = (key: keyof typeof load) => (value: string) => setLoad(current => ({ ...current, [key]: value }));
  const updateXfmr = (key: keyof typeof xfmr) => (value: string) => setXfmr(current => ({ ...current, [key]: value }));
  const updatePf = (key: keyof typeof pfIn) => (value: string) => setPfIn(current => ({ ...current, [key]: value }));
  const updateMotor = (key: keyof typeof motor) => (value: string) => setMotor(current => ({ ...current, [key]: value }));

  const resetAll = () => { setVd(vdDefault); setFill(fillDefault); setCond(condDefault); setLoad(loadDefault); setXfmr(xfmrDefault); setPfIn(pfDefault); setMotor(motorDefault); };

  const isWbError = 'error' in wbResult;
  const activeWbTool = TOOLS.find(t => t.id === tool)!;
  const auditResult: CalcResult<unknown> | null = view === 'workbench' ? (!isWbError ? (wbResult as CalcResult<unknown>) : null) : (onelineResult && !('error' in onelineResult) ? onelineResult : null);

  const activeView = VIEWS.find(v => v.id === view)!;

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><NodeSymbol type="transformer" size={24}/>EE Workbench</div>
      <nav aria-label="Views">{VIEWS.map(v => <button key={v.id} className={view === v.id ? 'active' : ''} aria-current={view === v.id ? 'page' : undefined} onClick={() => goToView(v.id)}>{v.label}</button>)}</nav>
      <div className="topbar-actions">
        <button className="project-button" onClick={() => setShowProjects(true)} title="Switch or manage projects"><span>{activeProject?.name ?? 'Projects'}</span><ChevronDown size={15}/></button>
        <button onClick={() => setInfoPanel('help')}>Help</button>
        <button className="theme-button" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleTheme}>{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button>
      </div>
    </header>
    <main>
      <div className="page-head">
        <div><h1>{activeView.label}</h1><p>{activeView.blurb}</p></div>
        {view === 'workbench' && <button className="button" onClick={resetAll}>Reset all</button>}
      </div>

      {view === 'field' ? (
        <FieldView
          projects={projects} activeProjectId={activeProjectId} onSelectProject={selectProject}
          nodes={nodes} selectedNodeId={fieldSelectedNodeId} onSelectNode={openFieldNode}
        />
      ) : view === 'schedule' ? (
        <ScheduleView projectName={activeProject?.name ?? 'Untitled project'} nodes={nodes} branding={activeProject?.branding} />
      ) : view === 'workbench' ? <div className="workspace">
        <section className="tool-list" aria-label="Calculators">{TOOLS.map(t => <button key={t.id} className={tool === t.id ? 'selected' : ''} onClick={() => setTool(t.id)}>{t.label}</button>)}</section>
        <section className="calculator-card">
          <div className="card-heading"><h2>{activeWbTool.label}</h2><p>{activeWbTool.blurb}</p><p className="reference">{activeWbTool.reference}</p></div>

          {tool === 'voltage' && <div className="form-grid">
            <Select label="Conductor size" value={vd.size} onChange={updateVd('size')} options={sizes.map(s => ({ value: s, label: conductorSizeLabel(s) }))}/>
            <Select label="Material" value={vd.material} onChange={updateVd('material')} options={materials}/>
            <Input label="Design current" suffix="A" value={vd.ampacityDesignCurrent} onChange={updateVd('ampacityDesignCurrent')}/><Input label="One-way length" suffix="ft" value={vd.lengthFt} onChange={updateVd('lengthFt')}/>
            <Select label="System" value={vd.phase} onChange={updateVd('phase')} options={[{ value: '3ph', label: '3-phase' }, { value: '1ph', label: 'Single-phase' }]}/>
            <Input label="Nominal voltage" suffix="V" value={vd.nominalVoltage} onChange={updateVd('nominalVoltage')}/>
            <Input label="Power factor" value={vd.powerFactor} onChange={updateVd('powerFactor')}/><Input label="Target voltage drop" suffix="%" value={vd.targetPctVd} onChange={updateVd('targetPctVd')}/>
            <Select label="Raceway" value={vd.conduitMagnetic} onChange={updateVd('conduitMagnetic')} options={raceways}/>
            <Input label="Operating temp." suffix="°C" value={vd.conductorOperatingTempC} onChange={updateVd('conductorOperatingTempC')}/>
            <Input label="Parallel sets" value={vd.parallelSets} onChange={updateVd('parallelSets')}/>
          </div>}

          {tool === 'conduit' && <div className="form-grid">
            <Select label="Conductor size" value={fill.size} onChange={v => setFill({ ...fill, size: v })} options={allSizes.map(s => ({ value: s, label: s }))}/>
            <Input label="Conductor count" value={fill.count} onChange={v => setFill({ ...fill, count: v })}/>
            <Select label="Raceway type" value="EMT" onChange={() => {}} options={[{ value: 'EMT', label: 'EMT' }]}/>
            <Select label="Trade size" value={fill.tradeSize} onChange={v => setFill({ ...fill, tradeSize: v })} options={['1/2', '3/4', '1', '1-1/4', '1-1/2', '2', '2-1/2', '3'].map(s => ({ value: s, label: `${s} in.` }))}/>
            <label className="check-field"><input type="checkbox" checked={fill.isNipple} onChange={e => setFill({ ...fill, isNipple: e.target.checked })}/><span><b>24 in. nipple exception</b><small>Uses the 60% fill allowance.</small></span></label>
          </div>}

          {tool === 'conductor' && <div className="form-grid">
            <Input label="Continuous load" suffix="A" value={cond.continuousAmps} onChange={updateCond('continuousAmps')}/>
            <Input label="Noncontinuous load" suffix="A" value={cond.noncontinuousAmps} onChange={updateCond('noncontinuousAmps')}/>
            <Select label="Conductor material" value={cond.material} onChange={updateCond('material')} options={materials}/>
            <Select label="Insulation rating" value={cond.insulationRatedTemp} onChange={updateCond('insulationRatedTemp')} options={tempRatings.map(t => ({ value: t, label: `${t}°C` }))}/>
            <Select label="Termination rating (110.14(C))" value={cond.terminationTempRating} onChange={updateCond('terminationTempRating')} options={tempRatings.map(t => ({ value: t, label: `${t}°C` }))}/>
            <Input label="Ambient temp." suffix="°C" value={cond.ambientTempC} onChange={updateCond('ambientTempC')}/>
            <Input label="Current-carrying conductors" value={cond.cccCount} onChange={updateCond('cccCount')}/>
            <Select label="System" value={cond.phase} onChange={updateCond('phase')} options={[{ value: '3ph', label: '3-phase' }, { value: '1ph', label: 'Single-phase' }]}/>
            <Input label="One-way length" suffix="ft" value={cond.lengthFt} onChange={updateCond('lengthFt')}/>
            <Select label="Raceway" value={cond.conduitMagnetic} onChange={updateCond('conduitMagnetic')} options={raceways}/>
            <Input label="Power factor" value={cond.powerFactor} onChange={updateCond('powerFactor')}/>
            <Input label="Nominal voltage" suffix="V" value={cond.nominalVoltage} onChange={updateCond('nominalVoltage')}/>
            <Input label="Target voltage drop" suffix="%" value={cond.targetPctVd} onChange={updateCond('targetPctVd')}/>
            <Input label="Operating temp." suffix="°C" value={cond.conductorOperatingTempC} onChange={updateCond('conductorOperatingTempC')}/>
            <Input label="Parallel sets" value={cond.parallelSets} onChange={updateCond('parallelSets')}/>
          </div>}

          {tool === 'load' && <div className="form-grid">
            <Select label="Occupancy (120.42(A))" value={load.occupancy} onChange={updateLoad('occupancy')} options={occupancies}/>
            <Input label="Floor area" suffix="ft²" value={load.areaFt2} onChange={updateLoad('areaFt2')}/>
            <Input label="Receptacle yokes" value={load.receptacleYokeCount} onChange={updateLoad('receptacleYokeCount')}/>
            <Input label="Misc. equipment load" suffix="VA" value={load.miscVa} onChange={updateLoad('miscVa')}/>
            <label className="check-field"><input type="checkbox" checked={load.includeMotor} onChange={e => setLoad({ ...load, includeMotor: e.target.checked })}/><span><b>Include one motor</b><small>3-phase FLC per Table 430.250.</small></span></label>
            {load.includeMotor && <><Input label="Motor HP" value={load.motorHp} onChange={updateLoad('motorHp')}/><Select label="Motor voltage" value={load.motorVoltage} onChange={updateLoad('motorVoltage')} options={motorVoltages.map(v => ({ value: v, label: `${v}V` }))}/></>}
          </div>}

          {tool === 'transformer' && <div className="form-grid">
            <Input label="Rating" suffix="kVA" value={xfmr.kva} onChange={updateXfmr('kva')}/>
            <Select label="System" value={xfmr.phase} onChange={updateXfmr('phase')} options={[{ value: '3ph', label: '3-phase' }, { value: '1ph', label: 'Single-phase' }]}/>
            <Input label="Primary voltage" suffix="V" value={xfmr.primaryVoltage} onChange={updateXfmr('primaryVoltage')}/>
            <Input label="Secondary voltage" suffix="V" value={xfmr.secondaryVoltage} onChange={updateXfmr('secondaryVoltage')}/>
            <Input label="Impedance (%Z)" suffix="%" value={xfmr.percentZ} onChange={updateXfmr('percentZ')}/>
          </div>}

          {tool === 'pf' && <div className="form-grid">
            <Input label="Real power" suffix="kW" value={pfIn.kw} onChange={updatePf('kw')}/>
            <Input label="Existing power factor" value={pfIn.existingPf} onChange={updatePf('existingPf')}/>
            <Input label="Target power factor" value={pfIn.targetPf} onChange={updatePf('targetPf')}/>
            <Input label="Bus available fault (optional)" suffix="kVA" value={pfIn.kvaScAtBus} onChange={updatePf('kvaScAtBus')}/>
          </div>}

          {tool === 'motor' && <div className="form-grid">
            <Input label="Motor HP" value={motor.hp} onChange={updateMotor('hp')}/>
            <Select label="System voltage" value={motor.voltage} onChange={updateMotor('voltage')} options={motorVoltages.map(v => ({ value: v, label: `${v}V, 3-phase` }))}/>
            <Select label="LRA source" value={motor.lraSource} onChange={updateMotor('lraSource')} options={[{ value: 'design_letter', label: 'Estimate from NEMA design letter' }, { value: 'nameplate', label: 'Manufacturer nameplate' }]}/>
            {motor.lraSource === 'nameplate'
              ? <Input label="Nameplate LRA" suffix="A" value={motor.nameplateLra} onChange={updateMotor('nameplateLra')}/>
              : <Select label="NEMA design letter" value={motor.nemaDesignLetter} onChange={updateMotor('nemaDesignLetter')} options={[{ value: 'B', label: 'B (~6-7x FLC)' }, { value: 'C', label: 'C (~4.5-5x FLC)' }, { value: 'D', label: 'D (~6-8x FLC)' }]}/>}
            <Select label="Starting method" value={motor.startingMethod} onChange={updateMotor('startingMethod')} options={[{ value: 'DOL', label: 'Across-the-line (DOL)' }, { value: 'star_delta', label: 'Star-delta' }, { value: 'soft_start', label: 'Soft starter' }, { value: 'VFD', label: 'VFD' }]}/>
            {(motor.startingMethod === 'soft_start' || motor.startingMethod === 'VFD') && <Input label="Current limit setpoint" suffix="× FLC" value={motor.currentLimitMultipleOfFlc} onChange={updateMotor('currentLimitMultipleOfFlc')}/>}
            <Input label="Source available fault current" suffix="A" value={motor.sourceAvailableFaultCurrentA} onChange={updateMotor('sourceAvailableFaultCurrentA')}/>
            <Select label="Feeder material" value={motor.feederMaterial} onChange={updateMotor('feederMaterial')} options={materials}/>
            <Select label="Feeder size" value={motor.feederSize} onChange={updateMotor('feederSize')} options={['12', '10', '8', '6', '4', '2', '1/0', '4/0', '250', '500'].map(s => ({ value: s, label: s }))}/>
            <Input label="Feeder length" suffix="ft" value={motor.lengthFt} onChange={updateMotor('lengthFt')}/>
            <Select label="Raceway" value={motor.conduitMagnetic} onChange={updateMotor('conduitMagnetic')} options={raceways}/>
            <Input label="Operating temp." suffix="°C" value={motor.conductorOperatingTempC} onChange={updateMotor('conductorOperatingTempC')}/>
            <Input label="Parallel sets" value={motor.parallelSets} onChange={updateMotor('parallelSets')}/>
          </div>}

        </section>
        <aside className="result-card">
          <WorkbenchResultPanel tool={tool} result={wbResult} targetPctVd={+vd.targetPctVd} onAudit={() => setShowAudit(true)} />
        </aside>
      </div> : <div className="workspace">
        <section className="tree-card">
          <div className="tree-head">
            <h2>System</h2>
            {nodes.length > 0 && <button className="tree-icon-btn" title="Add another source" aria-label="Add another source" onClick={() => addNode(null, 'utility')}><Plus size={14}/></button>}
          </div>
          <NodeTree
            nodes={nodes} selectedId={selectedNodeId} expanded={expanded}
            editingId={editingNodeId} editDraft={nodeEditDraft}
            onToggleExpand={toggleExpand} onSelect={(id) => { setSelectedNodeId(id); setSubToolId(null); }}
            onRenameDraftChange={setNodeEditDraft}
            onCommitRename={(cancel) => { if (!cancel && editingNodeId) renameNodeHandler(editingNodeId, nodeEditDraft); else setEditingNodeId(null); }}
          />
          {nodes.length === 0 && <div className="tree-start"><p>Start with the utility service, then add transformers, panels, feeders and loads under it.</p><button className="button primary" onClick={() => addNode(null, 'utility')}>Add utility source</button></div>}
        </section>

        <section className="calculator-card">
          {!selectedNode || !activeSubTool ? <div className="empty-state"><p>{nodes.length ? 'Pick something in the system to edit it.' : 'Nothing here yet. Add a utility source to begin.'}</p></div> : <>
            {availableTools.length > 1 && <div className="tool-tabs">{availableTools.map(t => <button key={t.id} className={activeSubTool.id === t.id ? 'selected' : ''} onClick={() => setSubToolId(t.id)}>{t.label}</button>)}</div>}
            <div className="card-heading"><div className="item-title"><h2>{selectedNode.name}</h2><div className="item-actions">
              {ALLOWED_CHILDREN[selectedNode.type].length > 0 && <button className="button" aria-expanded={addingUnder === selectedNode.id} onClick={() => setAddingUnder(addingUnder === selectedNode.id ? null : selectedNode.id)}>Add below</button>}
              <button className="button" onClick={() => { setEditingNodeId(selectedNode.id); setNodeEditDraft(selectedNode.name); }}>Rename</button>
              <button className="button" onClick={() => deleteNodeHandler(selectedNode.id)}>Delete</button>
            </div></div>
            {addingUnder === selectedNode.id && <div className="add-menu"><span>Add:</span>{ALLOWED_CHILDREN[selectedNode.type].map(t => <button key={t} className="link" onClick={() => addNode(selectedNode.id, t)}>{NODE_TYPE_LABEL[t]}</button>)}</div>}
            {parentNode && <p>Fed from {parentNode.name}</p>}<p>{activeSubTool.blurb}</p>{activeSubTool.reference && <p className="reference">{activeSubTool.reference}</p>}</div>

            {activeSubTool.custom ? (
              <PanelBalanceForm subData={subData} children={childNodes} onChangePhaseConfig={v => updateSubField('phaseConfig', v)}
                onAddRow={() => updateSubField('manualCircuits', [...(subData.manualCircuits ?? []), { name: 'New circuit', va: 0, tap: 'A' }])}
                onUpdateRow={(i, row) => { const arr = [...(subData.manualCircuits ?? [])]; arr[i] = row; updateSubField('manualCircuits', arr); }}
                onRemoveRow={(i) => updateSubField('manualCircuits', (subData.manualCircuits ?? []).filter((_: any, idx: number) => idx !== i))}
                onUpdateChildTap={updateChildTap} onChangeField={updateSubField} />
            ) : (
              <NodeForm fields={activeSubTool.fields} data={subData} onChange={updateSubField} links={inputs?.links ?? {}} own={inputs?.own ?? []} />
            )}
            <p className="form-footer">Changes save as you type.</p>
          </>}
        </section>
        <aside className="result-card">
          {selectedNode && activeSubTool && <NodeResultPanel tool={activeSubTool} result={onelineResult} onAudit={() => setShowAudit(true)} onExportPdf={exportPdf} onExportCsv={exportCsv} onExportPanelDirectory={exportPanelDirectory} showCsv={activeSubTool.id === 'balance'} nodeId={selectedNode.id} onOpenFieldView={() => openFieldNode(selectedNode.id)} />}
        </aside>
      </div>}
      <footer className="page-foot">Check NEC values against the code your area has adopted. Results need review by a licensed engineer. <button onClick={() => setInfoPanel('standards')}>What’s covered</button></footer>
    </main>
    {showAudit && auditResult && <AuditModal result={auditResult} onClose={() => setShowAudit(false)} />}
    {infoPanel && <InfoModal type={infoPanel} onClose={() => setInfoPanel(null)} />}
    {showProjects && <ProjectsPanel projects={projects} activeId={activeProjectId} onSelect={selectProject} onRename={rename} onDelete={removeProject} onAdd={addProject} onImported={async p => { setProjects(await listProjects()); selectProject(p.id); }} onUpdateBranding={updateBranding} onClose={() => setShowProjects(false)} />}
  </div>;
}

// ---------------- One-line tree ----------------

interface TreeSharedProps {
  nodes: OneLineNode[]; selectedId: string | null; expanded: Set<string>;
  editingId: string | null; editDraft: string;
  onToggleExpand: (id: string) => void; onSelect: (id: string) => void;
  onRenameDraftChange: (v: string) => void; onCommitRename: (cancel?: boolean) => void;
}

function NodeTree(props: TreeSharedProps) {
  const roots = props.nodes.filter(n => n.parentId === null).sort((a, b) => a.order - b.order);
  if (roots.length === 0) return null;
  return <ul className="tree-root">{roots.map(r => <NodeTreeItem key={r.id} node={r} {...props} />)}</ul>;
}

function NodeTreeItem({ node, ...props }: TreeSharedProps & { node: OneLineNode }) {
  const children = props.nodes.filter(n => n.parentId === node.id).sort((a, b) => a.order - b.order);
  const hasChildren = children.length > 0;
  const isExpanded = props.expanded.has(node.id);
  const isEditing = props.editingId === node.id;

  return <li>
    <div className={`tree-row ${node.id === props.selectedId ? 'selected' : ''}`}>
      <button className="tree-chevron" aria-label={hasChildren ? (isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`) : undefined} onClick={() => hasChildren && props.onToggleExpand(node.id)}>{hasChildren ? (isExpanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>) : <span className="tree-chevron-spacer"/>}</button>
      <NodeSymbol type={node.type}/>
      {isEditing
        ? <input autoFocus className="tree-rename" value={props.editDraft} onChange={e => props.onRenameDraftChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') props.onCommitRename(); if (e.key === 'Escape') props.onCommitRename(true); }} onBlur={() => props.onCommitRename()} />
        : <button className="tree-label" onClick={() => props.onSelect(node.id)}>{node.name}</button>}
    </div>
    {hasChildren && isExpanded && <ul className="tree-children">{children.map(c => <NodeTreeItem key={c.id} node={c} {...props} />)}</ul>}
  </li>;
}

// ---------------- Generic node form ----------------

/** Says where a linked value came from, or offers it when the user typed their own. */
function LinkNote({ link, own, value, suffix, label, onRelink }: { link: Link; own: boolean; value: any; suffix?: string; label: string; onRelink: () => void }) {
  if (link.value === undefined) return !own && link.problem ? <small className="link-note">{link.problem}</small> : null;
  if (!own) return <small className="link-note">From {link.from}</small>;
  if (link.offer === '') return null;
  const offer = link.offer ?? `${(+link.value).toLocaleString()}${suffix ? ` ${suffix}` : ''}`;
  const text = !link.offer && +value === +link.value ? `Link to ${link.from}` : `Use ${offer} from ${link.from}`;
  return <button type="button" className="pull-btn" aria-label={`${label}: ${text}`} onClick={onRelink}>{text}</button>;
}

function NodeForm({ fields, data, onChange, links, own }: { fields: FieldDef[]; data: Record<string, any>; onChange: (key: string, value?: any) => void; links: Record<string, Link>; own: string[] }) {
  return <div className="form-grid">
    {fields.filter(f => !f.showIf || f.showIf(data)).map(f => {
      if (f.type === 'checkbox') {
        return <label key={f.key} className="check-field"><input type="checkbox" checked={!!data[f.key]} onChange={e => onChange(f.key, e.target.checked)}/><span><b>{f.label}</b></span></label>;
      }
      if (f.type === 'select') {
        return <Select key={f.key} label={f.label} value={String(data[f.key] ?? '')} onChange={v => onChange(f.key, v)} options={f.options ?? []}/>;
      }
      return <div key={f.key}>
        <Input label={f.label} suffix={f.suffix} value={data[f.key] ?? ''} onChange={v => onChange(f.key, v)}/>
{links[f.key] && <LinkNote link={links[f.key]} own={own.includes(f.key)} value={data[f.key]} suffix={f.suffix} label={f.label} onRelink={() => onChange(f.key)}/>}
      </div>;
    })}
  </div>;
}

// ---------------- Panel phase-balance bespoke form ----------------

function PanelBalanceForm({ subData, children, onChangePhaseConfig, onAddRow, onUpdateRow, onRemoveRow, onUpdateChildTap, onChangeField }: {
  subData: Record<string, any>; children: OneLineNode[];
  onChangePhaseConfig: (v: string) => void; onAddRow: () => void; onUpdateRow: (i: number, row: PanelCircuit) => void; onRemoveRow: (i: number) => void;
  onUpdateChildTap: (childId: string, tap: string) => void; onChangeField: (key: string, value: any) => void;
}) {
  const childLoads = children.filter(c => c.type === 'load');
  const childMotors = children.filter(c => c.type === 'motor');
  const manual: PanelCircuit[] = subData.manualCircuits ?? [];
  return <div className="form-grid">
    <Select label="Panel configuration" value={subData.phaseConfig} onChange={onChangePhaseConfig} options={[{ value: '3ph_4w', label: '3-phase, 4-wire (A/B/C)' }, { value: '1ph_3w', label: 'Single-phase, 3-wire (A/B)' }]}/>
    <Input label="Voltage (optional)" suffix="V" value={subData.voltage ?? ''} onChange={v => onChangeField('voltage', v)}/>
    <Input label="Main breaker or lugs (optional)" suffix="A" value={subData.mainRatingA ?? ''} onChange={v => onChangeField('mainRatingA', v)}/>
    <div />
    <div className="panel-schedule-block">
      <b>Circuits and motors on this panel</b>
      {childLoads.length === 0 && childMotors.length === 0 ? <small>None yet. Use Add below to add one.</small> : <table className="mini-table"><thead><tr><th>Circuit</th><th>VA</th><th>Tap</th><th>Breaker</th></tr></thead>
        <tbody>
          {childLoads.map(c => { const d = subToolData(c, NODE_TOOLS.load[0]); return <tr key={c.id}><td>{c.name}</td><td>{d.va === '' ? 'missing' : d.va}</td><td><select value={d.tap} onChange={e => onUpdateChildTap(c.id, e.target.value)}>{PHASE_TAPS.map(t => <option key={t} value={t}>{t}</option>)}</select></td><td>{d.breakerA ? `${d.breakerA} A` : ''}</td></tr>; })}
          {childMotors.map(c => {
            let va: number | null = null;
            try { va = motorChildVa(c); } catch { va = null; }
            return <tr key={c.id}><td>{c.name}</td><td>{va !== null ? va.toFixed(0) : 'not in NEC table'}</td><td>ABC (3-phase)</td><td></td></tr>;
          })}
        </tbody>
      </table>}
    </div>
    <div className="panel-schedule-block">
      <b>Other circuits</b>
      <table className="mini-table"><thead><tr><th>Name</th><th>VA</th><th>Tap</th><th>Breaker (A)</th><th/></tr></thead>
        <tbody>{manual.map((row, i) => <tr key={i}>
          <td><input value={row.name} onChange={e => onUpdateRow(i, { ...row, name: e.target.value })}/></td>
          <td><input type="number" value={row.va} onChange={e => onUpdateRow(i, { ...row, va: +e.target.value })}/></td>
          <td><select value={row.tap} onChange={e => onUpdateRow(i, { ...row, tap: e.target.value as PanelCircuit['tap'] })}>{PHASE_TAPS.map(t => <option key={t} value={t}>{t}</option>)}</select></td>
          <td><input type="number" value={row.breakerA ?? ''} onChange={e => onUpdateRow(i, { ...row, breakerA: e.target.value ? +e.target.value : undefined })}/></td>
          <td><button className="row-icon danger" aria-label={`Remove circuit ${row.name || i + 1}`} onClick={() => onRemoveRow(i)}><Trash2 size={13}/></button></td>
        </tr>)}</tbody>
      </table>
      <button type="button" className="button" onClick={onAddRow}>Add circuit</button>
    </div>
  </div>;
}

// ---------------- Schedule (bill of materials) ----------------

/**
 * A project-wide rollup — one flat row per node, from each node's own
 * declared `bomRow` sub-tool (see nodeTools.ts), calculated from `nodes` (the
 * same live state every other view reads) so it always matches current inputs.
 */
function ScheduleView({ projectName, nodes, branding }: { projectName: string; nodes: OneLineNode[]; branding?: ProjectBranding }) {
  const entries: BomEntry[] = nodes
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(n => ({ nodeName: n.name, nodeType: NODE_TYPE_LABEL[n.type], spec: liveBomRows(n, nodes) }));

  const exportCsv = () => {
    downloadBlob(`${projectName.replace(/\s+/g, '_')}_schedule.csv`, new Blob([bomCsv(entries, branding)], { type: 'text/csv' }));
  };
  const exportPdf = () => reportFailure('export the schedule PDF', async () => {
    const { generateBomPdf } = await import('../../src/core/report/pdf');
    const bytes = await generateBomPdf({ projectName, generatedAt: new Date(), entries, branding });
    downloadBlob(`${projectName.replace(/\s+/g, '_')}_schedule.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  });

  return <div className="schedule-view">
    <section className="sheet">
      <div className="card-heading with-actions">
        <div><h2>{projectName}</h2><p>{entries.length} item{entries.length === 1 ? '' : 's'}</p></div>
        {entries.length > 0 && <div className="export-row schedule-export-row">
          <button className="export-btn" onClick={exportPdf}><FileDown size={15}/> PDF</button>
          <button className="export-btn" onClick={exportCsv}><FileDown size={15}/> CSV</button>
        </div>}
      </div>
      {entries.length === 0 ? <div className="empty-state"><p>Nothing to list yet. Build the one-line first.</p></div> : (
        <table className="mini-table schedule-table">
          <thead><tr><th>Item</th><th>Type</th><th>Details</th></tr></thead>
          <tbody>{entries.map((e, i) => <tr key={i}>
            <td>{e.nodeName}</td>
            <td>{e.nodeType}</td>
            <td>{e.spec.length ? e.spec.map(s => `${s.label}: ${s.value}`).join(', ') : <span className="muted">no details yet</span>}</td>
          </tr>)}</tbody>
        </table>
      )}
    </section>
  </div>;
}

// ---------------- Result panels ----------------

/** Shows a failure instead of leaving a button that appears to do nothing. */
async function reportFailure(action: string, fn: () => Promise<void>) {
  try { await fn(); } catch (error) {
    window.alert(`Couldn't ${action}. ${error instanceof Error ? error.message : 'Unknown error.'}`);
  }
}

/** The result's own warnings, on the card itself — not only inside the audit trail. Most serious first. */
function ResultWarnings({ warnings }: { warnings: CalcWarning[] }) {
  return <>{(['violation', 'warning', 'info'] as const).map(level => {
    const items = warnings.filter(w => w.level === level);
    if (items.length === 0) return null;
    const style = WARNING_STYLE[level];
    return <div key={level} className={`callout ${style.className}`}><span className="callout-heading">{style.heading}</span>
      {items.map((w, i) => <p key={i}><style.icon size={15}/>{w.message}</p>)}
    </div>;
  })}</>;
}

function NodeResultPanel({ tool, result, onAudit, onExportPdf, onExportCsv, onExportPanelDirectory, showCsv, nodeId, onOpenFieldView }: { tool: SubTool; result: CalcResult<any> | { error: PresentedError } | null; onAudit: () => void; onExportPdf: () => void; onExportCsv: () => void; onExportPanelDirectory: () => void; showCsv: boolean; nodeId: string; onOpenFieldView: () => void }) {
  const isError = !result || 'error' in result;
  const r = !isError ? (result as CalcResult<any>).result : null;
  const m = r ? tool.metric(r) : null;
  const warnings = !isError ? (result as CalcResult<any>).warnings : [];
  const status = resultStatus(warnings, m?.danger);
  return <>
    <div className="result-top"><h2>{tool.label}</h2>{m && <span className={`status ${status.className}`}>{status.label}</span>}</div>
    {isError && <ErrorState error={result && 'error' in result ? result.error : { kind: 'input', heading: 'Nothing to calculate yet', detail: 'Fill in the fields above.' }} />}
    {m && <><div className="main-metric"><strong>{m.value}<small>{m.unit}</small></strong><span>{m.label}</span></div>
      <div className="result-rows">{tool.rows(r).map((row, i) => <div key={i}><span>{row.label}</span><b>{row.value}</b></div>)}</div></>}
    <ResultWarnings warnings={warnings} />
    {tool.fieldCheck && <div className="field-ref-strip">
      <span>Field code <code>{shortNodeRef(nodeId)}</code></span>
      <button type="button" onClick={onOpenFieldView}>Open in Field</button>
    </div>}
    {!isError && <div className="result-actions">
      <button className="audit-link" onClick={onAudit}>Show the calculation</button>
      <div className="export-row">
        <button className="export-btn" onClick={onExportPdf}><FileDown size={15}/> PDF</button>
        {showCsv && <button className="export-btn" onClick={onExportCsv}><FileDown size={15}/> CSV</button>}
        {showCsv && <button className="export-btn" onClick={onExportPanelDirectory}><FileDown size={15}/> Panel directory</button>}
      </div>
    </div>}
  </>;
}

/** Fills to the limit at two-thirds of the bar, so going over is visible. */
function Meter({ value, limit, label, status }: { value: number; limit: number; label: string; status: string }) {
  if (!(limit > 0)) return null;
  return <div className={`meter ${status}`}><div className="meter-track"><i style={{ width: `${Math.min(100, value / limit * 66.67)}%` }}/></div><span>{label}</span></div>;
}

function WorkbenchResultPanel({ tool, result, targetPctVd, onAudit }: { tool: Tool; result: CalcResult<any> | { error: PresentedError }; targetPctVd: number; onAudit: () => void }) {
  const isError = 'error' in result;
  const label = TOOLS.find(t => t.id === tool)!.label;
  const r = !isError ? result.result : null;
  const status = !isError ? resultStatus(result.warnings) : { label: 'Review', className: 'warn' };

  return <>
    <div className="result-top"><h2>{label}</h2><span className={`status ${status.className}`}>{status.label}</span></div>
    {isError && <ErrorState error={result.error} />}

    {!isError && tool === 'voltage' && <><div className="main-metric"><strong>{fmt(r.pctVdExact)}<small>%</small></strong><span>voltage drop</span></div><Meter value={r.pctVdExact} limit={targetPctVd} label={`${targetPctVd}% target`} status={status.className}/><div className="result-rows"><div><span>Voltage loss</span><b>{fmt(r.vdExact)} V</b></div><div><span>K-factor check</span><b>{fmt(r.pctVdApprox)}%</b></div><div><span>Resistance, adjusted</span><b>{fmt(r.rAdjustedOhmPerKft, 3)} Ω/kft</b></div></div></>}

    {!isError && tool === 'conduit' && <><div className="main-metric"><strong>{fmt(r.fillPct, 1)}<small>%</small></strong><span>raceway fill</span></div><Meter value={r.fillPct} limit={r.fillLimitPct * 100} label={`${fmt(r.fillLimitPct * 100, 0)}% limit`} status={status.className}/><div className="result-rows"><div><span>Conductor area</span><b>{fmt(r.totalConductorArea, 4)} in²</b></div><div><span>Allowed area</span><b>{fmt(r.allowedArea, 4)} in²</b></div><div><span>Conduit area</span><b>{fmt(r.conduitInteriorArea100pct, 3)} in²</b></div></div></>}

    {!isError && tool === 'conductor' && <><div className="main-metric"><strong>{r.chosenSize}</strong><span>{conductorSizeUnit(r.chosenSize)}</span></div><div className="result-rows"><div><span>Design current</span><b>{fmt(r.designCurrent, 1)} A</b></div><div><span>Ampacity (per set)</span><b>{fmt(r.finalAmpacity, 1)} A</b></div><div><span>Voltage drop</span><b>{fmt(r.pctVdExact)}%</b></div><div><span>Ground (EGC)</span><b>{conductorSizeLabel(r.egcSize)}</b></div><div><span>Breaker (OCPD)</span><b>{r.ocpdSize} A</b></div></div></>}

    {!isError && tool === 'load' && <><div className="main-metric"><strong>{fmt(r.connectedVa / 1000)}<small>kVA</small></strong><span>connected load</span></div><div className="result-rows"><div><span>Lighting</span><b>{fmt(r.lightingVa, 0)} VA</b></div><div><span>Receptacles</span><b>{fmt(r.receptacleVa, 0)} VA</b></div><div><span>Misc.</span><b>{fmt(r.miscVa, 0)} VA</b></div><div><span>Motor</span><b>{fmt(r.motorVa, 0)} VA</b></div><div><span>After demand factors</span><b>{fmt(r.demandVa / 1000)} kVA</b></div></div></>}

    {!isError && tool === 'transformer' && <><div className="main-metric"><strong>{fmt(r.secondaryFla, 1)}<small>A</small></strong><span>secondary FLA</span></div><div className="result-rows"><div><span>Primary FLA</span><b>{fmt(r.primaryFla)} A</b></div><div><span>Available fault current</span><b>{fmt(r.secondaryAvailableFaultCurrent, 0)} A</b></div></div></>}

    {!isError && tool === 'pf' && <><div className="main-metric"><strong>{fmt(r.requiredKvar, 1)}<small>kVAR</small></strong><span>required capacitance</span></div><div className="result-rows">{r.resonantHarmonicOrder !== undefined && <div><span>Resonant harmonic order</span><b>h ≈ {fmt(r.resonantHarmonicOrder)}</b></div>}{r.nearProblemHarmonic !== undefined && <div><span>Near problem harmonic</span><b>{r.nearProblemHarmonic}th</b></div>}</div></>}

    {!isError && tool === 'motor' && <><div className="main-metric"><strong>{fmt(r.terminalVoltageDipPct)}<small>%</small></strong><span>terminal starting dip</span></div><Meter value={r.terminalVoltageDipPct} limit={15} label="15% guideline" status={status.className}/><div className="result-rows"><div><span>FLC</span><b>{fmt(r.flc, 1)} A</b></div><div><span>LRA ({lraSourceLabel[r.lraSource] ?? r.lraSource})</span><b>{fmt(r.lra, 1)} A</b></div><div><span>Actual starting current</span><b>{fmt(r.actualStartingCurrent, 1)} A</b></div><div><span>Bus dip</span><b>{fmt(r.busVoltageDipPct)}%</b></div></div></>}

    {!isError && <ResultWarnings warnings={result.warnings} />}

    {!isError && <button className="audit-link" onClick={onAudit}>Show the calculation</button>}
  </>;
}

// ---------------- Modals ----------------

function ProjectsPanel({ projects, activeId, onSelect, onRename, onDelete, onAdd, onImported, onUpdateBranding, onClose }: {
  projects: Project[]; activeId: string | null;
  onSelect: (id: string) => void; onRename: (id: string, name: string) => void; onDelete: (id: string) => void; onAdd: (name: string) => void;
  onImported: (project: Project) => void; onUpdateBranding: (id: string, branding: ProjectBranding) => void; onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [newName, setNewName] = useState('');

  const startEdit = (p: Project) => { setEditingId(p.id); setDraft(p.name); };
  const commitEdit = () => { if (editingId) onRename(editingId, draft); setEditingId(null); };
  const submitNew = () => { if (newName.trim()) { onAdd(newName.trim()); setNewName(''); } };

  const confirmDelete = (p: Project) => {
    if (window.confirm(`Delete "${p.name}"? This removes its one-line, calculations and field measurements for good. Download a backup first if you might need it.`)) onDelete(p.id);
  };
  const backUp = (p: Project) => reportFailure('back up this project', async () => {
    const backup = await exportProjectBackup(p.id);
    downloadBlob(`${p.name.replace(/[^A-Za-z0-9-]+/g, '_')}_backup.json`, new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  });
  const importFile = (file: File) => reportFailure('import this backup', async () => onImported(await importProjectBackup(await file.text())));

  const activeProject = projects.find(p => p.id === activeId) ?? null;
  const [firmName, setFirmName] = useState(activeProject?.branding?.firmName ?? '');
  const [licenseOrContact, setLicenseOrContact] = useState(activeProject?.branding?.licenseOrContact ?? '');
  useEffect(() => {
    setFirmName(activeProject?.branding?.firmName ?? '');
    setLicenseOrContact(activeProject?.branding?.licenseOrContact ?? '');
  }, [activeId]);
  const commitBranding = () => { if (activeId) onUpdateBranding(activeId, { firmName, licenseOrContact }); };

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <section className="projects-modal" onMouseDown={e => e.stopPropagation()}>
      <div className="modal-head"><h2>Projects</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={19}/></button></div>
      <p>Projects are saved in this browser only. Download a backup to keep a copy or move one to another computer.</p>
      <ul className="project-list">
        {projects.map(p => <li key={p.id} className={`project-row ${p.id === activeId ? 'active' : ''}`}>
          {editingId === p.id
            ? <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') setEditingId(null); }} onBlur={commitEdit} />
            : <button className="select" onClick={() => onSelect(p.id)}>{p.name}{p.id === activeId && <small>open</small>}</button>}
          {editingId !== p.id && <button className="row-icon" aria-label={`Rename ${p.name}`} onClick={() => startEdit(p)}><Pencil size={14}/></button>}
          <button className="row-icon" title="Download backup" aria-label={`Download backup of ${p.name}`} onClick={() => backUp(p)}><FileDown size={14}/></button>
          <button className="row-icon danger" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => confirmDelete(p)}><Trash2 size={14}/></button>
        </li>)}
      </ul>
      <div className="project-add">
        <input placeholder="New project name" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') submitNew(); }} />
        <button className="button primary" onClick={submitNew}><Plus size={16}/> Add</button>
      </div>
      <label className="import-backup"><Upload size={14}/> Import a backup<input type="file" accept=".json,application/json" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importFile(file); }}/></label>
      {activeProject && <div className="branding-block">
        <h3>Report header for {activeProject.name}</h3>
        <p className="branding-hint">Printed at the top of PDF and CSV exports. Leave blank to print “EE Workbench”.</p>
        <div className="branding-fields">
          <Input label="Company name" value={firmName} onChange={setFirmName} type="text" />
          <Input label="License or contact details" value={licenseOrContact} onChange={setLicenseOrContact} type="text" />
        </div>
        <button className="button primary" onClick={commitBranding}>Save header</button>
      </div>}
    </section>
  </div>;
}

function InfoModal({ type, onClose }: { type: 'standards' | 'help'; onClose: () => void }) {
  return <div className="modal-backdrop" onMouseDown={onClose}><section className="info-modal" onMouseDown={e => e.stopPropagation()}>
    <div className="modal-head"><h2>{type === 'standards' ? 'What’s covered' : 'Help'}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={19}/></button></div>
    {type === 'standards' ? <>
      <p>Tables and rules follow the 2026 NEC. If a value isn’t in the app, it says so instead of guessing.</p>
      <p>Not included:</p>
      <ul>
        <li>Lighting loads other than offices and warehouses</li>
        <li>Single-phase and synchronous motors</li>
        <li>Conduit other than EMT, for conduit fill</li>
        <li>Demand factors for homes, hotels, motors and welders</li>
      </ul>
    </> : <>
      <p><b>One-line.</b> Add a utility source, then use Add below to build out the system. Pick any item to edit it. Results update as you type.</p>
      <p><b>Panels</b> add up the circuits and motors below them. <b>Feeders</b> and <b>motors</b> can take their fault current from upstream.</p>
      <p><b>Field.</b> Record a measured voltage drop or phase current to compare it with the design.</p>
      <p>In One-line, use PDF to print the full calculation.</p>
    </>}
  </section></div>;
}
