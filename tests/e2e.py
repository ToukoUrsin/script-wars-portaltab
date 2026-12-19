# End-to-end test of this app in headless Chromium (Python Playwright). Development only: the page itself
# loads no library and never loads this file.
# Run:  pip install playwright && playwright install chromium
#       python3 tests/e2e.py . /tmp/out            (serves this folder on localhost)
#       python3 tests/e2e.py . /tmp/out https://toukoursin.github.io/script-wars-portaltab/   (tests the live site)
# Prints a JSON report; "errors" lists every console error/warning and page error seen.
import sys, json, subprocess, time, os
from playwright.sync_api import sync_playwright
root, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
url = sys.argv[3] if len(sys.argv) > 3 else None
srv = None
if not url:
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8703', '-d', root], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1); url = 'http://127.0.0.1:8703/'
errs = []; res = {}
def log(*a):
    print(*a, flush=True)
def geo(x, y, w=720, h=600, chrome=80):
    return ("Object.defineProperty(window,'screenX',{get:()=>window.__sx??%d});Object.defineProperty(window,'screenY',{get:()=>window.__sy??%d});"
            "Object.defineProperty(window,'outerWidth',{get:()=>innerWidth});Object.defineProperty(window,'outerHeight',{get:()=>innerHeight+%d});") % (x, y, chrome)
