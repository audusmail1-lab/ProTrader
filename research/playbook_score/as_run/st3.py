from st2 import *
O=pickle.load(open('O_build.pkl','rb')); short=[n for n in O['BTC']['names'] if n not in('tpl','tf','score','r7200','v240_7200','v1440_28800','w7200','pos7200','e7200')]
cat=lambda n:np.concatenate([O[k][n] for k in C4]); t=cat('t');em=cat('em');r0=cat('r0');r1=cat('r1');c=cat('c');X=cat('X');ex=cat('ex');p=cat('p');mi=np.concatenate([[i]*len(O[k]['t']) for i,k in enumerate(C4)]); N=O['BTC']['names']; Xs=X[:,[N.index(n) for n in short]]; ym=r0[:,:4].mean(1)
P1=dict(objective='l2',learning_rate=.05,num_leaves=32,min_data_in_leaf=300,feature_fraction=.4,bagging_fraction=.5,bagging_freq=1,lambda_l2=50,verbose=-1,num_threads=2,max_bin=63,force_col_wise=True)
def lgbw(Z,since,rounds=120,PP=P1,y0=2019,y1=2021):
    pr=np.full(len(t),np.nan)
    for a0,b0,n in folds(y0,y1):
        A=(t>=since)&(ex.max(1)<a0)&~np.isnan(Z).any(1); B=(mi==0)&(t>=a0)&(t<b0)
        pr[B]=sum(lgb.train(dict(PP,seed=s),lgb.Dataset(Z[A],ym[A]),rounds).predict(Z[B]) for s in (1,2))/2
    return pr
def lin(Z,since,y0=2019,y1=2021):       # plain straight-line blend: few numbers, hard to fool
    pr=np.full(len(t),np.nan); w=[]
    for a0,b0,n in folds(y0,y1):
        A=(t>=since)&(ex.max(1)<a0)&~np.isnan(Z).any(1); B=(mi==0)&(t>=a0)&(t<b0); lo,hi=np.quantile(Z[A],[.005,.995],axis=0); ZA=np.clip(Z[A],lo,hi); mu=ZA.mean(0); sd=ZA.std(0)+1e-9; G=(ZA-mu)/sd; co=np.linalg.solve(G.T@G+50*np.eye(G.shape[1]),G.T@(ym[A]-ym[A].mean())); pr[B]=(np.clip(Z[B],lo,hi)-mu)/sd@co+ym[A].mean(); w.append(co)
    return pr,w[-1]
def top(nm,s,fr=(.5,.33,.2,.1)):
    ok=(mi==0)&(t>=Y(2019))&(t<Y(2021))&~np.isnan(s); z=s-c; print(f'{nm:38s} corr {np.corrcoef(s[ok],ym[ok])[0,1]:+.3f}',' '.join((lambda q:f'| best {int(f*100)}%: 1R {r1[ok&(z>=q),0].mean():+.3f} 2.6R {r1[ok&(z>=q),3].mean():+.3f}±{st(r1[ok&(z>=q),3],t[ok&(z>=q)])[2]:.3f}')(np.quantile(z[ok],1-f)) for f in fr),flush=True)
if __name__=='__main__':
    s0=Y(2018); top('forecast 60m',em[:,1]); top('forecasts 15+60+240 mean',em.mean(1)); 
    a=lgbw(Xs,0); top('filter alone (trained on all)',a); b=lgbw(np.column_stack([Xs,em,p]),s0); top('filter + forecasts',b); b2=lgbw(np.column_stack([em,p,c]),s0,rounds=60,PP=dict(P1,num_leaves=8,min_data_in_leaf=1500)); top('forecasts only, small trees',b2)
    l,w=lin(np.column_stack([em,p]),s0); top('forecasts, straight line',l); print(np.round(w,3)); z=lambda x:(x-np.nanmean(x))/np.nanstd(x); top('average of filter and forecast line',(a+l)/2); top('average of a,b,l',(a+b+l)/3)
