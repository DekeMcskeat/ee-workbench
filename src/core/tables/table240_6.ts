/**
 * NEC Table 240.6(A) — standard ampere ratings for fuses and inverse-time breakers.
 * NEC 240.4(D) — small-conductor OCPD caps (below).
 * Checked against the NEC 2026 text on 2026-12-28; see VERIFICATION.md.
 */
export const STANDARD_OCPD_SIZES: number[] = [
  10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 110, 125, 150, 175,
  200, 225, 250, 300, 350, 400, 450, 500, 600, 700, 800, 1000, 1200, 1600,
  2000, 2500, 3000, 4000, 5000, 6000,
];

/**
 * Smallest device selected automatically. 10 A is a standard rating, but a 10 A
 * branch circuit may not supply receptacles and is limited to the loads in
 * 210.23(A) (210.18 Exception No. 2). This tool does not know what a circuit
 * feeds, so it starts at 15 A, which is always permitted for the same load.
 */
export const MIN_SELECTED_OCPD = 15;

/**
 * Largest standard OCPD permitted to protect a conductor of this ampacity:
 *  - 240.4(B): the next standard size above the ampacity is allowed, but only
 *    up to 800 A (and not for multi-outlet cord-and-plug receptacle circuits,
 *    which the caller must flag).
 *  - 240.4(C): above 800 A the conductor ampacity must be at least the OCPD
 *    rating, so round DOWN.
 */
export function maxOcpdForAmpacity(conductorAmpacity: number): number | undefined {
  const atOrBelow = STANDARD_OCPD_SIZES.filter(s => s <= conductorAmpacity).pop();
  if (atOrBelow === conductorAmpacity) return atOrBelow;
  const nextUp = STANDARD_OCPD_SIZES.find(s => s > conductorAmpacity);
  return nextUp !== undefined && nextUp <= 800 ? nextUp : atOrBelow;
}

/**
 * Smallest standard OCPD that carries `designCurrent` and is permitted to
 * protect the conductor. Returns undefined when there is none, meaning the
 * conductor must be larger. Never returns a device smaller than the load.
 */
export function selectOcpd(
  designCurrent: number, conductorAmpacity: number, smallConductorCap?: number,
): { size: number; usedNextSizeUp: boolean } | undefined {
  const size = STANDARD_OCPD_SIZES.find(s => s >= Math.max(designCurrent, MIN_SELECTED_OCPD));
  const max = Math.min(maxOcpdForAmpacity(conductorAmpacity) ?? 0, smallConductorCap ?? Infinity);
  if (size === undefined || size > max) return undefined;
  return { size, usedNextSizeUp: size > conductorAmpacity };
}

/** 240.4(D) small-conductor caps (Cu). */
export const SMALL_CONDUCTOR_OCPD_CAP_CU: Record<string, number> = {
  '14': 15, '12': 20, '10': 30,
};
export const SMALL_CONDUCTOR_OCPD_CAP_AL: Record<string, number> = {
  '12': 15, '10': 25,
};
