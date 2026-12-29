from fc import *; import pickle
from lab import show
P=dict(objective='l2',learning_rate=.06,num_leaves=31,min_data_in_leaf=3000,feature_fraction=.5,bagging_fraction=.3,bagging_freq=1,lambda_l2=100,verbose=-1,num_threads=2,max_bin=63,force_col_wise=True)
def setpanel(k,hi):      # clues and other coins at the exact minute of every 1m setup
    D=build(k,hi) if hi!=1704067200 else build(k); E=ev(k); E=E[(E[:,I['t']]<hi)&(E[:,I['m']]>30000)]; w=(E[:,1]==60)&(E[:,0]<2); E=E[w]; m=E[:,I['m']].astype(int); F=base(k,m); Z=np.column_stack(list(F.values())).astype(np.float32); c=cross(k,dict(t=E[:,I['t']])); return D,w,E,np.column_stack([Z,c]).astype(np.float32),F
def folds(y0,y1): return [(Y(y,m),Y(y+(m==7),7 if m==1 else 1),f'{y}H{1 if m==1 else 2}') for y in range(y0,y1) for m in (1,7)]
def stage1(y0,y1,hi=1704067200,tag=''):
    f=f'{Q}models{tag}.pkl'; M=pickle.load(open(f,'rb')) if os.path.exists(f) else {}
    PS=[panel(k) for k in C4]; X=np.concatenate([np.column_stack([p['X'],cross(k,p)]).astype(np.float32) for k,p in zip(C4,PS)]); t=np.concatenate([p['t'] for p in PS]); y=np.concatenate([p['y'] for p in PS])
    for a0,b0,n in folds(y0,y1):
        for h in range(3):
            if (n,h) in M: continue
            A=(t<a0-HZ[h]*60)&~np.isnan(y[:,h]); M[(n,h)]=lgb.train(dict(P,seed=1),lgb.Dataset(X[A],y[A,h]),100).model_to_string()
        print(n,end=' ',flush=True)
    pickle.dump(M,open(f,'wb')); return M
def forecasts(M,y0,y1,hi=1704067200):
    out={}
    for k in C4:
        D,w,E,Z,F=setpanel(k,hi); t=E[:,I['t']]; p=np.full((len(E),3),np.nan)
        for a0,b0,n in folds(y0,y1):
            B=(t>=a0)&(t<b0)
            if B.sum():
                for h in range(3): p[B,h]=lgb.Booster(model_str=M[(n,h)]).predict(Z[B])
        lc=np.log(bars(k)[:,4]); v=ema(np.abs(np.diff(lc,prepend=lc[0])),1440)[E[:,I['m']].astype(int)]+1e-7; rk=np.abs(E[:,I['c']]-E[:,I['s']])/E[:,I['c']]
        em=E[:,I['d']][:,None]*p*(v[:,None]*np.sqrt(np.array(HZ))[None])/rk[:,None]          # expected move in R, along the setup
        out[k]=dict(t=t,em=em,r0=D['r0'][w],r1=D['r1'][w],c=D['cost'][w],X=D['X'][w],names=list(D['names']),ex=D['ex'][w],tpl=E[:,0],p=p*E[:,I['d']][:,None])
    return out
if __name__=='__main__':
    M=stage1(2018,2021); print(); O=forecasts(M,2018,2021); pickle.dump(O,open('O_build.pkl','wb')); o=O['BTC']; ok=~np.isnan(o['em'][:,0])
    for h in range(3):
        e=o['em'][:,h]; print(f'forecast {HZ[h]}m: corr with result',' '.join(f'{K[a]}R {np.corrcoef(e[ok],o["r0"][ok,a])[0,1]:+.3f}' for a in range(5)))
        for th in (0,.05,.1,.2,.3): u=ok&(e-o['c']>th); print(f'   move minus cost > {th}: keeps {100*u.sum()/ok.sum():.0f}%',' | '.join(f'{K[a]}R {show(o["r1"][u,a],o["t"][u])[9:]}' for a in (0,2,3)))
