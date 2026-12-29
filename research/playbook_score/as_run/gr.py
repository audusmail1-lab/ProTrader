import sys,warnings; warnings.filterwarnings('ignore'); from feat import *; import lightgbm as lgb,time,datetime as DT,pickle,fc
from zoneinfo import ZoneInfo
Y=fc.Y; HZ=fc.HZ; G=dict(IDX=['NAS','SPX','DAX','UKX'],MET=['XAU','XAG'],FX=['EUR','GBP','JPY','AUD','CAD','CHF','NZD','EJ','GJ','EG']); LEAD=['EUR','JPY','XAU','NAS']; g=sys.argv[1]; MK=G[g]; st_=15 if g=='FX' else 5
def lead():
    out={}
    for k in LEAD:
        b=bars(k); t=b[:,0]; lc=np.log(b[:,4]); v=ema(np.abs(np.diff(lc,prepend=lc[0])),1440)+1e-7; out[k]=(t+60,np.column_stack([(lc-np.log(b[np.maximum(np.arange(len(t))-n,0),4]))/(v*np.sqrt(n)) for n in (5,30,240)]).astype(np.float32))
    return out
LD=lead()
def cr(k,tt):
    o=[]
    for q in LEAD:
        a,z=LD[q]; j=np.searchsorted(a,tt,side='right')-1; ok=(j>=0)&(tt-a[np.maximum(j,0)]<=300)&(q!=k); o.append(np.where(ok[:,None],z[np.maximum(j,0)],0))
    return np.column_stack(o).astype(np.float32)
def panel(k):
    b=bars(k); t=b[:,0]; ix=np.flatnonzero(((t//60)%st_==st_-1)&(np.arange(len(t))>30000)&(t<Y(2024))); F=fc.base(k,ix); lc=np.log(b[:,4]); v=ema(np.abs(np.diff(lc,prepend=lc[0])),1440)[ix]+1e-7; y=[]
    for h in HZ: j=np.minimum(np.searchsorted(t,t[ix]+h*60),len(t)-1); r=(lc[j]-lc[ix])/(v*np.sqrt(h)); r[(t[j]-t[ix]>h*60+600)]=np.nan; y.append(np.clip(r,-6,6))
    return np.column_stack(list(F.values())+[cr(k,t[ix]+60)]).astype(np.float32),t[ix]+60,np.column_stack(y).astype(np.float32),list(F)
t0=time.time(); PS=[panel(k) for k in MK]; X=np.concatenate([p[0] for p in PS]);t=np.concatenate([p[1] for p in PS]);y=np.concatenate([p[2] for p in PS]); del PS; print(g,X.shape,f'{time.time()-t0:.0f}s',flush=True)
S={}
for k in MK:
    D=build(k); E=ev(k); E=E[(E[:,I['t']]<Y(2024))&(E[:,I['m']]>30000)]; w=E[:,0]<2; E=E[w]; m=E[:,I['m']].astype(int); F=fc.base(k,m); Z=np.column_stack(list(F.values())+[cr(k,E[:,I['t']])]).astype(np.float32); lc=np.log(bars(k)[:,4]); v=ema(np.abs(np.diff(lc,prepend=lc[0])),1440)[m]+1e-7
    S[k]=dict(Z=Z,t=E[:,I['t']],d=E[:,I['d']],v=v,rk=np.abs(E[:,I['c']]-E[:,I['s']])/E[:,I['c']],r0=D['r0'][w],r1=D['r1'][w],c=D['cost'][w],X=D['X'][w],ex=D['ex'][w],tf=E[:,1],tpl=E[:,0],p=np.full((len(E),3),np.nan),names=list(D['names']))
P=dict(objective='l2',learning_rate=.06,num_leaves=31,min_data_in_leaf=4000,feature_fraction=.5,bagging_fraction=.3,bagging_freq=1,lambda_l2=100,verbose=-1,num_threads=2,max_bin=63,force_col_wise=True)
for yy in range(2017,2024):
    for mo in (1,7):
        a0=Y(yy,mo); b0=Y(yy+(mo==7),7 if mo==1 else 1); B=(t>=a0)&(t<b0); r=[]
        for h in range(3):
            A=(t<a0-HZ[h]*60)&~np.isnan(y[:,h]); m=lgb.train(dict(P,seed=1),lgb.Dataset(X[A],y[A,h]),80); q=B&~np.isnan(y[:,h]); r.append(np.corrcoef(m.predict(X[q]),y[q,h])[0,1])
            for k in MK: s=S[k]; w=(s['t']>=a0)&(s['t']<b0); s['p'][w,h]=m.predict(s['Z'][w])*s['d'][w]
        print(g,yy,mo,'corr',' '.join(f'{HZ[h]}m {r[h]:+.3f}' for h in range(3)),f'{time.time()-t0:.0f}s',flush=True)
for k in MK: s=S[k]; s['em']=s['p']*(s['v'][:,None]*np.sqrt(np.array(HZ))[None])/s['rk'][:,None]; del s['Z']
pickle.dump(S,open(f'S_{g}.pkl','wb')); print('saved')
