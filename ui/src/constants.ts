import { TABLE_220_42_A } from '../../src/core/calc/loadCalc';

export const sizes = ['14', '12', '10', '8', '6', '4', '3', '2', '1', '1/0', '2/0', '3/0', '4/0', '250', '300', '350', '400', '500', '600', '750', '1000'];
export const allSizes = sizes;
export const motorVoltages = ['115', '200', '208', '230', '460', '575'];
export const tempRatings = ['60', '75', '90'];
export const materials = [{ value: 'Cu', label: 'Copper (Cu)' }, { value: 'Al', label: 'Aluminum (Al)' }];
export const occupancies = [
  { value: 'office', label: `Office (${TABLE_220_42_A.office} VA/ft²)` },
  { value: 'warehouse_storage', label: `Warehouse / storage (${TABLE_220_42_A.warehouse_storage} VA/ft²)` },
];
