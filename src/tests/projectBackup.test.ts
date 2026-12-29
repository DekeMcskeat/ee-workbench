import { describe, it, expect } from 'vitest';
import { buildProjectBackup, parseProjectBackup, rekeyBackup } from '../core/persistence/projectBackup';
import type { OneLineNode } from '../core/domain/node';
import type { FieldCheck } from '../core/domain/fieldCheck';

const node = (id: string, parentId: string | null, type: OneLineNode['type'], over: Partial<OneLineNode> = {}): OneLineNode =>
  ({ id, projectId: 'p', parentId, type, name: id, order: 0, data: {}, result: { stale: 1 }, createdAt: '', updatedAt: '', ...over });
const check: FieldCheck = { id: 'c', projectId: 'p', nodeId: 'f', subToolId: 'conductor', timestamp: '2026-09-15T12:00:00.000Z', measured: { pctVd: 2 } };
const project = { id: 'p', name: 'Job', createdAt: '', updatedAt: '', branding: { firmName: 'Acme' } };
const backup = () => buildProjectBackup(project, [node('u', null, 'utility'), node('f', 'u', 'feeder', { data: { lengthFt: '9' } })], [check]);

describe('project backup', () => {
  it('round-trips the tree, inputs and measurements under new ids, without cached results', () => {
    const parsed = parseProjectBackup(JSON.stringify(backup()));
    let n = 0;
    const { nodes, fieldChecks } = rekeyBackup(parsed, 'new', () => `id${n++}`);
    expect(parsed.project).toEqual({ name: 'Job', branding: { firmName: 'Acme' } });
    expect(nodes.map(x => [x.id, x.parentId, x.projectId, x.result])).toEqual([['id0', null, 'new', null], ['id1', 'id0', 'new', null]]);
    expect(nodes[1].data).toEqual({ lengthFt: '9' });
    expect(fieldChecks[0]).toMatchObject({ projectId: 'new', nodeId: 'id1', measured: { pctVd: 2 } });
  });

  it('rejects files it cannot import whole', () => {
    const b = backup();
    const bad: [unknown, RegExp][] = [
      [{ hello: 1 }, /not an EE Workbench/],
      [{ ...b, version: 2 }, /version 2/],
      [{ ...b, nodes: [node('u', null, 'utility'), node('f', 'gone', 'feeder')] }, /not connected/],
      [{ ...b, nodes: [node('f', 'l', 'feeder'), node('l', 'f', 'panel')], fieldChecks: [] }, /not connected/],
      [{ ...b, nodes: [node('u', null, 'utility'), node('l', 'u', 'load')], fieldChecks: [] }, /doesn't allow/],
      [{ ...b, fieldChecks: [{ ...check, measured: { pctVd: 'x' } }] }, /measurement is damaged/],
    ];
    expect(() => parseProjectBackup('{')).toThrow(/not valid JSON/);
    for (const [value, message] of bad) expect(() => parseProjectBackup(JSON.stringify(value))).toThrow(message);
  });
});
