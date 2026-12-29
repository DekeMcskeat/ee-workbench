/**
 * NEC 240.6(A) — Standard ampere ratings for fuses and inverse-time breakers.
 * NEC 240.4(D) — Small-conductor OCPD caps (below).
 *
 * SOURCING NOTE: physically verified against a real 2017 NFPA 70 PDF — see
 * `VERIFICATION.md` ("Physical-text pass completed 2026-09-15"): exact
 * match, no discrepancies, for both 240.6(A) and 240.4(D). The check was
 * against the 2017 text, not a 2023 copy. The 2023 edition also made 10 A a
 * standard breaker rating; it is left out here, so the smallest OCPD this
 * tool selects is 15 A.
 */
export const STANDARD_OCPD_SIZES: number[] = [
  15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 110, 125, 150, 175,
  200, 225, 250, 300, 350, 400, 450, 500, 600, 700, 800, 1000, 1200, 1600,
  2000, 2500, 3000, 4000, 5000, 6000,
];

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
  const size = STANDARD_OCPD_SIZES.find(s => s >= designCurrent);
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
