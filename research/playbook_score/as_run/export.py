# the model for the app: same recipe, everything up to 30 Nov 2026
from st3 import *; import base64,json,struct
HI=1.9e9; L=[build(k,HI) for k in C4]; sel=[(q['tf']==60)&(q['tpl']<2) for q in L]; g=lambda n:np.concatenate([q[n][w] for q,w in zip(L,sel)]); R0=g('r0'); XA=g('X'); nm=list(L[0]['names']); Z=XA[:,[nm.index(n) for n in short]]; y=R0[:,:4].mean(1); ok=~np.isnan(y); ms=[lgb.train(dict(P1,seed=q),lgb.Dataset(Z[ok],y[ok]),120) for q in (1,2)]
G=pickle.load(open('final_models.pkl','rb')); thr=[set() for _ in short]; T=[]
for m in ms:
    for ti in m.dump_model()['tree_info']:
        nodes=[]; leaves=[]
        def walk(n):
            if 'leaf_value' in n: leaves.append(n['leaf_value']); return -len(leaves)
            i=len(nodes); nodes.append(None); assert n['decision_type']=='<='; f=n['split_feature']; v=float(n['threshold']); thr[f].add(v); a=walk(n['left_child']); b=walk(n['right_child']); nodes[i]=(f,v,a,b); return i
        walk(ti['tree_structure']); T.append((nodes,leaves))
thr=[sorted(s) for s in thr]; print('trees',len(T),'splits',sum(len(n) for n,_ in T),'most cuts on one clue',max(map(len,thr))); mx=max(abs(v) for _,l in T for v in l); sc=mx/32767
b=bytearray()
for nodes,leaves in T:
    b+=struct.pack('<B',len(nodes))
    for f,v,a,c in nodes: b+=struct.pack('<BBbb',f,thr[f].index(v),a,c)
    for v in leaves: b+=struct.pack('<h',round(v/sc))
J=dict(v='btc-1m-2026-11',clues=short,cuts=[[float(f'{x:.7g}') for x in s] for s in thr],scale=sc,seeds=2,trees=base64.b64encode(bytes(b)).decode(),line=G['TH'],fee=0.31e-4)
json.dump(J,open('/home/claude/pt-main/static/plan-score-btc.json','w'),separators=(',',':')); pickle.dump([m.model_to_string() for m in ms],open('app_models.pkl','wb')); print('KB',os.path.getsize('/home/claude/pt-main/static/plan-score-btc.json')//1024, 'clues',len(short),short)
