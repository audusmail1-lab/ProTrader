import cmpr; from cmpr import *
D=load('O_chk.pkl'); t=st3.t; ex=st3.ex; mi=st3.mi; ym=st3.ym; XX=D['X']; c=D['c']
def run(cols=None,hl=None,rounds=120,PP=P1,seeds=(1,2),step=6,coins=(0,1,2,3),y0=2019,y1=2024):
    Z=XX if cols is None else XX[:,cols]; pr=np.full(len(t),np.nan); use=np.isin(mi,coins)
    for yy in range(y0,y1):
        for m in range(1,13,step):
            a0=Y(yy,m); b0=Y(yy+(m+step>12),(m+step-1)%12+1); A=use&(ex.max(1)<a0); B=(mi==0)&(t>=a0)&(t<b0); w=None if hl is None else np.exp(-np.log(2)*(a0-t[A])/(hl*31557600)); pr[B]=sum(lgb.train(dict(PP,seed=s),lgb.Dataset(Z[A],ym[A],weight=w),rounds).predict(Z[B]) for s in seeds)/len(seeds)
    return pr
if __name__=='__main__':
    q=lambda nm,**k: rows(nm,run(**k),c)
    q('filter as frozen'); q('half-life 3y',hl=3); q('half-life 1.5y',hl=1.5); q('small: 1 seed, 80 x 16 leaves',seeds=(1,),rounds=80,PP=dict(P1,num_leaves=16)); q('1 seed, 120 x 24',seeds=(1,),PP=dict(P1,num_leaves=24)); q('slower: .03 x 200',rounds=200,PP=dict(P1,learning_rate=.03)); q('quarterly',step=3); q('5 seeds',seeds=(1,2,3,4,5)); 
    nh=[i for i,n in enumerate(short) if n not in('hour','dow')]; q('without the clock',cols=nh)
    q('only the clock',cols=[short.index('hour'),short.index('dow'),short.index('side')])
    ev_=[i for i,n in enumerate(short) if n not in('h4','h1d','r1440','pos1440','w1440','e1440','v15_1440','v60_1440','pdh','pdl','dopen')]; q('only the last 4 hours',cols=ev_)
