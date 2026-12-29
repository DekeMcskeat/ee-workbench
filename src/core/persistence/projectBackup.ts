/**
 * Project backup — one project (tree, inputs, field measurements) as a JSON
 * file. Projects otherwise live only in this browser's IndexedDB, so clearing
 * site data or deleting a project would lose them for good.
 *
 * Importing always creates a NEW project with fresh ids; it never overwrites
 * one. Field-view links from the original therefore don't resolve in the copy.
 */
import { db, hasIndexedDb, migrateFromLocalStorageOnce } from './db';
import { getProject, type Project, type ProjectBranding } from './projectStore';
import { listNodesForProject } from './nodeStore';
import { listFieldChecksForProject } from './fieldCheckStore';
import { ALLOWED_CHILDREN, type NodeType, type OneLineNode } from '../domain/node';
import type { FieldCheck } from '../domain/fieldCheck';

const FORMAT = 'ee-workbench-project';
const VERSION = 1;

export interface ProjectBackup {
  format: typeof FORMAT;
  version: typeof VERSION;
  exportedAt: string;
  project: { name: string; branding?: ProjectBranding };
  nodes: OneLineNode[];
  fieldChecks: FieldCheck[];
}

export function buildProjectBackup(project: Project, nodes: OneLineNode[], fieldChecks: FieldCheck[]): ProjectBackup {
  return {
    format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(),
    project: { name: project.name, ...(project.branding ? { branding: project.branding } : {}) },
    // Results are derived data, and may come from an older engine: recomputed, not backed up.
    nodes: nodes.map(n => ({ ...n, result: null })),
    fieldChecks,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Parses and validates a backup file. Throws a readable error rather than importing part of a damaged one. */
export function parseProjectBackup(text: string): ProjectBackup {
  const bad = (why: string) => new Error(`This backup can't be imported: ${why}.`);
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw bad('it is not valid JSON'); }
  if (!isObject(raw) || raw.format !== FORMAT) throw bad('it is not an EE Workbench project backup');
  if (raw.version !== VERSION) throw bad(`it uses backup version ${String(raw.version)}, and this app reads version ${VERSION}`);
  if (!isObject(raw.project) || !isText(raw.project.name)) throw bad('the project name is missing');
  const { branding } = raw.project;
  if (branding !== undefined && (!isObject(branding) || Object.values(branding).some(v => v !== undefined && typeof v !== 'string'))) throw bad('the report branding is damaged');
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.fieldChecks)) throw bad('the node or measurement list is missing');

  const byId = new Map<string, OneLineNode>();
  for (const n of raw.nodes) {
    if (!isObject(n) || !isText(n.id) || !isText(n.name) || !isObject(n.data) || !Number.isFinite(n.order)
      || typeof n.type !== 'string' || !Object.keys(ALLOWED_CHILDREN).includes(n.type)) throw bad('a node is damaged');
    if (byId.has(n.id)) throw bad('two nodes share an id');
    byId.set(n.id, n as unknown as OneLineNode);
  }
  // Every node must hang from a root through allowed links (this also rules out loops).
  const reachable = new Set<string>();
  const visit = (parentId: string | null, allowed: NodeType[]) => {
    for (const n of byId.values()) {
      if (n.parentId !== parentId) continue;
      if (!allowed.includes(n.type)) throw bad(`"${n.name}" is in a place its type doesn't allow`);
      reachable.add(n.id);
      visit(n.id, ALLOWED_CHILDREN[n.type]);
    }
  };
  visit(null, ['utility']);
  if (reachable.size !== byId.size) throw bad('some nodes are not connected to a source');

  for (const c of raw.fieldChecks) {
    if (!isObject(c) || !isText(c.nodeId) || !byId.has(c.nodeId) || !isText(c.subToolId) || !isText(c.timestamp)
      || Number.isNaN(Date.parse(c.timestamp)) || (c.note !== undefined && typeof c.note !== 'string')
      || !isObject(c.measured) || !Object.values(c.measured).every(v => Number.isFinite(v))) throw bad('a field measurement is damaged');
  }
  return raw as unknown as ProjectBackup;
}

/** The backup's rows, re-keyed for a new project. */
export function rekeyBackup(backup: ProjectBackup, projectId: string, newId: () => string): { nodes: OneLineNode[]; fieldChecks: FieldCheck[] } {
  const ids = new Map(backup.nodes.map(n => [n.id, newId()]));
  return {
    nodes: backup.nodes.map(n => ({ ...n, id: ids.get(n.id)!, projectId, parentId: n.parentId === null ? null : ids.get(n.parentId)!, result: null })),
    fieldChecks: backup.fieldChecks.map(c => ({ ...c, id: newId(), projectId, nodeId: ids.get(c.nodeId)! })),
  };
}

export async function exportProjectBackup(projectId: string): Promise<ProjectBackup> {
  const project = await getProject(projectId);
  if (!project) throw new Error('That project no longer exists.');
  return buildProjectBackup(project, await listNodesForProject(projectId), await listFieldChecksForProject(projectId));
}

export async function importProjectBackup(text: string): Promise<Project> {
  const backup = parseProjectBackup(text);
  if (!hasIndexedDb()) throw new Error('This browser has no storage available to import into.');
  await migrateFromLocalStorageOnce();
  const newId = () => crypto.randomUUID?.() ?? `i_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const now = new Date().toISOString();
  const project: Project = { id: newId(), name: `${backup.project.name} (imported)`, createdAt: now, updatedAt: now, branding: backup.project.branding };
  const rows = rekeyBackup(backup, project.id, newId);
  await db.transaction('rw', db.projects, db.nodes, db.fieldChecks, async () => {
    await db.projects.add(project);
    await db.nodes.bulkAdd(rows.nodes);
    await db.fieldChecks.bulkAdd(rows.fieldChecks);
  });
  return project;
}
