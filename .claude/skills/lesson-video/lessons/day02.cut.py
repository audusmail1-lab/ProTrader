"""Day 02 cut: python3 day02.cut.py WORKDIR
WORKDIR holds gfx/ (from gfx.py), rec/marks.json (from record.py) and takes/A..F.mp4."""
import sys, os, json, subprocess
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'scripts'))
import edit

W = os.path.abspath(sys.argv[1]) + '/'
M = json.load(open(W + 'rec/marks.json'))
edit.configure(gfx=W + 'gfx/', out=W + 'edit/', rec=M['file'])
take = lambda k: W + f'takes/{k}.mp4'
def length(k):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', take(k)]))

# Ticket zoom: the right-hand panel of the 1920x1080 recording, 2.2x.
ZOOM = (640, 360, 1280, 200)
CROP = 'crop=%d:%d:%d:%d' % ZOOM
def box(name):
    """Element box from marks.json -> highlight box on the screen card."""
    b = M[name + '_box']; s = 1410 / ZOOM[0]
    return (round((b['x'] - ZOOM[2]) * s + 60), round((b['y'] - ZOOM[3]) * s + 60), round(b['width'] * s), round(b['height'] * s))
def at(name, lead=0.2):
    return M[name + '_hover'] + lead if name + '_hover' in M else M[name] + lead
def S(dur, start, boxes, overlays):
    return dict(dur=dur, layout='S', screen=('rec', start, CROP), boxes=boxes, overlays=overlays)
def rest(total, shots):
    used = sum(s['dur'] for s in shots[:-1]); shots[-1]['dur'] = round(total - used, 3); return shots

segs = []
have = lambda k: os.path.exists(take(k))
ONLY = sys.argv[2:]  # optional: segment letters to (re)build, e.g. B C
want = lambda k: have(k) and (not ONLY or k in ONLY)
if want('A'):
    a = length('A')   # hook
    edit.segment('seg0_hook', take('A'), 0, a, rest(a, [
    dict(dur=3.6, layout='L', overlays=['hook1'], fades=['hook1']),
    S(3.2, at('spread'), [box('spread')], ['src_live']),
    dict(dur=0, layout='L', overlays=['hook2'], fades=['hook2'])])); segs.append('seg0_hook')
if want('B'):
    b = length('B')   # intro
    edit.segment('seg1_intro', take('B'), 0, b, [dict(dur=b, layout='L', overlays=['intro_head', 'check_0_0', 'name'], fades=['check_0_0'])]); segs.append('seg1_intro')
if want('C'):
    c = length('C')   # check 1: ask and bid
    edit.segment('seg2_prices', take('C'), 0, c, rest(c, [
    dict(dur=2.4, layout='T', overlays=['title1'], fades=['title1']),
    S(3.2, at('ask'), [box('ask')], ['sec1', 's1_1', 'src_live']),
    S(3.2, at('bid'), [box('bid')], ['sec1', 's1_2', 'src_live']),
    dict(dur=0, layout='L', overlays=['check_1_1'], fades=['check_1_1'])])); segs.append('seg2_prices')
if want('D'):
    d = length('D')   # check 2: spread
    edit.segment('seg3_spread', take('D'), 0, d, rest(d, [
    dict(dur=2.4, layout='T', overlays=['title2'], fades=['title2']),
    S(3.3, at('spread'), [box('spread')], ['sec2', 's2_0', 'src_live']),
    dict(dur=2.4, layout='L', overlays=['formula'], fades=['formula']),
    dict(dur=0, layout='L', overlays=['check_2_None'], fades=['check_2_None'])])); segs.append('seg3_spread')
if want('E'):
    e = length('E')   # the rule
    edit.segment('seg4_rule', take('E'), 0, e, rest(e, [
    S(2.6, at('spread', 0.5), [box('spread')], ['sec3', 's3_0', 'src_live']),
    S(3.0, at('buy'), [box('buy'), box('ask')], ['sec3', 's3_1', 'src_live']),
    S(2.6, at('sell'), [box('sell'), box('bid')], ['sec3', 's3_1', 'src_live']),
    dict(dur=0, layout='L', overlays=['formula'], fades=['formula'])])); segs.append('seg4_rule')
if want('F'):
    f = length('F')   # close
    edit.segment('seg5_close', take('F'), 0, f, [dict(dur=f, layout='L', overlays=['close'], fades=['close'])]); segs.append('seg5_close')
if all(have(k) for k in 'ABCDEF') and not ONLY:
    print(edit.assemble(['seg0_hook','seg1_intro','seg2_prices','seg3_spread','seg4_rule','seg5_close'], W + 'Day02_Landscape.mp4'))
