import pickle,sys; from lab import *; import datetime as DT; from zoneinfo import ZoneInfo
from fc import Y; K=[1,1.5,2.1,2.6,4]; NY=ZoneInfo('America/New_York')
def nyh(t): h=np.floor(t/3600).astype(np.int64); u,i=np.unique(h,return_inverse=True); return np.array([DT.datetime.fromtimestamp(int(x)*3600,NY).hour for x in u])[i]
for g in ('IDX','MET','FX'):
    S=pickle.load(open(f'S_{g}.pkl','rb')); mk=list(S); cat=lambda n:np.concatenate([S[k][n] for k in mk]); t=cat('t');em=cat('em');r0=cat('r0');r1=cat('r1');c=cat('c');tf=cat('tf'); mi=np.concatenate([[i]*len(S[k]['t']) for i,k in enumerate(mk)]); h=nyh(t); cl=(h<16)|(h>=19); ok=cl&~np.isnan(em[:,0])
    for nm,w in (('BUILD 2017-2020',ok&(t<Y(2021))),):
        print(f'\n## {g} {nm} setups {w.sum()}'); 
        for f in (60,300,900,3600):
            q=w&(tf==f); 
            if q.sum()<500: continue
            print(f' {f//60:3d}m n={q.sum()} net all 2.6R {r1[q,3].mean():+.3f} | with spread<10% {show(r1[q&(c<.1),3],t[q&(c<.1)])} | corr with result',' '.join(f'{HZ}m {np.corrcoef(em[q,i],r0[q,3])[0,1]:+.3f}' for i,HZ in enumerate((15,60,240))))
            for i,HZ in ((0,15),(1,60)):
                for th in (0,.05,.1): u=q&(em[:,i]-c>th); print(f'      {HZ}m move minus cost > {th}:',f'1R {show(r1[u,0],t[u])} | 2.6R {show(r1[u,3],t[u])[9:]}' if u.sum()>40 else f'n={u.sum()}')
