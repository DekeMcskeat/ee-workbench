import type { CalcWarning } from '../../src/core/domain/trace';

export interface ResultStatus { label: string; className: 'pass' | 'warn' | 'danger' }

/**
 * The badge on a result card. It must reflect the calculation's own warnings:
 * a green badge over a code violation (e.g. a device whose interrupting rating
 * is too low) is worse than no badge at all. "No warnings" is deliberately
 * not "pass" or "compliant" — it only says nothing was flagged.
 */
export function resultStatus(warnings: CalcWarning[], metricDanger = false): ResultStatus {
  if (warnings.some(w => w.level === 'violation')) return { label: 'Violation', className: 'danger' };
  if (metricDanger || warnings.some(w => w.level === 'warning')) return { label: 'Review', className: 'warn' };
  return { label: 'No warnings', className: 'pass' };
}
