import {gunzipSync,strFromU8} from 'fflate';
import archive from './horizon-snapshot.json';

export type Period='short'|'medium'|'long';
export type Forecast={
  asOf:string;
  close:number;
  prediction:number;
  volatility:number;
  drawdown:number;
  contributions:[string,number][];
  intercept:number;
  legacy?:number;
  plan:{buyLow:number;buyHigh:number;stop:number;tp1:number;tp2:number}|null;
  trainedThrough:string;
};
type Validation={
  n:number;mae:number;baselineMae:number;hitRate:number;from:string;to:string;
  settledThrough:string;pending:number;missing:number;meanDailyIC:number|null;
};
type Series={
  days:number;
  lookback:number;
  count:number;
  asOf:string;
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