with sync_playwright() as p:
    b = p.chromium.launch(args=['--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows'])
    ctx = b.new_context(viewport={'width': 720, 'height': 600})
    ctx.set_default_timeout(8000)
    A = ctx.new_page(); A.add_init_script(geo(0, 0))
    for pg, nm in ((A, 'A'),):
        pg.on('console', lambda m, nm=nm: errs.append(nm + ' ' + m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
        pg.on('pageerror', lambda e, nm=nm: errs.append(nm + ' pageerror: ' + str(e)))
    A.goto(url); A.wait_for_timeout(1200)
    log('step', "res['A_alone'] = ")
    res['A_alone'] = A.evaluate("({ball: !!PortalTab.ball, peers: PortalTab.peers.size, hud: document.getElementById('connText').textContent})")
    A.screenshot(path=out + '/t0-alone.png')
    # B to the right, 50 px lower
    Bp = ctx.new_page(); Bp.add_init_script(geo(720, 50))
    Bp.on('console', lambda m: errs.append('B ' + m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
    Bp.on('pageerror', lambda e: errs.append('B pageerror: ' + str(e)))
    Bp.goto(url); Bp.wait_for_timeout(1500)
    log('step', "res['A_portals'] = ")
    res['A_portals'] = A.evaluate("PortalTab.portals.map(p=>[p.side, Math.round(p.from), Math.round(p.to)])")
    log('step', "res['B_portals'] = ")
    res['B_portals'] = Bp.evaluate("PortalTab.portals.map(p=>[p.side, Math.round(p.from), Math.round(p.to)])")
    log('step', "res['balls'] = ")
    res['balls'] = [A.evaluate("!!PortalTab.ball"), Bp.evaluate("!!PortalTab.ball")]
    A.evaluate("document.getElementById('spawnBtn').click()"); A.wait_for_timeout(300)
    log('step', "res['after_spawn'] = ")
    res['after_spawn'] = [A.evaluate("!!PortalTab.ball"), Bp.evaluate("!!PortalTab.ball")]
    # aim A's ball right at y=300
    A.evaluate("(() => { const b = PortalTab.ball; b.x = 600; b.y = 300; b.vx = 700; b.vy = 0; b.trail = []; })()")
    A.screenshot(path=out + '/t1-before.png')
    got = None
    for _ in range(60):
        A.wait_for_timeout(30); A.wait_for_timeout(0)
        bb = Bp.evaluate("PortalTab.ball && {x: PortalTab.ball.x, y: PortalTab.ball.y, vx: PortalTab.ball.vx, vy: PortalTab.ball.vy}")
        if bb: got = bb; break
    log('step', "res['B_received'] = ")
    res['B_received'] = got
    A.wait_for_timeout(400)
    log('step', "res['after'] = ")
    res['after'] = [A.evaluate("!!PortalTab.ball"), Bp.evaluate("!!PortalTab.ball")]
    Bp.screenshot(path=out + '/t2-B-has-ball.png')
    A.screenshot(path=out + '/t2-A-empty.png')
    # flick in B by mouse back to the left
    Bp.evaluate("(() => { const b = PortalTab.ball; b.x = 300; b.y = 280; b.vx = 0; b.vy = 0; })()")
    Bp.mouse.move(300, 280); Bp.mouse.down()
    for i in range(6): Bp.mouse.move(300 - i * 25, 280 - i * 2); Bp.wait_for_timeout(10)
    Bp.mouse.up()
    log('step', "res['B_flick_v'] = ")
    res['B_flick_v'] = Bp.evaluate("PortalTab.ball && [Math.round(PortalTab.ball.vx), Math.round(PortalTab.ball.vy)]")
    for _ in range(80):
        A.wait_for_timeout(30)
        if A.evaluate("!!PortalTab.ball && PortalTab.ball.state==='live'"): break
    log('step', "res['back_in_A'] = ")
    res['back_in_A'] = A.evaluate("PortalTab.ball && {x: Math.round(PortalTab.ball.x), y: Math.round(PortalTab.ball.y)}")
    log('step', "res['counts'] = ")
    res['counts'] = [A.evaluate("!!PortalTab.ball"), Bp.evaluate("!!PortalTab.ball")]
    # B takes the ball, then B closes: the ball must come back to A
    A.evaluate("(() => { const b = PortalTab.ball; if (b) { b.x = 600; b.y = 300; b.vx = 900; b.vy = 0; } })()")
    for _ in range(60):
        A.wait_for_timeout(30)
        if Bp.evaluate("!!PortalTab.ball && PortalTab.ball.state==='live'"): break
    res['B_has_before_close'] = Bp.evaluate("!!PortalTab.ball")
    # close B: A's right edge must become a wall within 2 s
    Bp.close(run_before_unload=True); t0 = time.time()
    for _ in range(40):
        A.wait_for_timeout(100)
        if not A.evaluate("PortalTab.portals.length"): break
    log('step', "res['wall_after_close_s'] = ")
    res['wall_after_close_s'] = round(time.time() - t0, 2)
    for _ in range(40):
        A.wait_for_timeout(100)
        if A.evaluate("!!PortalTab.ball"): break
    res['ball_back_after_close_s'] = [round(time.time() - t0, 2), A.evaluate("!!PortalTab.ball")]
    # heartbeat path: open C then freeze it (no bye) and check timeout
    C = ctx.new_page(); C.add_init_script(geo(720, 0))
    C.goto(url); C.wait_for_timeout(1200)
    log('step', "res['C_portal'] = ")
    res['C_portal'] = A.evaluate("PortalTab.portals.length")
    A.screenshot(path=out + '/t3-connected.png')
    C.evaluate("window.__sx = 5000")  # moved far away
    A.wait_for_timeout(600)
    log('step', "res['moved_away_portals'] = ")
    res['moved_away_portals'] = A.evaluate("PortalTab.portals.length")
    C.evaluate("window.__sx = 720")
    A.wait_for_timeout(600)
    C.evaluate("BroadcastChannel.prototype.postMessage = function(){}")
    t0 = time.time()
    for _ in range(40):
        A.wait_for_timeout(100)
        if not A.evaluate("PortalTab.portals.length"): break
    log('step', "res['wall_after_crash_s'] = ")
    res['wall_after_crash_s'] = round(time.time() - t0, 2)
    log('step chain3')
    P0 = A
    P1 = ctx.new_page(); P1.add_init_script(geo(720, 0)); P1.goto(url); P1.wait_for_timeout(500)
    P2 = ctx.new_page(); P2.add_init_script(geo(1440, 0)); P2.goto(url); P2.wait_for_timeout(1500)
    res['chain_portals'] = [pg_.evaluate("PortalTab.portals.map(p=>p.side).sort().join(',')") for pg_ in (P0, P1, P2)]
    def hold(pg_): return pg_.evaluate("!!PortalTab.ball && PortalTab.ball.state === 'live'")
    P0.evaluate("document.getElementById('spawnBtn').click()"); P0.wait_for_timeout(300)
    P0.evaluate("(() => { const b = PortalTab.ball; b.x = 600; b.y = 300; b.vx = 1200; b.vy = 0; })()")
    path = []
    for _ in range(150):
        P0.wait_for_timeout(30)
        h = [hold(P0), hold(P1), hold(P2)]
        w = h.index(True) if True in h else -1
        if not path or path[-1] != w: path.append(w)
        if w == 2 and len([x for x in path if x == 2]) and path.count(1) >= 1:
            P2.evaluate("(() => { const b = PortalTab.ball; if (b && b.vx > 0) { b.vx = -1200; } })()")
        if path[-3:] == [2, -1, 1] or path[-2:] == [2, 1]: break
    res['chain_path'] = path
    P1.close(); P2.close(); P0.wait_for_timeout(1700)
    log('step stacked')
    S = ctx.new_page(); S.add_init_script(geo(0, 680))
    S.goto(url); S.wait_for_timeout(1300)
    res['stacked_portals'] = [A.evaluate("PortalTab.portals.map(p=>p.side)"), S.evaluate("PortalTab.portals.map(p=>p.side)")]
    A.evaluate("document.getElementById('spawnBtn').click()"); A.wait_for_timeout(200)
    A.evaluate("(() => { const b = PortalTab.ball; b.x = 300; b.y = 500; b.vx = 0; b.vy = 900; b.trail = []; })()")
    got = None
    for _ in range(80):
        A.wait_for_timeout(30)
        bb = S.evaluate("PortalTab.ball && PortalTab.ball.state === 'live' && {x: Math.round(PortalTab.ball.x), y: Math.round(PortalTab.ball.y), vy: Math.round(PortalTab.ball.vy)}")
        if bb: got = bb; break
    res['stacked_handoff'] = got
    m = b.new_page(viewport={'width': 390, 'height': 844})
    m.on('console', lambda x: errs.append('m ' + x.type + ': ' + x.text) if x.type in ('error', 'warning') else None)
    m.goto(url); m.wait_for_timeout(900)
    log('step', "res['mobile_overflow'] = ")
    res['mobile_overflow'] = m.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
    m.screenshot(path=out + '/t4-mobile.png')
    b.close()
if srv: srv.terminate()
res['errors'] = errs
json.dump(res, open(out + '/result.json', 'w'), indent=1)
print(json.dumps(res, indent=1))
