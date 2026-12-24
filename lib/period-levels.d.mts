import type { Bar } from './market';
import type { Period } from './period-horizons.mjs';

export type Duration = 'medium'|'long';
export type Plan = {
  ticker: string; name: string; period: Duration; asOf: string; close: number;
  score: number; summary: string; risks: string[]; reasons: string[];
  buyLow: number; buyHigh: number; tp1: number; tp2: number; stop: number; rr: number;
  waitDays: number; holdMonths: number; review: string; reportEnd: string | null;
};
export type Progress = {
  status: 'PENDING'|'ACTIVE'|'HIT_SL'|'HIT_TP1'|'HIT_TP2'|'EXPIRED'|'CANCELLED'|'UNAVAILABLE';
  asOf: string | null; entryDate: string | null; exitDate: string | null; deadline: string | null;
  entryPrice: number | null; exitPrice: number | null; returnPct: number | null;
  waitLeft: number | null; last: number | null;
};
export function makePlan(analysis: {
  ticker: string; name: string; asOf: string; close: number; expectedDate: string;
  history: Bar[]; medium: Period; long: Period; reportEnd: string | null;
}, period: Duration): Plan | null;
export function followPlan(plan: Plan, bars: Bar[], days: string[]): Progress;
