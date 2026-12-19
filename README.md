# PortalTab (2-Window Edition) — cross-window physics handoff

**Live:** https://toukoursin.github.io/script-wars-portaltab/

![Two windows side by side (the right one 40 px lower): the ball crosses the glowing edge and keeps its height and speed.](docs/demo.gif)

*Two windows side by side (the right one 40 px lower): the ball crosses the glowing edge and keeps its height and speed. (recorded from the live site.)*

Open the page in two browser windows, put them side by side, and flick the ball: it rolls through the shared edge into the other window, keeping its height, speed and angle. The shared edge glows; close one window and within 1.5 s that edge is a solid wall again.

Script Wars 2026, Task 03 (Moderate, 2 checkpoints). Vanilla HTML, CSS and JavaScript: `BroadcastChannel`, `requestAnimationFrame`, window geometry APIs, `crypto.randomUUID()`, a canvas. No physics engine, no libraries.

![The ball crossing from the left window into the right one, which sits 60 px lower](docs/two-windows.png)

| Connected: right edge glows | One window alone (all walls) | Phone |
|---|---|---|
| ![connected](docs/connected.png) | ![alone](docs/alone.png) | ![phone](docs/mobile.png) |

## Setup (two windows)
1. Open https://toukoursin.github.io/script-wars-portaltab/ and click **Open 2nd window**. It asks the browser for a same-size window just to the right (some browsers ignore the position, and if popups are blocked, open the same URL in a new *window*, not a tab).
2. Move or snap the two windows so they sit side by side (left/right) with their edges touching. Stacking them top/bottom works too.
3. Both HUDs show **Connected to 1 window**, and the touching edges light up blue: that is the portal. Only the part of the edge the two windows share is a portal; the rest stays a wall.
4. Grab the ball with the mouse (or a finger) and let go while moving to flick it. Aim at the blue edge.
5. **Reset / spawn ball** puts a fresh ball in this window (any other ball disappears, so there is only ever one). **Gravity** toggles gravity in every connected window at once (it also travels with the ball). Keyboard: arrow keys push the ball, **R** respawns, **G** toggles gravity.

Both windows must be visible (not minimised) so the browser keeps animating them.

## Checkpoints and user stories
**Checkpoint 1 — physics & peer discovery**
- [x] Ball on an HTML5 canvas with delta-time motion (`dt` from `requestAnimationFrame`, capped at 0.1 s so a stalled tab does not teleport the ball, and split into sub-steps for fast balls) that bounces off the viewport walls.
- [x] Click-and-flick: drag the ball and release; the launch velocity is measured from the last 90 ms of pointer movement (direction and speed are yours).
- [x] Peer discovery over `BroadcastChannel('portaltab-sync')`: a `hello` on load, then each window broadcasts its bounds every 250 ms and at once when it moves or resizes. HUD shows this window's id and the connection status.

**Checkpoint 2 — horizontal portal handoff & heartbeat**
- [x] Local viewport ↔ shared desktop coordinates with window chrome offsets (`getWindowBounds`).
- [x] Seamless left/right handoff keeping vertical position (corrected for windows at different heights), velocity and angle; the ball is drawn partly in both windows while it crosses.
- [x] Active portal edges glow (only the shared segment), with a flash when the ball arrives.
- [x] Heartbeat on a timer (not in the animation loop, which browsers pause in hidden windows), and peers are expired on the same timer: a window that stops broadcasting for 1.5 s is dropped and its edge reverts to a wall (peers time out after 1.2 s without a heartbeat and are checked every 0.25 s; measured 1.0–1.4 s in the tests with heartbeats cut and no goodbye message); a normal close sends `bye` and the edge reverts at once (0.1 s).
- [x] **Reset / Spawn Ball** button.
- [x] Optional: vertical (top/bottom) handoff and 3+ windows (every peer is checked against all four edges). Tested with a window stacked under another (the ball crossed downward), and with a row of 3 windows: the ball went 1 → 2 → 3 and back 3 → 2.
- [x] `index.html` and `style.css` pass the W3C Nu validator with 0 errors and 0 warnings (checked 19.12.2026; reproduce with `curl -s -H "Content-Type: text/html; charset=utf-8" --data-binary @index.html "https://validator.w3.org/nu/?out=json"`, and the same with `text/css` for `style.css`: both return an empty `messages` list).
- [x] Zero console errors and clean teardown on `beforeunload` / `pagehide`: `bye` message, `cancelAnimationFrame`, `clearInterval`, `channel.close()`; a page restored from the back/forward cache reloads itself.
- [x] This README: setup, screenshots, live deploy.

