import st3,sys; from st3 import *
def load(f):
    global t
    O=pickle.load(open(f,'rb')); g=lambda n:np.concatenate([O[k][n] for k in C4]); st3.t=g('t');st3.r0=g('r0');st3.r1=g('r1');st3.ex=g('ex');st3.mi=np.concatenate([[i]*len(O[k]['t']) for i,k in enumerate(C4)]); st3.ym=st3.r0[:,:4].mean(1); return dict(em=g('em'),p=g('p'),c=g('c'),X=g('X')[:,[N.index(n) for n in short]])
base_=None
def rows(nm,s,c):
    z=s-c; ok=(st3.mi==0)&~np.isnan(s)&(st3.t>=Y(2019)); a=ok&(st3.t<Y(2021)); b=ok&(st3.t>=Y(2021)); out=[]
    for f in (.5,.33,.2):
        th=np.quantile(z[a],1-f); th2=np.quantile(z[ok],1-f); u=b&(z>th2); v=a&(z>th2); out.append(f'best {int(f*100)}%: 19-20 {st3.r1[v,3].mean():+.3f} | 21-23 {show(st3.r1[u,3],st3.t[u])}')
    print(f'{nm:30s}',' || '.join(out),flush=True)
if __name__=='__main__':
    D=load('O_chk.pkl'); a=lgbw(D['X'],0,y0=2019,y1=2024); l,_=lin(np.column_stack([D['em'],D['p']]),Y(2018),2019,2024); rows('as frozen',(a+l)/2,D['c']); rows('  filter only',a,D['c']); rows('  forecast line only',l,D['c'])
    a2=lgbw(D['X'],0,y0=2019,y1=2024); 
    for f in sys.argv[1:]:
        E=load(f); l2,_=lin(np.column_stack([E['em'],E['p']]),Y(2018),2019,2024); rows(f+' line',l2,E['c']); rows(f+' + filter',(a+l2)/2,E['c']); rows(f+' all three',(a+l+l2)/3,E['c'])
        b=lgbw(np.column_stack([E['X'],E['em'],E['p']]),Y(2018),y0=2019,y1=2024); rows(f+' one model on all',b,E['c']); rows(f+' everything averaged',(a+l+l2+b)/4,E['c'])
