import { describe, it, expect } from 'vitest';
import { resultStatus } from './resultStatus';
import { runSubTool, NODE_TOOLS } from './nodeTools';
import type { OneLineNode } from '../../src/core/domain/node';

describe('resultStatus', () => {
  it('uses the most serious warning, and ignores info', () => {
    expect(resultStatus([]).className).toBe('pass');
    expect(resultStatus([{ level: 'info', message: '' }]).className).toBe('pass');
    expect(resultStatus([{ level: 'info', message: '' }, { level: 'warning', message: '' }]).className).toBe('warn');
    expect(resultStatus([{ level: 'warning', message: '' }, { level: 'violation', message: '' }]).className).toBe('danger');
    expect(resultStatus([], true).className).toBe('warn');
  });

  it('an inadequate interrupting rating is a violation, end to end', () => {
    // 20 kA, 100 ft, C=20,000, 480 V -> about 14.7 kA at the device; a 10 kA device is not enough.
    const feeder: OneLineNode = {
      id: 'f', projectId: 'p', parentId: null, type: 'feeder', name: 'F', order: 0, result: null, createdAt: '', updatedAt: '',
      data: { scc: { upstreamIsc: '20000', lineToLineVoltage: '480', conductorConstantC: '20000', lengthFt: '100', parallelSets: '1', deviceInterruptingRating: '10000' } },
    };
    const out = runSubTool(NODE_TOOLS.feeder.find(t => t.id === 'scc')!, feeder, [feeder]);
    expect(resultStatus(out.warnings).label).toBe('Violation');
  });
});
