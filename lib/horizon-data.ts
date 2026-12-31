import {gunzipSync,strFromU8} from 'fflate';
import archive from './horizon-snapshot.json';
import type {Publication,Actions} from './live-feed';

export type Period='short'|'medium'|'long';
export type Forecast={
  asOf:string;
  // Daily publications only contain cent-rounded plan references.
  close:number|null;
  prediction:number;
  volatility:number;
  drawdown:number;
  contributions:[string,number][];
  intercept:number;
  legacy?:number;
  plan:{buyLow:number;buyHigh:number;stop:number;tp1:number;tp2:number}|null;
  trainedThrough:string;
  h1Prediction?:number;
  equityBand?:number;
  swing?:{prediction:number;selected:boolean;band:number;reason:string};
};
type Validation={
  n:number;mae:number;baselineMae:number;hitRate:number;from:string;to:string;
  settledThrough:string;pending:number;missing:number;meanDailyIC:number|null;
};
type Series=Actions&{
  days:number;
  lookback:number;
  count:number;
  asOf:string;
  sessions?:string[];
  input?:string;
  rows:Record<string,Forecast[]>;
  concentration:Record<'10'|'20',{
    rounds:number;best:{entry:string;exit:string;netPct:number;ticker:string;points:number}|null;
  }|null>;
  backtest:Record<'10'|'20',Record<'ridge'|'momentum'|'spy',{
    status:'complete'|'missing';from?:string;to?:string;netPct?:number;maxDrawdownPct?:number;trades?:number;
  }>>;
  validation:Validation|null;
  holdout:Validation|null;
};

function unpack(): Record<Period,Series> {
  if (archive.schema!==1) throw Error('Unknown forecast format');
  const bytes=Uint8Array.from(atob(archive.payload),c=>c.charCodeAt(0));
  return JSON.parse(strFromU8(gunzipSync(bytes)));
}

export const horizons=unpack();

// Keep the audited holdout, backtest and historical rows immutable. A symbol
// missing from today's run never inherits its previous prediction as today's.
export function publishedHorizons(publication:Publication|null) {
  if (!publication||publication.asOf<=horizons.short.asOf) return horizons;
  const merged={...horizons};
  for (const period of Object.keys(horizons) as Period[]) {
    const current=publication.horizons[period];
    const rows={...horizons[period].rows};
    const ordered=[publication,...(publication.history??[])].filter(s=>s.asOf>horizons[period].asOf);
    for (const day of ordered.slice().reverse()){
      for (const [ticker,items] of Object.entries(day.horizons[period].rows))
        rows[ticker]=[...items,...(rows[ticker]??[])];
    }
    const {sessions,revision,splitVerified,splits,historyIncomplete}=publication;
    merged[period]={...horizons[period],...current,sessions,revision,splitVerified,splits,historyIncomplete,
      historyDays:ordered.map(d=>d.asOf),input:publication.version?.inputSha256,rows};
  }
  return merged;
}
