/**
 * NEC Chapter 9 Tables 1, 4 (EMT), 5 (THHN/THWN/THWN-2) and 9.
 * Checked against the NEC 2026 text on 2026-12-28; see VERIFICATION.md.
 */

import { OutOfTableRangeError, UnverifiedTableValueError } from '../domain/errors';
import type { ConductorMaterial } from './table310_16';

// ---------- Table 1 — Fill percentages ----------
export function fillPercentLimit(conductorCount: number, isNipple: boolean): number {
  if (isNipple) return 0.60; // <=24in exception, no count tiering
  if (conductorCount === 1) return 0.53;
  if (conductorCount === 2) return 0.31;
  return 0.40; // 3 or more
}

// ---------- Table 4 — Conduit interior areas (in^2) at stated fill %, EMT subset ----------
// Values shown are the RAW 100% interior area; fill % is applied by the caller
// via fillPercentLimit(), not baked in here, so Table 1 and Table 4 stay
// independently traceable in the calc trace.
export interface ConduitAreaRow {
  type: 'EMT' | 'RMC' | 'PVC40';
  tradeSize: string;
  interiorArea100pct: number; // in^2
}

export const TABLE_4: ConduitAreaRow[] = [
  { type: 'EMT', tradeSize: '1/2', interiorArea100pct: 0.304 },
  { type: 'EMT', tradeSize: '3/4', interiorArea100pct: 0.533 },
  { type: 'EMT', tradeSize: '1',   interiorArea100pct: 0.864 },
  { type: 'EMT', tradeSize: '1-1/4', interiorArea100pct: 1.496 },
  { type: 'EMT', tradeSize: '1-1/2', interiorArea100pct: 2.036 },
  { type: 'EMT', tradeSize: '2',   interiorArea100pct: 3.356 }, // 40% fill = 1.342 in^2 -- used in V5
  { type: 'EMT', tradeSize: '2-1/2', interiorArea100pct: 5.858 },
  { type: 'EMT', tradeSize: '3',   interiorArea100pct: 8.846 },
];

export function conduitInteriorArea(type: ConduitAreaRow['type'], tradeSize: string): number {
  const row = TABLE_4.find(r => r.type === type && r.tradeSize === tradeSize);
  if (!row) throw new OutOfTableRangeError('NEC Chapter 9 Table 4', `${type} trade size '${tradeSize}' not in verified subset`);
  return row.interiorArea100pct;
}

// ---------- Table 5 — Conductor areas (in^2), THHN/THWN-2 column ----------
export const TABLE_5_THHN: Record<string, number> = {
  '14': 0.0097, '12': 0.0133, '10': 0.0211, '8': 0.0366, '6': 0.0507,
  '4': 0.0824, '3': 0.0973, '2': 0.1158, '1': 0.1562, '1/0': 0.1855,
  '2/0': 0.2223, '3/0': 0.2679, '4/0': 0.3237, '250': 0.3970, '300': 0.4608,
  '350': 0.5242, '400': 0.5863, '500': 0.7073, '600': 0.8676, '750': 1.0496,
  '1000': 1.3478,
};

export function conductorAreaThhn(size: string): number {
  const a = TABLE_5_THHN[size];
  if (a === undefined) throw new OutOfTableRangeError('NEC Chapter 9 Table 5', `THHN size '${size}' not in verified subset`);
  return a;
}

// ---------- Table 9 — AC resistance & reactance, ohms/1000ft, 75C baseline ----------
// Checked against the NEC 2026 text on 2026-12-28; see VERIFICATION.md.
// PVC and aluminum conduit share a reactance column but not a resistance column:
// in aluminum conduit R is up to 28% higher for large conductors.
interface Table9Row {
  size: string;
  material: ConductorMaterial;
  rPvc: number;
  rAl: number;
  rSteel: number;
  xPvc: number;
  xSteel: number;
}

/** Raceway as stored in saved projects: true = steel, false = PVC / nonmetallic, 'aluminum' = aluminum conduit. */
export type Raceway = boolean | 'aluminum';

