"""Cut one lesson segment from a presenter take, screen footage and graphics.

Use from a small per-day script:

    import edit
    edit.configure(gfx='OUT/gfx/', out='OUT/edit/', rec='OUT/rec/vid/page@x.webm', still='OUT/rec/still.png')
    edit.segment('seg2_check1', 'OUT/takes/C.mp4', 0, 10.04, [
        dict(dur=2.5, layout='T', overlays=['title1'], fades=['title1']),
        dict(dur=3.0, layout='S', screen=('rec', 14.2, 'crop=640:360:1280:200'),
             boxes=[(...)], overlays=['sec1', 's1_0', 'src_live']),
        ...])

Layouts (1920x1080):
  T  background and overlays only (title cards, checklist)
  L  presenter card 720x960 at (1140,60), graphics on the left
  S  screen card 1410x793 at (60,60) + presenter 360x480 at (1500,60)
Shot durations of a segment must add up to the take's audio length (a0..a1).
Highlight boxes are in card coordinates: (full_x - crop_x) * 1410/crop_w + 60.
"""
import subprocess,json,os,sys
G = OUT = REC = STILL = None
def configure(gfx, out, rec=None, still=None):
    global G, OUT, REC, STILL
    G, OUT, REC, STILL = gfx, out, rec, still
    os.makedirs(out, exist_ok=True)
def run(cmd):
    r=subprocess.run(cmd,capture_output=True,text=True)
    if r.returncode: print(' '.join(cmd)[:3000]); print(r.stderr[-3000:]); sys.exit(1)
def shot(name,take,ts,dur,layout,overlays=(),fades=(),screen=None,boxes=()):
    """overlays: png names drawn on top; fades: subset that fade in.
       screen: (src, start, crop) src 'rec' or 'still'"""
    ins=['-loop','1','-t',str(dur),'-i',G+'bg.png','-i',take]
    f=[f'[0:v]fps=30,format=rgba[bg]']
    idx=2
    def add(path,loop=True):
        nonlocal idx
        ins.extend((['-loop','1','-t',str(dur)] if loop else [])+['-i',path]); idx+=1; return idx-1
    pres=f'[1:v]fps=30,trim=start={ts}:duration={dur},setpts=PTS-STARTPTS,crop=720:960:0:110,setsar=1'
    cur='bg'
    if layout=='T': pass
    elif layout=='L':
        m=add(G+'maskL.png'); b=add(G+'bordergL.png')
        f.append(f'{pres},format=rgba[p0];[{m}:v]format=gray[m0];[p0][m0]alphamerge[p]')
        f.append(f'[{cur}][p]overlay=1140:60[c1];[c1][{b}:v]overlay=1140:60[c2]'); cur='c2'
    elif layout=='S':
        m=add(G+'maskS.png'); b=add(G+'borderS.png'); mc=add(G+'maskC.png'); bc=add(G+'bordergC.png')
        src,st,crop=screen
        if src=='rec':
            s=add(REC,loop=False); sv=f'[{s}:v]fps=30,trim=start={st}:duration={dur},setpts=PTS-STARTPTS,{crop},scale=1410:793:flags=lanczos,setsar=1,format=rgba'
        else:
            s=add(STILL); sv=f'[{s}:v]fps=30,{crop},scale=1410:793:flags=lanczos,setsar=1,format=rgba'
        f.append(f'{sv}[s0];[{mc}:v]format=gray[mc0];[s0][mc0]alphamerge[s1]')
        f.append(f'{pres},scale=360:480,format=rgba[p0];[{m}:v]format=gray[m0];[p0][m0]alphamerge[p]')
        f.append(f'[{cur}][s1]overlay=60:60[c1];[c1][{bc}:v]overlay=60:60[c2];[c2][p]overlay=1500:60[c3];[c3][{b}:v]overlay=1500:60[c4]'); cur='c4'
        for i,(x,y,w,h) in enumerate(boxes):
            f.append(f'[{cur}]drawbox=x={x-6}:y={y-6}:w={w+12}:h={h+12}:color=0x4F8CFF@0.95:t=5[bx{i}]'); cur=f'bx{i}'
    for i,o in enumerate(overlays):
        k=add(G+o+'.png')
        fd=',fade=in:st=0:d=0.3:alpha=1' if o in fades else ''
        f.append(f'[{k}:v]format=rgba{fd}[o{i}];[{cur}][o{i}]overlay=0:0[q{i}]'); cur=f'q{i}'
    f.append(f'[{cur}]format=yuv420p[v]')
    run(['ffmpeg','-y','-loglevel','error',*ins,'-filter_complex',';'.join(f),'-map','[v]','-t',str(dur),'-r','30','-c:v','libx264','-preset','medium','-crf','17',OUT+name+'.mp4'])
    return OUT+name+'.mp4'
def segment(name,take,a0,a1,shots):
    t=a0; files=[]
    for i,s in enumerate(shots):
        d=round(s.pop('dur'),3)
        files.append(shot(f'{name}_{i}',take,t,d,**s)); t+=d
    assert abs(t-a1)<0.02,(name,t,a1)
    open(OUT+name+'.txt','w').write(''.join(f"file '{x}'\n" for x in files))
    run(['ffmpeg','-y','-loglevel','error','-f','concat','-safe','0','-i',OUT+name+'.txt','-ss',str(a0),'-t',str(round(a1-a0,3)),'-i',take,
         '-map','0:v','-map','1:a','-c:v','copy','-c:a','aac','-ar','48000','-b:a','192k','-shortest',OUT+name+'.mp4'])
    return OUT+name+'.mp4'

def assemble(segments, final):
    """Join segments, level to -16 LUFS / -1.5 dBTP for YouTube, move moov to the front."""
    # Audio is padded or trimmed to each segment's exact video length before joining. A plain
    # concat collapses the gap when a segment's audio is shorter than its picture, and over a
    # long video the voice then drifts seconds ahead of the screen.
    lst, alst = OUT + 'all.txt', OUT + 'all_audio.txt'
    open(lst, 'w').write(''.join(f"file '{OUT}{s}.mp4'\n" for s in segments))
    for s in segments:
        vd = float(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                            'stream=duration', '-of', 'csv=p=0', f'{OUT}{s}.mp4']))
        run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f'{OUT}{s}.mp4', '-vn', '-af',
             f'apad=whole_dur={vd:.4f},atrim=0:{vd:.4f}', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', f'{OUT}{s}.a.wav'])
    open(alst, 'w').write(''.join(f"file '{OUT}{s}.a.wav'\n" for s in segments))
    run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-f', 'concat', '-safe', '0', '-i', alst,
         '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
         '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', 'aac', '-ar', '48000', '-b:a', '192k',
         '-movflags', '+faststart', final])
    return final
