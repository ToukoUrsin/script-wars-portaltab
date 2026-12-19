# PortalTab (2-Window Edition) — cross-window physics handoff

**Live:** https://toukoursin.github.io/script-wars-portaltab/

Open the page in two browser windows, put them side by side, and flick the ball: it rolls through the shared edge into the other window, keeping its height, speed and angle. The shared edge glows; close one window and within 1.5 s that edge is a solid wall again.

Script Wars 2026, Task 03 (Moderate, 2 checkpoints). Vanilla HTML, CSS and JavaScript: `BroadcastChannel`, `requestAnimationFrame`, window geometry APIs, `crypto.randomUUID()`, a canvas. No physics engine, no libraries.

![The ball crossing from the left window into the right one, which sits 60 px lower](docs/two-windows.png)

| Connected: right edge glows | One window alone (all walls) | Phone |
|---|---|---|
| ![connected](docs/connected.png) | ![alone](docs/alone.png) | ![phone](docs/mobile.png) |

## Setup (two windows)
1. Open https://toukoursin.github.io/script-wars-portaltab/ and click **Open 2nd window**. It opens a window of the same size directly to the right (if your browser blocks it, open the same URL in a new *window*, not a tab).
2. Move or snap the two windows so they sit side by side (left/right) with their edges touching. Top/bottom also works.
3. Both HUDs show **Connected to 1 window**, and the touching edges light up blue: that is the portal. Only the part of the edge the two windows share is a portal; the rest stays a wall.
4. Grab the ball with the mouse (or a finger) and let go while moving to flick it. Aim at the blue edge.
5. **Reset / spawn ball** puts a fresh ball in this window (any other ball disappears, so there is only ever one). **Gravity** toggles gravity. Keyboard: arrow keys push the ball, **R** respawns, **G** toggles gravity.

Both windows must be visible (not minimised) so the browser keeps animating them.

## Checkpoints and user stories
**Checkpoint 1 — physics & peer discovery**
- [x] Ball on an HTML5 canvas with delta-time motion (`dt` from `requestAnimationFrame`, capped at 1/30 s, sub-stepped for fast balls) that bounces off the viewport walls.
- [x] Click-and-flick: drag the ball and release; the launch velocity is measured from the last 90 ms of pointer movement (direction and speed are yours).
- [x] Peer discovery over `BroadcastChannel('portaltab-sync')`: a `hello` on load, then each window broadcasts its bounds every 250 ms and at once when it moves or resizes. HUD shows this window's id and the connection status.

**Checkpoint 2 — horizontal portal handoff & heartbeat**
- [x] Local viewport ↔ shared desktop coordinates with window chrome offsets (`getWindowBounds`).
- [x] Seamless left/right handoff keeping vertical position (corrected for windows at different heights), velocity and angle; the ball is drawn partly in both windows while it crosses.
- [x] Active portal edges glow (only the shared segment), with a flash when the ball arrives.
- [x] Heartbeat: a window that stops broadcasting for 1.5 s is dropped and its edge reverts to a wall (measured 1.45 s in the test with heartbeats cut and no goodbye message); a normal close sends `bye` and the edge reverts at once (0.1 s).
- [x] **Reset / Spawn Ball** button.
- [x] Optional: vertical (top/bottom) handoff and 3+ windows (every peer is checked against all four edges).
- [x] Zero console errors and clean teardown on `beforeunload` / `pagehide`: `bye` message, `cancelAnimationFrame`, `channel.close()`.
- [x] This README: setup, screenshots, live deploy.

Tested with Playwright on two pages sharing one browser context, with their screen positions set side by side (the second 50 px lower): discovery, portal segments, handoff A→B with the y correction, a mouse flick B→A, close, heartbeat timeout, phone width, console clean.

## How it works
- **Coordinates** ([app.js](app.js#L21)): `x = screenX + side border`, `y = screenY + (outerHeight − innerHeight − border)`, so (x, y) is the desktop position of the viewport's top-left pixel. Desktop position of the ball = `bounds + local position`.
- **Portals** ([app.js](app.js#L43)): for each peer, if its left edge is within 60 px of my right edge and the two windows share at least 40 px vertically, the shared range `[max(myTop, peerTop), min(myBottom, peerBottom)]` (converted to my local y) becomes a portal on my right edge. Same for left, top and bottom.
- **One ball, one owner**: only the window that owns the ball runs its physics. On load a window waits 700 ms; if no peer reports `hasBall`, the lowest id spawns it. If two windows ever both own one, the larger id drops its copy.

## README questions

### Q1. What exactly is sent over BroadcastChannel when the ball crosses? If Window B sits lower than Window A, where is y adjusted?
`handoff` ([app.js](app.js#L143)) posts one message:
```js
{ type: 'handoff', from: myId, to: portal.peer, ballId, seq,
  sx: bounds.x + b.x, sy: bounds.y + b.y,   // ball centre in DESKTOP coordinates
  vx, vy, r, hue, side }                     // velocity in px/s, radius, colour, which edge
```
The receiver converts back to its own viewport in `receiveBall` ([app.js](app.js#L153)):
```js
bounds = getWindowBounds();
ball = { x: m.sx - bounds.x, y: m.sy - bounds.y, vx: m.vx, vy: m.vy, ... };
```
If B's viewport top is 50 px lower on the desktop, `bounds.y` is 50 larger, so the local y comes out 50 px smaller and the ball lines up on screen with where it left A. In the test, a ball leaving A at y = 300 arrived in B at y = 250 with `vx = 700, vy = 0` unchanged, and on the way back left B at y ≈ 256 and arrived in A at y ≈ 306.

### Q2. The exact frame the ball hits the portal edge. How do you avoid sending several handoffs and spawning duplicate balls?
In `step` ([app.js](app.js#L195)), when the ball moves right (`vx > 0`) and its edge passes `W`, the code looks up a portal at the ball's centre y. No portal: it bounces. Portal: it keeps going, and on the frame its **centre** reaches `x >= W` it calls `handoff`. On that same frame `handoff` sets `ball.state = 'leaving'` before posting, and `step` returns early for any `leaving` ball, so no edge check (and so no second message) can run for it again. The leaving ball keeps sliding out of A, so for a moment it is drawn in both windows, which is the seamless part. It is deleted once it is fully outside **and** B has acknowledged it.

Duplicates are also stopped on the receiving side and when things go wrong:
- Every handoff carries `ballId + seq`; `receiveBall` keeps a `seenHandoffs` set and ignores a key it has seen.
- The receiver answers `ack`; if no ack arrives in 700 ms (the other window closed mid-flight) A takes the ball back and bounces it, so the ball is never lost.
- The receiver only bounces a ball off a wall when it moves *towards* that wall, so a ball entering through the left edge (moving right) is not pushed back, and it cannot be handed straight back.
- `spawn` messages remove any other ball, so Reset never leaves two balls.

## Limits
- Browsers report window positions differently: on some Linux window managers (and on phones) `screenX/screenY` are 0 for every window, so they cannot know they are side by side; the HUD then says "Connected, but not touching". Windows on different monitors with different scaling may be off by a few pixels.
- A minimised or fully hidden window stops animating (browser rule); the ball pauses there until it is visible again.

Built by Touko Ursin with AI agents (Claude).
