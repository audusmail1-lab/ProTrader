from st3 import *; G=pickle.load(open('final_models.pkl','rb')); TH=G['TH']; z=np.load('final_res.npz'); HI=1.9e9
E=ev('BTC'); E=E[(E[:,I['t']]<HI)&(E[:,I['m']]>30000)]; D=build('BTC',HI); w=(D['tf']==60)&(D['tpl']<2); E=E[w]; n=len(E); s=z['S'][:n]; C=z['C'][:n]; r=D['r1'][w][:,3]; ex=D['ex'][w][:,3]; t=E[:,I['t']]
def one(k,nm,day=99):
    o=[i for i in np.flatnonzero(k)[np.argsort(t[np.flatnonzero(k)],kind='stable')]]; free=0; got=[]; dl={}
    for i in o:
        d=int(t[i]//86400)
        if t[i]<free or dl.get(d,0)>=day: continue
        got.append(i); free=ex[i]; 
        if r[i]<0: q=int(ex[i]//86400); dl[q]=dl.get(q,0)+1
    q=r[got]; eq=np.cumsum(q); dd=(np.maximum.accumulate(np.r_[0,eq])-np.r_[0,eq]).max(); m=((t[got]-Y(2024))//(30.44*86400)).astype(int); mo=np.bincount(m,q); print(f'{nm:42s}',show(q,t[got]),f'| {len(q)/((t[got].max()-t[got].min())/86400):.1f}/day total {eq[-1]:+.0f}R worst fall {dd:.0f}R months up {100*(mo>0).mean():.0f}% | by year',' '.join(f'{y} {q[(t[got]>=Y(y))&(t[got]<Y(y+1))].mean():+.3f}' for y in (2024,2025,2026)), '| hold median',f'{np.median((ex[got]-t[got])/60):.0f} min')
ok=~np.isnan(s); one(ok&(s-C>TH),'filter picks, one at a time'); one(ok,'every setup, one at a time'); one(ok&(s-C>TH),'picks, stop after 3 losses a day',3); one(ok&(s-C>.12),'only the very strongest (>0.12)')
