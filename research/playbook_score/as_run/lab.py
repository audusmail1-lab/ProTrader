import numpy as np,ctypes,os
Q='/home/claude/td/q/'; BIN='/home/claude/td/edge/bin/m1_'
FILE=dict(XAU='frxXAUUSD',NAS='nsxusd',BTC='cryBTCUSD',EUR='frxEURUSD',SPX='spxusd',JPY='frxUSDJPY',GBP='frxGBPUSD',ETH='ETHUSDT',XAG='xagusd',DAX='grxeur',GJ='gbpjpy',EJ='eurjpy',AUD='audusd',CAD='usdcad',CHF='usdchf',EG='eurgbp',NZD='nzdusd',UKX='ukxgbp',JPX='jpxjpy',ETH1='ETHUSDT',LTC='LTCUSDT',XRP='XRPUSDT',DBTC='DBTC')
# round-trip spread, share of price x1e4: Deriv live 29 Dec 06:20 UTC; NAS/SPX/DAX/UKX from the app's own spec until measured
SP=dict(XAU=2.07,XAG=6.26,EUR=.84,GBP=1.10,JPY=.80,AUD=1.08,CAD=.97,CHF=1.27,NZD=1.86,EG=1.20,EJ=1.21,GJ=1.54,BTC=.31,ETH=3.68,JPX=1.48,NAS=.8,SPX=1.0,DAX=.9,UKX=1.2,ETH1=3.68,LTC=8.,XRP=8.,DBTC=.31)
FIN={k:(5.5 if k in('BTC','ETH','ETH1','LTC','XRP','DBTC') else 1.5 if k in('XAU','XAG','NAS','SPX','DAX','UKX','JPX') else .7) for k in SP}   # bp a night
COL=['tpl','tf','m','t','d','c','s','atr','age','room','ext','leg','body','wick','rng','h15','h1','h4','h1d','mit','score']
L=ctypes.CDLL(Q+'sim.so'); dp=np.ctypeslib.ndpointer(np.float64,flags='C')
L.sim.argtypes=[ctypes.c_long,dp,ctypes.c_long,dp,dp,dp,dp,ctypes.c_double,ctypes.c_double,ctypes.c_long,dp,ctypes.c_double,dp,dp,dp]
_B={}
def bars(k):
    if k not in _B:
        _B.clear(); _B[k]=np.ascontiguousarray(np.fromfile(f'{BIN}{FILE[k]}.bin','<f8').reshape(-1,5))
    return _B[k]
def ev(k): return np.fromfile(f'{Q}ev_{k}.bin','<f8').reshape(-1,len(COL))
I={n:i for i,n in enumerate(COL)}
def sim(k,e,K,sp=None,ss=1.0,maxmin=1e7,mm=None,d=None,s=None,c=None):
    b=bars(k); K=np.asarray(K,float); n=len(e) if e is not None else len(mm); f=lambda x:np.ascontiguousarray(np.asarray(x,float))
    m=f(e[:,I['m']] if mm is None else mm); D=f(e[:,I['d']] if d is None else d); C=f(e[:,I['c']] if c is None else c); S=f(e[:,I['s']] if s is None else s)
    out=np.empty((n,len(K))); ex=np.zeros((n,len(K))); co=np.empty(n); L.sim(len(b),b,n,m,D,C,S,(SP[k]*1e-4 if sp is None else sp),ss,len(K),f(K),maxmin,out,ex,co); return out,ex,co
def nights(t0,t1): return np.floor((t1-75600)/86400)-np.floor((t0-75600)/86400)
def st(r,t=None):
    r=np.asarray(r); ok=~np.isnan(r); r=r[ok]; n=len(r)
    if n<5: return n,np.nan,np.nan,np.nan
    if t is None: return n,r.mean(),1.96*r.std(ddof=1)/np.sqrt(n),(r>0).mean()
    w=(np.asarray(t)[ok]//604800).astype(int); u,ix=np.unique(w,return_inverse=True); S=np.bincount(ix,r-r.mean()); return n,r.mean(),1.96*np.sqrt((S**2).sum())/n,(r>0).mean()
def show(r,t=None): n,m,e,w=st(r,t); return f'n={n:6d} won {100*w:4.1f}% {m:+.3f}R ±{e:.3f}'
