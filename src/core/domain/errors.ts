/**
 * Domain error types. These enforce two non-negotiable spec rules at runtime:
 *   6. Conservative — unknown values must be entered by the user, never defaulted.
 *   11. No fabrication — unverified table values throw, they don't return a guess.
 */

export class MissingRequiredInputError extends Error {
  constructor(fieldName: string) {
    super(`Required input '${fieldName}' is missing.`);
    this.name = 'MissingRequiredInputError';
  }
}

export class UnverifiedTableValueError extends Error {
  constructor(tableRef: string, lookup: string, guidance: string) {
    super(`${tableRef} has no value here for ${lookup}. ${guidance}`);
    this.name = 'UnverifiedTableValueError';
  }
}

export class OutOfTableRangeError extends Error {
  constructor(tableRef: string, detail: string) {
    super(`${tableRef}: outside the table (${detail}). Use manufacturer data or an engineered calculation instead.`);
    this.name = 'OutOfTableRangeError';
  }
}

/**
 * A field/design comparison was requested but no field measurement has been
 * recorded yet. Distinct from MissingRequiredInputError (a design-calc input
 * gap) — this is specifically "nothing to compare against yet", which the UI
 * renders as a neutral "not yet verified" state rather than a fixable error.
 */
export class NoFieldMeasurementError extends Error {
  constructor(detail: string) {
    super(`[NOT YET VERIFIED] ${detail}`);
    this.name = 'NoFieldMeasurementError';
  }
}

export function requireDefined<T>(value: T | undefined | null, fieldName: string): T {
  if (value === undefined || value === null) {
    throw new MissingRequiredInputError(fieldName);
  }
  return value;
}
