# all markets, up to 2023: what each playbook earns by spread share and target. no choosing yet, just the map
from feat import *; 
ALL=list(FILE); 
for tp,nm in ((0,'BOS+OB'),(1,'Sweep'),(2,'FVG')):
    print('\n##',nm)
    for tf in (60,300,900,3600,14400):
        R0=[];R1=[];C=[];T=[]
        for k in ALL:
            D=build(k); w=(D['tpl']==tp)&(D['tf']==tf); R0.append(D['r0'][w]);R1.append(D['r1'][w]);C.append(D['cost'][w]);T.append(D['t'][w])
        R0,R1,C,T=map(np.concatenate,(R0,R1,C,T)); 
        if len(T)<100: continue
        print(f'{tf//60:4d}m n={len(T):6d} gross',' '.join(f'{K[a]}R {R0[:,a].mean():+.3f}' for a in range(5)),'| net by cost',' '.join(f'[{lo*100:.0f}-{hi*100:.0f}%] n={((C>=lo)&(C<hi)).sum()}: '+' '.join(f'{R1[(C>=lo)&(C<hi),a].mean():+.3f}' for a in (0,2,3)) for lo,hi in ((0,.03),(.03,.06),(.06,.1),(.1,.2),(.2,9)) if ((C>=lo)&(C<hi)).sum()>50))