/** Temperature coefficient of resistance per °C at 75°C, Chapter 9 Table 8 Note 2. */
export const RESISTANCE_TEMP_COEFFICIENT: Record<ConductorMaterial, number> = { Cu: 0.00323, Al: 0.0033 };

export const TABLE_9: Table9Row[] = [
  { size: '14',  material: 'Cu', rPvc: 3.1,   rAl: 3.1, rSteel: 3.1,   xPvc: 0.058, xSteel: 0.073 },
  { size: '12',  material: 'Cu', rPvc: 2.0,   rAl: 2.0, rSteel: 2.0,   xPvc: 0.054, xSteel: 0.068 },
  { size: '10',  material: 'Cu', rPvc: 1.2,   rAl: 1.2, rSteel: 1.2,   xPvc: 0.050, xSteel: 0.063 },
  { size: '8',   material: 'Cu', rPvc: 0.78,  rAl: 0.78, rSteel: 0.78,  xPvc: 0.052, xSteel: 0.065 },
  { size: '6',   material: 'Cu', rPvc: 0.49,  rAl: 0.49, rSteel: 0.49,  xPvc: 0.051, xSteel: 0.064 },
  { size: '4',   material: 'Cu', rPvc: 0.31,  rAl: 0.31, rSteel: 0.31,  xPvc: 0.048, xSteel: 0.060 },
  { size: '3',   material: 'Cu', rPvc: 0.25,  rAl: 0.25, rSteel: 0.25,  xPvc: 0.047, xSteel: 0.059 },
  { size: '2',   material: 'Cu', rPvc: 0.19,  rAl: 0.20, rSteel: 0.20,  xPvc: 0.045, xSteel: 0.057 },
  { size: '1',   material: 'Cu', rPvc: 0.15,  rAl: 0.16, rSteel: 0.16,  xPvc: 0.046, xSteel: 0.057 },
  { size: '1/0', material: 'Cu', rPvc: 0.12,  rAl: 0.13, rSteel: 0.12,  xPvc: 0.044, xSteel: 0.055 },
  { size: '2/0', material: 'Cu', rPvc: 0.10,  rAl: 0.10, rSteel: 0.10,  xPvc: 0.043, xSteel: 0.054 },
  { size: '3/0', material: 'Cu', rPvc: 0.077, rAl: 0.082, rSteel: 0.079, xPvc: 0.042, xSteel: 0.052 },
  { size: '4/0', material: 'Cu', rPvc: 0.062, rAl: 0.067, rSteel: 0.063, xPvc: 0.041, xSteel: 0.051 },
  { size: '250', material: 'Cu', rPvc: 0.052, rAl: 0.057, rSteel: 0.054, xPvc: 0.041, xSteel: 0.052 },
  { size: '300', material: 'Cu', rPvc: 0.044, rAl: 0.049, rSteel: 0.045, xPvc: 0.041, xSteel: 0.051 },
  { size: '350', material: 'Cu', rPvc: 0.038, rAl: 0.043, rSteel: 0.039, xPvc: 0.040, xSteel: 0.050 },
  { size: '400', material: 'Cu', rPvc: 0.033, rAl: 0.038, rSteel: 0.035, xPvc: 0.040, xSteel: 0.049 },
  { size: '500', material: 'Cu', rPvc: 0.027, rAl: 0.032, rSteel: 0.029, xPvc: 0.039, xSteel: 0.048 },
  { size: '600', material: 'Cu', rPvc: 0.023, rAl: 0.028, rSteel: 0.025, xPvc: 0.039, xSteel: 0.048 },
  { size: '750', material: 'Cu', rPvc: 0.019, rAl: 0.024, rSteel: 0.021, xPvc: 0.038, xSteel: 0.048 },
  { size: '1000', material: 'Cu', rPvc: 0.015, rAl: 0.019, rSteel: 0.018, xPvc: 0.037, xSteel: 0.046 },

  { size: '12',  material: 'Al', rPvc: 3.2,   rAl: 3.2, rSteel: 3.2,   xPvc: 0.054, xSteel: 0.068 },
  { size: '10',  material: 'Al', rPvc: 2.0,   rAl: 2.0, rSteel: 2.0,   xPvc: 0.050, xSteel: 0.063 },
  { size: '8',   material: 'Al', rPvc: 1.3,   rAl: 1.3, rSteel: 1.3,   xPvc: 0.052, xSteel: 0.065 },
  { size: '6',   material: 'Al', rPvc: 0.81,  rAl: 0.81, rSteel: 0.81,  xPvc: 0.051, xSteel: 0.064 },
  { size: '4',   material: 'Al', rPvc: 0.51,  rAl: 0.51, rSteel: 0.51,  xPvc: 0.048, xSteel: 0.060 },
  { size: '3',   material: 'Al', rPvc: 0.40,  rAl: 0.41, rSteel: 0.40,  xPvc: 0.047, xSteel: 0.059 },
  { size: '2',   material: 'Al', rPvc: 0.32,  rAl: 0.32, rSteel: 0.32,  xPvc: 0.045, xSteel: 0.057 },
  { size: '1',   material: 'Al', rPvc: 0.25,  rAl: 0.26, rSteel: 0.25,  xPvc: 0.046, xSteel: 0.057 },
  { size: '1/0', material: 'Al', rPvc: 0.20,  rAl: 0.21, rSteel: 0.20,  xPvc: 0.044, xSteel: 0.055 },
  { size: '2/0', material: 'Al', rPvc: 0.16,  rAl: 0.16, rSteel: 0.16,  xPvc: 0.043, xSteel: 0.054 },
  { size: '3/0', material: 'Al', rPvc: 0.13,  rAl: 0.13, rSteel: 0.13,  xPvc: 0.042, xSteel: 0.052 },
  { size: '4/0', material: 'Al', rPvc: 0.10,  rAl: 0.11, rSteel: 0.10,  xPvc: 0.041, xSteel: 0.051 },
  { size: '250', material: 'Al', rPvc: 0.085, rAl: 0.090, rSteel: 0.086, xPvc: 0.041, xSteel: 0.052 },
  { size: '300', material: 'Al', rPvc: 0.071, rAl: 0.076, rSteel: 0.072, xPvc: 0.041, xSteel: 0.051 },
  { size: '350', material: 'Al', rPvc: 0.061, rAl: 0.066, rSteel: 0.063, xPvc: 0.040, xSteel: 0.050 },
  { size: '400', material: 'Al', rPvc: 0.054, rAl: 0.059, rSteel: 0.055, xPvc: 0.040, xSteel: 0.049 },
  { size: '500', material: 'Al', rPvc: 0.043, rAl: 0.048, rSteel: 0.045, xPvc: 0.039, xSteel: 0.048 },
  { size: '600', material: 'Al', rPvc: 0.036, rAl: 0.041, rSteel: 0.038, xPvc: 0.039, xSteel: 0.048 },
  { size: '750', material: 'Al', rPvc: 0.029, rAl: 0.034, rSteel: 0.031, xPvc: 0.038, xSteel: 0.048 },
  { size: '1000', material: 'Al', rPvc: 0.023, rAl: 0.027, rSteel: 0.025, xPvc: 0.037, xSteel: 0.046 },
];

export function hasTable9Row(size: string, material: ConductorMaterial): boolean {
  return TABLE_9.some(r => r.size === size && r.material === material);
}

export function lookupTable9(size: string, material: ConductorMaterial, raceway: Raceway): { r: number; x: number } {
  const row = TABLE_9.find(r => r.size === size && r.material === material);
  if (!row) {
    const verified = TABLE_9.filter(r => r.material === material).map(r => r.size).join(',');
    throw new UnverifiedTableValueError(
      'NEC Chapter 9 Table 9',
      `size '${size}'`,
      `Only ${verified} kcmil ${material} are verified. Import a table override or verify against NEC 2026 Chapter 9 Table 9 before proceeding.`
    );
  }
  if (raceway === true) return { r: row.rSteel, x: row.xSteel };
  return { r: raceway === 'aluminum' ? row.rAl : row.rPvc, x: row.xPvc };
}
