from st3 import *; G=pickle.load(open('final_models.pkl','rb')); TH=G['TH']; z=np.load('final_res.npz'); HI=1.9e9
E=ev('BTC'); E=E[(E[:,I['t']]<HI)&(E[:,I['m']]>30000)]; D=build('BTC',HI); w=(D['tf']==60)&(D['tpl']<2); E=E[w]; n=len(E); s=z['S'][:n]; C=z['C'][:n]; k=~np.isnan(s)&(s-C>TH); b=bars('BTC'); K=[1,2.6]
for late in (0,1,2,3,5,8,12,20,30):
    e=E[k].copy(); m=e[:,I['m']].astype(int); d=e[:,I['d']]; st0=e[:,I['s']]; c0=e[:,I['c']]; R=np.abs(c0-st0); alive=np.ones(len(e),bool)
    for j in range(1,late+1): q=np.minimum(m+j,len(b)-1); alive&=np.where(d>0,b[q,3]>st0,b[q,2]<st0)
    m2=np.minimum(m+late,len(b)-2); c=b[m2,4]; mv=d*(c-c0)/R; v=alive&(mv<=1/3)&(d*(c-st0)>.15*R); e[:,I['m']]=m2; e[:,I['c']]=c; e=e[v]; o,x,cc=sim('BTC',e,K); rk=np.abs(e[:,I['c']]-e[:,I['s']])/e[:,I['c']]; o-=nights(e[:,I['t']][:,None],x)*FIN['BTC']*1e-4/rk[:,None]; ch=cc<.1; print(f'{late:2d} min later: still on offer {100*v.mean():.0f}%',show(o[ch,1],e[ch,I['t']]))
