import st3; from st3 import *
ok=(mi==0)&(t>=Y(2019))&(t<Y(2021)); a=lgbw(Xs,0); l,_=lin(np.column_stack([em,p]),Y(2018)); s=(a+l)/2; TH={f:np.quantile((s-c)[ok],1-f) for f in (.5,.33,.2)}; print('fixed thresholds',{k:round(v,4) for k,v in TH.items()})
M=stage1(2018,2024); O2=forecasts(M,2018,2024); pickle.dump(O2,open('O_chk.pkl','wb')); g=lambda n:np.concatenate([O2[k][n] for k in C4]); st3.em=st3.p=None
st3.t=t=g('t');em=g('em');st3.r0=r0=g('r0');st3.r1=r1=g('r1');c=g('c');X=g('X');st3.ex=ex=g('ex');p=g('p');st3.mi=mi=np.concatenate([[i]*len(O2[k]['t']) for i,k in enumerate(C4)]); Xs=X[:,[N.index(n) for n in short]]; st3.ym=ym=r0[:,:4].mean(1)
a=lgbw(Xs,0,y0=2021,y1=2024); l,_=lin(np.column_stack([em,p]),Y(2018),2021,2024); s=(a+l)/2; ok=(mi==0)&~np.isnan(s); np.savez('chk2.npz',s=s,ok=ok,a=a,l=l); z=s-c
print(f'\nCHECK 2021-2023, BTC 1m, corr {np.corrcoef(s[ok],ym[ok])[0,1]:+.3f} n {ok.sum()}  unfiltered',' | '.join(f'{K[q]}R {show(r1[ok,q],t[ok])[9:]}' for q in (0,2,3)))
for f,th in TH.items():
    u=ok&(z>th); print(f'  best {f} rule: keeps {100*u.sum()/ok.sum():.0f}%',' | '.join(f'{K[q]}R {show(r1[u,q],t[u])[9:]}' for q in (0,2,3)))
for y in (2021,2022,2023):
    w=ok&(t>=Y(y))&(t<Y(y+1)); u=w&(z>TH[.33]); print(y,f'n {u.sum()}',' | '.join(f'{K[q]}R filtered {show(r1[u,q],t[u])[9:]} all {r1[w,q].mean():+.3f}' for q in (0,2,3)))
