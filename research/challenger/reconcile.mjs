// Offline parity check. No labels, tuning, network or forecast output.
import {specs} from '../horizons/model.mjs';
import {frozenModels,panel,pairedForecast,reconcileH1} from './shadow.mjs';
import {hash,loadPanel,readJSON,root} from './data.mjs';

const frozen=loadPanel(),report=readJSON(root+'results.json');
const dates=frozen.dates.slice(-253);
const histories={SPY:frozen.spy.slice(-253)};
for(const [ticker,bars] of frozen.pool)histories[ticker]=bars.slice(-253).filter(Boolean);
const models=frozenModels(),observations=pairedForecast(panel(dates,histories),models);
reconcileH1(dates,histories,observations);
for(const p of Object.keys(specs)){
  const saved=observations[p].map(r=>[r.ticker,r.baseline,{
    ['equity'+models[p].equity.design]:r.equity,
    ['swing'+models[p].swing.design]:r.swing
  }]);
  const latest=report.periods[p].latest;
  if(latest.date!==dates.at(-1)||saved.length!==latest.coverage||
    hash(JSON.stringify(saved))!==latest.forecastSha256)throw Error('Frozen prediction mismatch '+p);
  console.log(latest.date,p,saved.length,'H1 scores, plans and frozen paired predictions OK');
}
