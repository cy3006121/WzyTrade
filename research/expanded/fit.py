"""Yearly Ridge and leave-one-sector-out predictions for a fixed listing panel."""
import os, sys, json, hashlib
from pathlib import Path
for name in ['OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS']:
    os.environ[name]='2'
import pandas as pd
import numpy as np
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler

if not __debug__: raise RuntimeError("Assertions must be enabled")
root=Path(__file__).parent
text=(root/'PROTOCOL.md').read_text().encode()
assert hashlib.sha256(text).hexdigest()==(root/'PROTOCOL.sha256').read_text().split()[0]
check=json.loads((root/'universe.json').read_text())
pos={d:i for i,d in enumerate(check['dates'])}

def rxy(part,col):
    # Equal weight per valid trading session within one sector.
    pair=part[['day',col,'target']].dropna()
    sizes=pair.groupby('day').size()
    v=pair.groupby('day')[[col,'target']].rank(method='average')
    v=v-v.groupby(pair.day).transform('mean')
    spread=v.pow(2).groupby(pair.day).sum()
    valid=sizes.ge(5)&spread.min(axis=1).gt(0)
    ic=(v[col]*v.target).groupby(pair.day).sum()/np.sqrt(spread[col]*spread.target)
    scores=ic[valid]
    return {'days':len(scores),'avgIC':round(float(scores.mean()),6) if len(scores) else None}

def fit(x,y,ev):
    scale=StandardScaler().fit(x)
    reg=Ridge(alpha=4000).fit(np.clip(scale.transform(x),-4,4),y)
    return reg.predict(np.clip(scale.transform(ev),-4,4))

def run(train_file,eval_file,pred_file,audit_file):
    assert not Path(pred_file).exists() and not Path(audit_file).exists()
    tr=pd.read_csv(train_file,keep_default_na=False)
    ev=pd.read_csv(eval_file,keep_default_na=False)
    ft=tr.columns[7:].tolist()
    assert ft==ev.columns[3:].tolist() and len(ft)==41
    for df in (tr,ev):
        assert not df.duplicated(['day','ticker']).any()
        assert df.day.is_monotonic_increasing and np.isfinite(df[ft].values).all()
        assert df.ticker.isin(check['symbols']).all()
    assert (tr.until.map(pos)-tr.day.map(pos)==17).all()
    assert (tr.day.map(pos)>=99).all() and np.isfinite(tr.target).all()
    sectors=sorted(tr.sector.unique())
    assert len(sectors)==11
    audit=[]; outputs=[]
    for year in range(2023,2027):
        start=str(year)+'-01-01'
        train=tr[tr.until<start]
        test=ev[ev.day.str.startswith(str(year))]
        assert train.until.max()<test.day.min() and test.day.nunique()>190
        assert test.day.map(pos).max()<=max(v for d,v in pos.items() if d.startswith(str(year)))-17
        x=train[ft].values
        y=train.target.values
        t=test[ft].values
        out=test[['day','ticker','sector']].copy()
        out['ridge']=fit(x,y,t)
        out['heldout']=np.nan
        counts={}
        for s in sectors:
            subset=train.sector.ne(s).values
            selected=test.sector.eq(s).values
            assert selected.any() and not train.loc[subset,'sector'].eq(s).any()
            assert not set(train.loc[subset,'ticker']).intersection(test.loc[selected,'ticker'])
            out.loc[selected,'heldout']=fit(x[subset],y[subset],t[selected])
            counts[s]={'training':int(subset.sum()),'test':int(selected.sum()),'symbols':int(test.loc[selected,'ticker'].nunique())}
        assert np.isfinite(out[['ridge','heldout']].values).all()
        # Lock forecasts first. Future outcomes are joined only for evaluation.
        outputs.append(out[['day','ticker','ridge','heldout']])
        paired=out.merge(tr.loc[tr.day.str.startswith(str(year)),['day','ticker','target']],on=['day','ticker'],how='left',validate='1:1')
        for sector,part in paired.groupby('sector'):
            counts[sector].update(missing=int(part.target.isna().sum()),ridge=rxy(part,'ridge'),heldout=rxy(part,'heldout'))
        audit.append(dict(year=year,trainRows=len(train),trainThrough=train.until.max(),days=int(test.day.nunique()),
             start=test.day.min(),lastSignal=test.day.max(),predictions=len(test),symbols=int(test.ticker.nunique()),sector=counts))
        print(year,len(train),len(out),train.until.max(),test.day.min(),flush=True)
        del x,y,t,train,test
    final=pd.concat(outputs,ignore_index=True)
    assert len(final)==len(ev) and (final.ticker.values==ev.ticker.values).all()
    final.to_csv(pred_file,index=False,mode='x',float_format='%.17g')
    Path(audit_file).write_text(json.dumps({'folds':audit,'fits':len(audit)*(len(sectors)+1),'model':'Ridge','alpha':4000,'features':ft,
        'uniqueScored':int(final.ticker.nunique()),'noForecast':sorted(set(check['symbols'])-set(final.ticker)),
        'predictionCount':len(final),'promote':False},indent=2,allow_nan=False)+'\n')
if __name__=='__main__':run(*sys.argv[1:])
