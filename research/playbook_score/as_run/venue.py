from st3 import *; G=pickle.load(open('final_models.pkl','rb')); TH=G['TH']; HI=1.9e9
Ed=ev('DBTC'); Ed=Ed[(Ed[:,I['m']]>10000)&(Ed[:,0]<2)]; t=Ed[:,I['t']]; F=feats('DBTC',Ed); X=np.column_stack([F[c_] for c_ in G['short']]).astype(np.float32); p=np.full(len(Ed),np.nan)
for n,a0,b0 in (('2026H1',Y(2026),Y(2026,7)),('2026H2',Y(2026,7),Y(2027))): w=(t>=a0)&(t<b0); p[w]=sum(lgb.Booster(model_str=m).predict(X[w]) for m in G['mods'][n])/2
r1,x,c=sim('DBTC',Ed,K); rk=np.abs(Ed[:,I['c']]-Ed[:,I['s']])/Ed[:,I['c']]; r1-=nights(t[:,None],x)*FIN['DBTC']*1e-4/rk[:,None]; ok=~np.isnan(p)&~np.isnan(r1[:,:4]).any(1); u=ok&(p-c>TH); v=ok&(p-c>G['TH5'])
print('Deriv candles 2026, all setups',show(r1[ok,3],t[ok]),'| kept',show(r1[u,3],t[u]),'| best half',show(r1[v,3],t[v]))
rng=np.random.default_rng(1); W=np.unique((t[ok]//604800).astype(int),return_inverse=True)[1]; n=W.max()+1; r=r1[ok,3]; k=u[ok]; a=np.bincount(W,r*k,n);b=np.bincount(W,k,n);d=np.bincount(W,r,n);e=np.bincount(W,minlength=n); q=[]
for _ in range(3000): i=rng.integers(0,n,n); q.append(a[i].sum()/b[i].sum()-d[i].sum()/e[i].sum())
print('better by',f'{r1[u,3].mean()-r1[ok,3].mean():+.3f}R range',np.round(np.percentile(q,[2.5,97.5]),3))
for nm,a0,b0 in (('Jan-Jun',Y(2026),Y(2026,7)),('Jul-Dec',Y(2026,7),Y(2027))): w=(t>=a0)&(t<b0); print(nm,'all',show(r1[ok&w,3],t[ok&w]),'| kept',show(r1[u&w,3],t[u&w]))
# exchange prices, same months, for comparison
z=np.load('final_res.npz'); T=z['T'];o=z['ok'];w=o&(T>=Y(2026)); s=w&(z['S']-z['C']>TH); print('Binance prices 2026: all',show(z['R1'][w,3],T[w]),'| kept',show(z['R1'][s,3],T[s])); print('corr of score with result: Deriv',f'{np.corrcoef(p[ok],r1[ok,:4].mean(1))[0,1]:+.3f}')