Also run in two real Chromium windows on a Linux desktop (desktop Chromium, windows placed 760 px apart with the second 40 px lower through the browser's own window API): both found each other, the right/left edges became portals, and a ball sent right at y = 260 arrived in the second window at y = 236 with its velocity unchanged (screenshots of both windows: [docs/real-windows.png](docs/real-windows.png)).

Tested with Playwright on pages sharing one browser context, with their screen positions set side by side (the second 50 px lower) and stacked: discovery, portal segments, handoff A→B with the y correction, a mouse flick B→A, a downward handoff into the stacked window, close, heartbeat timeout, phone width, console clean.

## How it works
- **Coordinates** ([app.js](app.js#L37)): everything shared between windows is in desktop screen pixels. The viewport's top-left is `x = screenX + side border`, `y = screenY + (outerHeight − innerHeight·z − border)`, where `z` is the page zoom: `outerWidth / innerWidth` snapped to the browser's zoom steps (window borders alone keep it at 1). A ball at local `(bx, by)` is at desktop `(x + bx·z, y + by·z)`; velocities and radius are scaled by `z` the same way, so two windows at different zoom levels still line up.
- **Portals** ([app.js](app.js#L70)): two windows touch when their window **frames** (screenX/screenY/outerWidth/outerHeight) are within 60 px edge to edge, so a window stacked below another counts even though its tab strip sits between the two pages. The portal is the part of that edge where the two **viewports** overlap by at least 40 px; the rest stays a wall.
- **One ball, one owner**: only the window that owns the ball runs its physics. On load a window waits 700 ms; if no peer reports `hasBall`, the lowest id spawns it. If two windows ever both own one, the larger id drops its copy.

## README questions

### Q1. What exactly is sent over BroadcastChannel when the ball crosses? If Window B sits lower than Window A, where is y adjusted?
`handoff` ([app.js](app.js#L181)) posts one message:
```js
{ type: 'handoff', from: myId, to: portal.peer, ballId, seq,
  sx: bounds.x + b.x * z, sy: bounds.y + b.y * z,   // ball centre in DESKTOP pixels (z = page zoom)
  vx: b.vx * z, vy: b.vy * z, r: b.r * z, hue, side }  // desktop px/s, radius, colour, which edge
```
The receiver converts back to its own viewport in `receiveBall` ([app.js](app.js#L208)):
```js
bounds = getWindowBounds();
const z = bounds.z;
ball = { x: (m.sx - bounds.x) / z, y: (m.sy - bounds.y) / z, vx: m.vx / z, vy: m.vy / z, ... };
```
If B's viewport top is 50 px lower on the desktop, `bounds.y` is 50 larger, so the local y comes out 50 px smaller and the ball lines up on screen with where it left A. In the test, a ball leaving A at y = 300 arrived in B at y = 250 with `vx = 700, vy = 0` unchanged, and on the way back left B at y ≈ 256 and arrived in A at y ≈ 306.

### Q2. The exact frame the ball hits the portal edge. How do you avoid sending several handoffs and spawning duplicate balls?
In `step` ([app.js](app.js#L230)), when the ball moves right (`vx > 0`) and its edge passes `W`, the code looks up a portal at the ball's centre y. No portal: it bounces. Portal: it keeps going, and on the frame its **centre** reaches `x >= W` it calls `handoff`. On that same frame `handoff` sets `ball.state = 'leaving'` before posting, and `step` returns early for any `leaving` ball, so no edge check (and so no second message) can run for it again. The leaving ball keeps sliding out of A, so for a moment it is drawn in both windows, which is the seamless part. It is deleted once it is fully outside **and** B has acknowledged it.

Duplicates are also stopped on the receiving side and when things go wrong:
- Every handoff carries `ballId + seq`; `receiveBall` keeps a `seenHandoffs` set and ignores a key it has seen.
- The receiver answers `ack`. If no ack arrives in 700 ms, or the receiving window closes while the ball is still sliding out, A takes the ball back (`takeBack`) and sends `cancel` for that `ballId + seq`; the receiver drops a copy it took late, and ignores a handoff older than 600 ms (each one carries `sentAt`). A window that was frozen and wakes up later therefore cannot create a second ball.
- Safety net: if no window has had the ball for 1.5 s (for example the window holding it was closed), the lowest-id window spawns a new one. Tested: the window holding the ball closed and the ball was back in the other window within 0.3 s.
- The receiver only bounces a ball off a wall when it moves *towards* that wall, so a ball entering through the left edge (moving right) is not pushed back, and it cannot be handed straight back.
- `spawn` messages remove any other ball, so Reset never leaves two balls.

## Tests
`tests/e2e.py` drives the app in headless Chromium and prints a JSON report (every user story above plus the console log). Development only, the page never loads it: `pip install playwright && playwright install chromium`, then `python3 tests/e2e.py . /tmp/out` (or add the live URL as a third argument).

## Limits
- Windows up to 60 px apart still count as touching; the ball then travels that gap out of sight, as it would on a real desk.
- DevTools docked inside a window changes its frame. Docked at the side, it is not mistaken for page zoom (real zoom also scales the frame's height). Docked at the bottom, the extra height (over 160 px) is detected and a typical 88 px top bar is assumed, so the vertical alignment can be off by a few pixels. Undocked DevTools has no effect.
- Browsers report window positions differently: on some Linux window managers (and on phones) `screenX/screenY` are 0 for every window, so they cannot know they are side by side; the HUD then says "Connected, but not touching". Windows on different monitors with different scaling may be off by a few pixels.
- A minimised or fully hidden window stops animating (browser rule); the ball pauses there until it is visible again.

Built by Touko Ursin with AI agents (Claude).
