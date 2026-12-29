/**
 * NEC 2026 Article 120 Part III demand factors for buildings other than homes
 * (Article 220 in the 2023 edition). Read from the 2026 text on 2026-12-29;
 * see VERIFICATION.md. Tables for dwellings and hotels are not included.
 */

/** Table 120.47: general-use receptacles. First 10 kVA at 100%, the rest at 50%. */
export const receptacleDemandVa = (va: number): number => Math.min(va, 10_000) + Math.max(0, va - 10_000) * 0.5;

/** Table 120.45, warehouses (storage): general lighting. First 12,500 VA at 100%, the rest at 50%. */
export const warehouseLightingDemandVa = (va: number): number => Math.min(va, 12_500) + Math.max(0, va - 12_500) * 0.5;

/** Table 120.56: commercial kitchen equipment, by number of units. */
export function kitchenDemandFactor(units: number): number {
  if (units <= 2) return 1;
  return { 3: 0.9, 4: 0.8, 5: 0.7 }[units] ?? 0.65;
}

/** 120.56: never less than the two largest units added together. */
export function kitchenDemandVa(units: number[]): number {
  const total = units.reduce((s, v) => s + v, 0);
  const [a = 0, b = 0] = [...units].sort((x, y) => y - x);
  return Math.max(total * kitchenDemandFactor(units.length), a + b);
}
