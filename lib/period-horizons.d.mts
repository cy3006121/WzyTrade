import type { Bar } from './market';

export type Financials = {
  year: string; filed: string;
  revenueGrowth: number; operatingMargin: number; cashMargin: number;
};
export type Period = {
  state: 'ready' | 'insufficient';
  label: string;
  summary: string;
  score: number | null;
  metrics: { label: string; value: string; note: string; score: number; weight: number }[];
  risks: string[];
  review: string;
};
export function analyzeSymbol(input: {
  ticker: string; bars: Bar[]; spy: Bar[]; financials?: Financials | null;
}): Record<'short' | 'medium' | 'long', Period>;
