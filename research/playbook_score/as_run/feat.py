# what was known at the close of each setup, from 1-minute bars. signed by the setup's direction where it has one.
from lab import *
def ema(x,n):
    from scipy.signal import lfilter
    a=2/(n+1); y,_=lfilter([a],[1,-(1-a)],x,zi=[x[0]*(1-a)]); return y
RK=(1,3,5,15,60,240,1440,7200); 
def roll_ext(h,l,w):
    from scipy.ndimage import maximum_filter1d,minimum_filter1d
    o=(w-1)//2; return maximum_filter1d(h,w,origin=o,mode='nearest'),minimum_filter1d(l,w,origin=o,mode='nearest')
def feats(k,E):
    b=bars(k); t,o,h,l,c=b.T; m=E[:,I['m']].astype(int); d=E[:,I['d']]; cm=c[m]; lc=np.log(c); F={}
    ar=np.abs(np.diff(lc,prepend=lc[0])); gap=np.diff(t,prepend=t[0])>1800; ar=np.where(gap,np.nan,ar); ar=np.where(np.isnan(ar),0,ar)
    v={n:ema(ar,n)[m]+1e-7 for n in (15,60,240,1440,7200,28800)}
    for n in RK: F[f'r{n}']=d*(lc[m]-lc[np.maximum(m-n,0)])/(v[1440]*np.sqrt(n))
    for a,z in ((15,60),(15,1440),(60,1440),(240,7200),(1440,28800)): F[f'v{a}_{z}']=np.log(v[a]/v[z])
    for w in (60,240,1440,7200):
        H,L=roll_ext(h,l,w); H=H[m];L=L[m]; F[f'pos{w}']=np.where(d>0,(cm-L)/(H-L+1e-12),(H-cm)/(H-L+1e-12)); F[f'w{w}']=np.log((H-L)/cm/(v[1440]*np.sqrt(w)))
    for n in (60,240,1440,7200): e=ema(lc,n); F[f'e{n}']=d*(lc[m]-e[m])/(v[1440]*np.sqrt(n))
    tt=E[:,I['t']]; hr=(tt%86400)/3600; F['hour']=hr; F['dow']=((tt//86400)+3)%7
    F['risk_v']=np.log(np.abs(cm-E[:,I['s']])/cm/v[1440]); F['risk_a']=np.log(np.abs(cm-E[:,I['s']])/E[:,I['atr']])
    day=(t//86400); st=np.r_[True,day[1:]!=day[:-1]]; ix=np.maximum.accumulate(np.where(st,np.arange(len(t)),0)); F['dopen']=d*(lc[m]-np.log(o[ix[m]]))/(v[1440]*38)
    ph=np.full(len(t),np.nan); i0=np.flatnonzero(st); dh=np.maximum.reduceat(h,i0); dl=np.minimum.reduceat(l,i0); di=np.cumsum(st)-1; p=np.maximum(di[m]-1,0)
    F['pdh']=d*(np.log(dh[p])-lc[m])/(v[1440]*38); F['pdl']=d*(np.log(dl[p])-lc[m])/(v[1440]*38)
    # shape of the last minutes: how one-sided was the approach
    x=np.diff(lc,prepend=lc[0]); cs=np.cumsum(x); ca=np.cumsum(np.abs(x))
    for n in (10,30,120): j=np.maximum(m-n,0); F[f'eff{n}']=d*(cs[m]-cs[j])/(ca[m]-ca[j]+1e-9)
    for n in ('age','room','ext','leg','body','wick','rng','h15','h1','h4','h1d','mit','score'): F[n]=E[:,I[n]]
    F['tf']=np.log(E[:,I['tf']]); F['tpl']=E[:,0]; F['side']=d
    return F
K=[1,1.5,2.1,2.6,4]
def build(k,hi=1704067200):
    f=f'{Q}F_{k}_{int(hi)}.npz'
    if os.path.exists(f): z=np.load(f); return {n:z[n] for n in z.files}
    E=ev(k); E=E[(E[:,I['t']]<hi)&(E[:,I['m']]>30000)]; F=feats(k,E); r0,_,_=sim(k,E,K,sp=0); r1,x,co=sim(k,E,K); rk=np.abs(E[:,I['c']]-E[:,I['s']])/E[:,I['c']]
    nt=nights(E[:,I['t']][:,None],x)*FIN[k]*1e-4/rk[:,None]; D=dict(X=np.column_stack(list(F.values())).astype(np.float32),names=np.array(list(F)),t=E[:,I['t']],tf=E[:,1],tpl=E[:,0],r0=r0.astype(np.float32),r1=(r1-nt).astype(np.float32),cost=co,ex=x)
    np.savez(f,**D); return D
if __name__=='__main__':
    import sys
    for k in sys.argv[1].split(','): D=build(k); print(k,D['X'].shape,np.isnan(D['X']).sum(),flush=True)
