import cmpr; from cmpr import *; from fo import run,D,c,t
import json
s=run(); ok=(st3.mi==0)&~np.isnan(s)&(t>=Y(2019)); z=(s-c)[ok]; TH=float(np.quantile(z,.67)); TH5=float(np.quantile(z,.5)); print('thresholds',TH,TH5)
HI=1.9e9; L=[build(k,HI) for k in C4]; F={}
sel=[(q['tf']==60)&(q['tpl']<2) for q in L]; g=lambda n:np.concatenate([q[n][w] for q,w in zip(L,sel)]); T=g('t');R0=g('r0');R1=g('r1');C=g('cost');EX=g('ex');XA=g('X'); mi=np.concatenate([[i]*w.sum() for i,w in enumerate(sel)]); nm=list(L[0]['names']); Z=XA[:,[nm.index(n) for n in short]]; ym=R0[:,:4].mean(1); S=np.full(len(T),np.nan); mods={}
for yy in (2024,2025,2026):
    for m in (1,7):
        a0=Y(yy,m); b0=Y(yy+(m==7),7 if m==1 else 1); A=(EX.max(1)<a0)&(T<a0); B=(mi==0)&(T>=a0)&(T<b0); ms=[lgb.train(dict(P1,seed=q),lgb.Dataset(Z[A],ym[A]),120) for q in (1,2)]; mods[f'{yy}H{1 if m==1 else 2}']=[q.model_to_string() for q in ms]; S[B]=sum(q.predict(Z[B]) for q in ms)/2
pickle.dump(dict(mods=mods,TH=TH,TH5=TH5,short=short),open('final_models.pkl','wb')); ok=(mi==0)&~np.isnan(S); np.savez('final_res.npz',S=S,T=T,C=C,R1=R1,R0=R0,ok=ok)
def diff(u):      # kept minus all, by week blocks
    w=(T[ok]//604800).astype(int); W=np.unique(w,return_inverse=True)[1]; r=R1[ok,3]; k=u[ok]; rng=np.random.default_rng(1); n=W.max()+1; a=np.bincount(W,r*k,n); b=np.bincount(W,k,n); cc=np.bincount(W,r,n); d=np.bincount(W,minlength=n); x=[]
    for _ in range(2000): i=rng.integers(0,n,n); x.append(a[i].sum()/b[i].sum()-cc[i].sum()/d[i].sum())
    return np.percentile(x,[2.5,97.5])
print(f'\nFINAL BTC 1m 2024-01 to 2026-11: all setups n {ok.sum()}',' | '.join(f'{K[q]}R {show(R1[ok,q],T[ok])[9:]}' for q in (0,2,3)))
for nm_,th in (('best third (judged)',TH),('best half',TH5)):
    u=ok&(S-C>th); print(f'{nm_}: keeps {100*u.sum()/ok.sum():.0f}% n {u.sum()}',' | '.join(f'{K[q]}R {show(R1[u,q],T[u])[9:]}' for q in (0,2,3)),'| better than all by',f'{R1[u,3].mean()-R1[ok,3].mean():+.3f}R, range',np.round(diff(u),3))
for yy in (2024,2025,2026):
    w=ok&(T>=Y(yy))&(T<Y(yy+1)); u=w&(S-C>TH); print(yy,f'kept {u.sum()} of {w.sum()}: 2.6R {show(R1[u,3],T[u])[9:]} | all {R1[w,3].mean():+.3f} | 1R {R1[u,0].mean():+.3f} vs {R1[w,0].mean():+.3f}')
print('corr',f'{np.corrcoef(S[ok],ym[ok])[0,1]:+.3f}')
