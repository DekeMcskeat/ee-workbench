/** One-line diagram symbols, drawn to match the ones on a printed one-line. */
import type { ReactNode } from 'react';
import type { NodeType } from '../../src/core/domain/node';

const SHAPES: Record<NodeType, ReactNode> = {
  utility: <><circle cx="10" cy="10" r="7"/><path d="M6 10c1.3-3.2 2.7-3.2 4 0s2.7 3.2 4 0"/></>,
  transformer: <><circle cx="10" cy="7" r="4.6"/><circle cx="10" cy="13" r="4.6"/></>,
  panel: <><rect x="3.5" y="3" width="13" height="14"/><path d="M10 5.5v9M6 8h4M10 10h4M6 12h4"/></>,
  feeder: <path d="M10 2v16M6.5 11.5l7-3M6.5 14l7-3M6.5 9l7-3"/>,
  motor: <><circle cx="10" cy="10" r="7"/><path d="M7 13V7.2l3 4 3-4V13"/></>,
  load: <><path d="M10 2v10"/><path d="M6 11.5h8L10 18z"/></>,
};

export const NodeSymbol = ({ type, size = 18 }: { type: NodeType; size?: number }) => (
  <svg className="node-symbol" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">{SHAPES[type]}</svg>
);
