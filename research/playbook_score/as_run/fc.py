# stage 1: forecast the next 15/60/240 minutes from any minute, four coins, walk-forward by half year
import warnings; warnings.filterwarnings('ignore'); from feat import *; import lightgbm as lgb,time,datetime as DT
Y=lambda y,m=1:DT.datetime(y,m,1,tzinfo=DT.timezone.utc).timestamp(); C4=['BTC','ETH1','LTC','XRP']; HZ=(15,60,240)
DROP={'risk_v','risk_a','age','room','ext','leg','body','wick','rng','h15','h1','h4','h1d','mit','score','tf','tpl','side','r7200','v240_7200','v1440_28800','w7200','pos7200','e7200','pdh','pdl'}
def base(k,m):
    b=bars(k); E=np.zeros((len(m),len(COL))); E[:,I['m']]=m; E[:,I['t']]=b[m,0]+60; E[:,I['d']]=1; E[:,I['c']]=b[m,4]; E[:,I['s']]=b[m,4]*.99; E[:,I['atr']]=b[m,4]*.001; E[:,I['tf']]=60
    F=feats(k,E); c=b[m,4]; o=b[m,1]; h=b[m,2]; l=b[m,3]; F={n:v for n,v in F.items() if n not in DROP}; F['bar']=(c-o)/(h-l+1e-12); F['up']=(h-c)/(h-l+1e-12); return F
def panel(k):
    f=f'{Q}P_{k}.npz'
    if os.path.exists(f): z=np.load(f); return {n:z[n] for n in z.files}
    b=bars(k); t=b[:,0]; g=np.flatnonzero(((t//60)%5==4)&(np.arange(len(t))>30000)&(t<Y(2024))); F=base(k,g); lc=np.log(b[:,4]); v=ema(np.abs(np.diff(lc,prepend=lc[0])),1440)[g]+1e-7
    y=[]; 
    for h in HZ:
        j=np.minimum(np.searchsorted(t,t[g]+h*60),len(t)-1); r=(lc[j]-lc[g])/(v*np.sqrt(h)); r[(t[j]-t[g]>h*60+600)]=np.nan; y.append(np.clip(r,-6,6))
    D=dict(X=np.column_stack(list(F.values())).astype(np.float32),names=np.array(list(F)),t=t[g]+60,g=g,y=np.column_stack(y).astype(np.float32),v=v); np.savez(f,**D); return D
# the other coins a moment ago: who moves first
def cross(k,D):
    out=[]
    for q in C4:
        if q==k: continue
        P=panel(q); j=np.searchsorted(P['t'],D['t'],side='right')-1; ok=(j>=0)&(D['t']-P['t'][np.maximum(j,0)]<=300); ix=[list(P['names']).index(n) for n in ('r1','r5','r15','r60')]; out.append(np.where(ok[:,None],P['X'][np.maximum(j,0)][:,ix],0))
    m=np.stack(out); return m.mean(0)
if __name__=='__main__':
    t0=time.time(); PS=[panel(k) for k in C4]; print('panels',[len(p['t']) for p in PS],f'{time.time()-t0:.0f}s',flush=True)
    N1=list(PS[0]['names'])+['x1','x5','x15','x60']; X=np.concatenate([np.column_stack([p['X'],cross(k,p)]).astype(np.float32) for k,p in zip(C4,PS)]); t=np.concatenate([p['t'] for p in PS]); y=np.concatenate([p['y'] for p in PS]); mi=np.concatenate([[i]*len(p['t']) for i,p in enumerate(PS)]); print(X.shape,N1,flush=True)
    PR=np.full((len(t),3),np.nan,np.float32); P=dict(objective='l2',learning_rate=.06,num_leaves=31,min_data_in_leaf=3000,feature_fraction=.5,bagging_fraction=.3,bagging_freq=1,lambda_l2=100,verbose=-1,num_threads=2,max_bin=63,force_col_wise=True)
    ds=None
    for yy in range(2018,2021):
        for mo in (1,7):
            a0=Y(yy,mo); b0=Y(yy+(mo==7),7 if mo==1 else 1); B=(t>=a0)&(t<b0)
            for h in range(3):
                A=(t<a0-HZ[h]*60)&~np.isnan(y[:,h]); m=lgb.train(dict(P,seed=1),lgb.Dataset(X[A],y[A,h]),100); PR[B,h]=m.predict(X[B])
            w=B&(mi==0); print(yy,mo,'BTC corr',' '.join(f'{HZ[h]}m {np.corrcoef(PR[w&~np.isnan(y[:,h]),h],y[w&~np.isnan(y[:,h]),h])[0,1]:+.3f}' for h in range(3)),f'{time.time()-t0:.0f}s',flush=True)
    np.save('PR1.npy',PR); im=sorted(zip(m.feature_importance('gain'),N1),reverse=True)[:12]; print([n for _,n in im])
