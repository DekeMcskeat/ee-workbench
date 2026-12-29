import { TABLE_120_42_A } from '../../src/core/calc/loadCalc';
import type { Raceway } from '../../src/core/tables/chapter9';

export const sizes = ['14', '12', '10', '8', '6', '4', '3', '2', '1', '1/0', '2/0', '3/0', '4/0', '250', '300', '350', '400', '500', '600', '750', '1000'];
export const allSizes = sizes;
export const motorVoltages = ['115', '200', '208', '230', '460', '575'];
export const tempRatings = ['60', '75', '90'];
export const materials = [{ value: 'Cu', label: 'Copper (Cu)' }, { value: 'Al', label: 'Aluminum (Al)' }];
export const occupancies = [
  { value: 'office', label: `Office (${TABLE_120_42_A.office} VA/ft²)` },
  { value: 'warehouse_storage', label: `Warehouse / storage (${TABLE_120_42_A.warehouse_storage} VA/ft²)` },
];
/** Form values; 'false' and 'true' are kept so saved projects still load. */
export const raceways = [
  { value: 'false', label: 'PVC / nonmetallic' },
  { value: 'aluminum', label: 'Aluminum' },
  { value: 'true', label: 'Steel / magnetic' },
];
export const parseRaceway = (value: string): Raceway => (value === 'aluminum' ? 'aluminum' : value === 'true');
