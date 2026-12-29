from st3 import *; import lightgbm as lgb
G=pickle.load(open('final_models.pkl','rb')); TH=G['TH']; z=np.load('final_res.npz'); ok=z['ok'];T=z['T'];S=z['S'];C=z['C']; HI=1.9e9
E=ev('BTC'); E=E[(E[:,I['t']]<HI)&(E[:,I['m']]>30000)]; D=build('BTC',HI); w=(D['tf']==60)&(D['tpl']<2); E=E[w]; n=len(E); s=S[:n]; k=~np.isnan(s)&(s-C[:n]>TH); a=~np.isnan(s); b=bars('BTC'); t=E[:,I['t']]
def go(nm,e,ks,sp=None,late=0):
    e=e.copy(); r=np.abs(e[:,I['c']]-e[:,I['s']])
    if late: m2=np.minimum(e[:,I['m']]+late,len(b)-2).astype(int); e[:,I['m']]=m2; e[:,I['c']]=b[m2,4]
    v=e[:,I['d']]*(e[:,I['c']]-e[:,I['s']])>.25*r; e=e[v]; o,x,c=sim('BTC',e,K,sp=sp); rk=np.abs(e[:,I['c']]-e[:,I['s']])/e[:,I['c']]; o-=nights(e[:,I['t']][:,None],x)*FIN['BTC']*1e-4/rk[:,None]; print(f'{nm:34s}',show(o[:,3],e[:,I['t']]),flush=True)
go('kept, as judged',E[k],k); go('kept, 1 minute late',E[k],k,late=1); go('kept, 2 minutes late',E[k],k,late=2); go('all, 1 minute late',E[a],a,late=1); go('kept, spread doubled (0.62 bp)',E[k],k,sp=.62e-4); go('kept, spread 1 bp',E[k],k,sp=1e-4); go('kept, spread 2 bp',E[k],k,sp=2e-4); go('kept, spread 4 bp (typical cTrader?)',E[k],k,sp=4e-4)
r=z['R1'][:n]; 
for i,q in enumerate(('BOS+OB','Sweep')): u=k&(E[:,0]==i); print(q,'kept',show(r[u,3],t[u]),'| all',f'{r[a&(E[:,0]==i),3].mean():+.3f}')
for d in (1,-1): u=k&(E[:,I['d']]==d); print('buy' if d>0 else 'sell',show(r[u,3],t[u]))
# losing runs at 1% a trade
u=np.flatnonzero(k); q=r[u,3]; o=np.argsort(t[u]); q=q[o]; eq=np.cumsum(q*.25); print('at 0.25% a trade: worst fall',f'{(np.maximum.accumulate(eq)-eq).max():.1f}%','longest losing run',max(len(x) for x in ''.join('L' if v<0 else 'W' for v in q).split('W')),'trades a day',f'{len(q)/((t[u].max()-t[u].min())/86400):.1f}')
# Deriv's own candles
Ed=ev('DBTC'); Ed=Ed[(Ed[:,I['m']]>10000)&(Ed[:,1]==60)&(Ed[:,0]<2)]; F=feats('DBTC',Ed); X=np.column_stack([F[c_] for c_ in G['short']]).astype(np.float32); p=sum(lgb.Booster(model_str=m).predict(X) for m in G['mods']['2026H2'])/2; r1,x,c=sim('DBTC',Ed,K); rk=np.abs(Ed[:,I['c']]-Ed[:,I['s']])/Ed[:,I['c']]; r1-=nights(Ed[:,I['t']][:,None],x)*FIN['DBTC']*1e-4/rk[:,None]; u=p-c>TH; u2=p-c>G['TH5']
print('\nDeriv candles Jul-Dec 2026: all',show(r1[:,3],Ed[:,I['t']]),'| kept',show(r1[u,3],Ed[u,I['t']]),'| best half',show(r1[u2,3],Ed[u2,I['t']]))
# same setup, both sources: do they agree?
m0=Ed[:,I['t']].min(); B2=E[(t>=m0)&(t<=Ed[:,I['t']].max())]; key=lambda e:set(zip(e[:,I['t']].astype(int),e[:,I['d']].astype(int),e[:,0].astype(int))); a1,a2=key(Ed[Ed[:,I['t']]<=t.max()]),key(B2); print('same setups on both price sources',f'{100*len(a1&a2)/len(a1|a2):.0f}%',len(a1),len(a2))
i1={(int(q[I['t']]),int(q[I['d']]),int(q[0])):v for q,v in zip(Ed,p)}; i2={(int(q[I['t']]),int(q[I['d']]),int(q[0])):v for q,v in zip(E[t>=m0],s[t>=m0])}; cm=[(i1[q],i2[q]) for q in i1 if q in i2 and not np.isnan(i2[q])]; cm=np.array(cm); print('scores agree, corr',f'{np.corrcoef(cm.T)[0,1]:.3f}')
