/** Turns the small LaTeX subset used in calculation traces into readable text. */
export interface FormulaPart { text: string; sub: boolean }

const SYMBOLS: Record<string, string> = {
  times: '×', cdot: '·', le: '≤', mid: 'or', theta: 'θ', alpha: 'α', Delta: 'Δ', Sigma: 'Σ', sum: 'Σ',
  cos: 'cos ', sin: 'sin ', tan: 'tan ', min: 'min', max: 'max',
};
const OPEN = '\u0001';
const CLOSE = '\u0002';

export function formulaParts(latex: string): FormulaPart[] {
  const text = latex
    .replace(/\\%/g, '%')
    .replace(/\^(?:2|\{2\})/g, '²')
    .replace(/\\text\{([^{}]*)\}/g, '$1')
    .replace(/\\([A-Za-z]+)/g, (whole, name: string) => SYMBOLS[name] ?? (name === 'sqrt' ? whole : name))
    .replace(/_\{([^{}]*)\}/g, `${OPEN}$1${CLOSE}`)
    .replace(/_([A-Za-z0-9])/g, `${OPEN}$1${CLOSE}`)
    .replace(/\\sqrt\{([^{}]*)\}/g, '√($1)')
    .replace(/\\ /g, ' ')
    .replace(/ {2,}/g, ' ');
  return text.split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`)).filter(Boolean)
    .map(t => (t.startsWith(OPEN) ? { text: t.slice(1, -1), sub: true } : { text: t, sub: false }));
}

/** For PDF and CSV, which can't draw subscripts: I_design = 1.25 I_cont. */
export const plainFormula = (latex: string): string => formulaParts(latex).map(p => (p.sub ? `_${p.text}` : p.text)).join('');

/** Six significant figures is plenty to follow a step by hand. The calculation itself is never rounded. */
export const stepValue = (value: number | string): string =>
  typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value) ? String(Number(value.toPrecision(6))) : String(value);
