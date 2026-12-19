// PortalTab — a ball that travels between browser windows (BroadcastChannel + requestAnimationFrame, vanilla JS)
const CHANNEL = 'portaltab-sync';
const HEARTBEAT_MS = 250;        // how often each window broadcasts its bounds
const PEER_TIMEOUT_MS = 1200;    // no heartbeat for this long = the window is gone (checked every 250 ms, so the wall is back within 1.5 s)
const EDGE_SNAP = 60;            // px: how close two window edges must be to count as touching
const MIN_OVERLAP = 40;          // px: shared edge length needed for a portal
const ACK_TIMEOUT_MS = 700;      // a handoff not acknowledged by then comes back
const MAX_SPEED = 2600;          // px/s
const GRAVITY = 1400;            // px/s^2 when gravity is on

const myId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
const shortId = (id) => id.replace(/-/g, '').slice(0, 4).toUpperCase();

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);
document.documentElement.classList.add('js');

// ---------- geometry ----------
// Page zoom: screenX/outerWidth are in screen pixels, innerWidth in CSS pixels. z = screen px per CSS px.
// outerWidth also contains window borders and a scrollbar-free frame, so the raw ratio is snapped to the
// browser's own zoom steps; anything close to 1 counts as 100%.
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
function zoomFactor() {
  const raw = window.outerWidth && window.innerWidth ? window.outerWidth / window.innerWidth : 1;
  let best = 1;
  for (const s of ZOOM_STEPS) if (Math.abs(raw - s) < Math.abs(raw - best)) best = s;
  if (Math.abs(raw - best) / best >= 0.05) return 1;
  // Real page zoom scales the height too; DevTools docked at the side only widens the frame. So the frame must
  // also be at least that much taller than the viewport, or this is not zoom.
  if (best > 1 && window.outerHeight / window.innerHeight < best - 0.03) return 1;
  return best;
}
const MAX_TOP_CHROME = 160;   // tabs + address bar + bookmarks bar; more than this means DevTools is docked at the bottom
const TYPICAL_TOP_CHROME = 88;
// The viewport (x, y, width, height) and the whole browser window frame (fx, fy, fw, fh), both in desktop screen pixels.
function getWindowBounds() {
  const z = zoomFactor();
  const w = window.innerWidth * z, h = window.innerHeight * z;
  const chromeX = Math.min(Math.max(0, (window.outerWidth - w) / 2), 8);             // side borders, if any (a docked DevTools panel is not a border)
  let chromeY = window.outerHeight ? Math.max(0, window.outerHeight - h - chromeX) : 0;  // tabs + address bar
  if (chromeY > MAX_TOP_CHROME) chromeY = TYPICAL_TOP_CHROME;   // the extra height is a bottom-docked DevTools panel, not top chrome
  return {
    id: myId, z,
    x: Math.round(window.screenX + chromeX), y: Math.round(window.screenY + chromeY), width: Math.round(w), height: Math.round(h),
    fx: window.screenX, fy: window.screenY, fw: window.outerWidth || Math.round(w), fh: window.outerHeight || Math.round(h),
    timestamp: Date.now(),
  };
}
let bounds = getWindowBounds();
let W = window.innerWidth, H = window.innerHeight, dpr = 1;
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (ball && ball.state === 'live' && !grab) { ball.x = clamp(ball.x, ball.r, W - ball.r); ball.y = clamp(ball.y, ball.r, H - ball.r); }
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- peers & portals ----------
const peers = new Map();   // id -> { bounds, hasBall, lastSeen }
const seenHandoffs = new Set();
const cancelled = new Set();

// Which of my edges touch another window, and which part of each edge is shared (in my local CSS px).
// Touching is decided on the window FRAMES (outer edges), so stacked windows count as touching even though
// the lower window's tab strip and address bar sit between the two viewports.
function computePortals() {
  const me = bounds;
  const z = me.z || 1;
  const list = [];
  for (const [pid, peer] of peers) {
    const p = peer.bounds;
    const pf = { x: p.fx ?? p.x, y: p.fy ?? p.y, w: p.fw ?? p.width, h: p.fh ?? p.height };
    const mf = { x: me.fx, y: me.fy, w: me.fw, h: me.fh };
    const v0 = Math.max(me.y, p.y), v1 = Math.min(me.y + me.height, p.y + p.height);   // shared viewport rows
    const h0 = Math.max(me.x, p.x), h1 = Math.min(me.x + me.width, p.x + p.width);     // shared viewport columns
    if (v1 - v0 >= MIN_OVERLAP) {
      if (Math.abs(pf.x - (mf.x + mf.w)) <= EDGE_SNAP) list.push({ side: 'right', peer: pid, from: (v0 - me.y) / z, to: (v1 - me.y) / z });
      else if (Math.abs(pf.x + pf.w - mf.x) <= EDGE_SNAP) list.push({ side: 'left', peer: pid, from: (v0 - me.y) / z, to: (v1 - me.y) / z });
    }
    if (h1 - h0 >= MIN_OVERLAP) {
      if (Math.abs(pf.y - (mf.y + mf.h)) <= EDGE_SNAP) list.push({ side: 'bottom', peer: pid, from: (h0 - me.x) / z, to: (h1 - me.x) / z });
      else if (Math.abs(pf.y + pf.h - mf.y) <= EDGE_SNAP) list.push({ side: 'top', peer: pid, from: (h0 - me.x) / z, to: (h1 - me.x) / z });
    }
  }
  return list;
}
let portals = [];
function portalAt(side, pos) {
  return portals.find((p) => p.side === side && pos >= p.from && pos <= p.to) || null;
}

// ---------- messaging ----------
const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null;
function post(msg) {
  if (!channel) return;
  try { channel.postMessage(Object.assign({ from: myId }, msg)); } catch { /* channel closed during unload */ }
}
function sendBounds() { post({ type: 'bounds', bounds, hasBall: !!ball && ball.state === 'live' }); }

if (channel) channel.onmessage = (ev) => {
  const m = ev.data;
  if (!m || typeof m !== 'object' || typeof m.type !== 'string' || typeof m.from !== 'string' || m.from === myId) return;
  if (m.to && m.to !== myId) return;
  switch (m.type) {
    case 'hello':
      touchPeer(m.from, m.bounds, false);
      sendBounds();
      break;
    case 'bounds':
      touchPeer(m.from, m.bounds, !!m.hasBall);
      resolveDuplicateBall(m.from, !!m.hasBall);
      break;
    case 'bye':
      dropPeer(m.from, 'closed');
      break;
    case 'spawn':
      if (ball && m.ballId !== ball.id) { ball = null; toast('Ball respawned in window ' + shortId(m.from)); }
      break;
    case 'handoff':
      receiveBall(m);
      break;
    case 'cancel':
      cancelled.add(m.from + ':' + m.ballId + ':' + m.seq);
      if (ball && ball.id === m.ballId && ball.handoffSeq === m.seq && ball.handoffFrom === m.from) { ball = null; refreshHud(); }
      break;
    case 'gravity':
      if (typeof m.on === 'boolean' && m.on !== gravity) { gravity = m.on; refreshHud(); }
      break;
    case 'ack':
      if (ball && ball.state === 'leaving' && ball.id === m.ballId && ball.seq === m.seq) ball.acked = true;
      break;
  }
};

function touchPeer(pid, b, hasBall) {
  if (!b || typeof b.x !== 'number' || typeof b.width !== 'number') return;
  const isNew = !peers.has(pid);
  peers.set(pid, { bounds: b, hasBall, lastSeen: performance.now() });
  if (isNew) { toast('Window ' + shortId(pid) + ' connected'); refreshHud(); }
}
function dropPeer(pid, why) {
  if (!peers.delete(pid)) return;
  portals = computePortals();
  if (ball && ball.state === 'leaving' && ball.leavingTo === pid) takeBack('The other window closed while the ball was crossing: it came back');
  toast('Window ' + shortId(pid) + (why === 'closed' ? ' closed' : ' stopped answering') + ': that edge is a wall again');
  refreshHud();
  if (!ball) setTimeout(maybeSpawn, 300);
}
// Two windows can both spawn a ball if they start at the same moment; the one with the larger id gives way.
function resolveDuplicateBall(pid, peerHasBall) {
  if (peerHasBall && ball && ball.state === 'live' && !grab && performance.now() - ball.bornAt > 1000 && pid < myId) {
    ball = null;
    refreshHud();
  }
}

// ---------- the ball ----------
let ball = null;         // { id, x, y, vx, vy, r, hue, state: 'live' | 'leaving', seq, acked, sentAt, bornAt, trail }
let seqCounter = 0;
let gravity = false;
const newBallId = () => myId.slice(0, 8) + '-' + Date.now().toString(36);

function spawnBall() {
  const ang = Math.random() * Math.PI * 2;
  ball = { id: newBallId(), x: W / 2, y: H / 2, vx: Math.cos(ang) * 520, vy: Math.sin(ang) * 520, r: Math.max(18, Math.min(30, Math.min(W, H) * 0.035)), hue: 12, state: 'live', bornAt: performance.now(), trail: [] };
  post({ type: 'spawn', ballId: ball.id });
  sendBounds();
  refreshHud();
}
function maybeSpawn() {
  if (ball) return;
  for (const p of peers.values()) if (p.hasBall) return;      // someone else has it
  const ids = [myId, ...peers.keys()].sort();
  if (ids[0] === myId || peers.size === 0) spawnBall();       // lowest id spawns, so only one window does
}

function handoff(portal) {
  const b = ball;
  b.state = 'leaving';                       // from this frame on this window never checks edges for this ball again
  b.seq = ++seqCounter;
  b.acked = false;
  b.sentAt = performance.now();
  b.leavingTo = portal.peer;
  const z = bounds.z || 1;   // everything on the wire is in desktop screen pixels
  post({ type: 'handoff', to: portal.peer, sentAt: Date.now(), gravity, ballId: b.id, seq: b.seq, sx: bounds.x + b.x * z, sy: bounds.y + b.y * z, vx: b.vx * z, vy: b.vy * z, r: b.r * z, hue: b.hue, side: portal.side });
  sendBounds();
}
// The handoff failed (no ack in time, or the receiver closed): this window owns the ball again.
// A 'cancel' tells the receiver to drop any late copy, so there is never a second ball.
function takeBack(msg) {
  const b = ball;
  if (!b || b.state !== 'leaving') return;
  post({ type: 'cancel', ballId: b.id, seq: b.seq });
  b.state = 'live';
  b.id = newBallId();
  if (b.x > W - b.r) { b.x = W - b.r; b.vx = -Math.abs(b.vx); }
  if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx); }
  if (b.y > H - b.r) { b.y = H - b.r; b.vy = -Math.abs(b.vy); }
  if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy); }
  toast(msg);
  sendBounds();
  refreshHud();
}
function receiveBall(m) {
  if (typeof m.sentAt === 'number' && Date.now() - m.sentAt > ACK_TIMEOUT_MS - 100) return;   // too late: the sender has taken it back
  if (cancelled.has(m.from + ':' + m.ballId + ':' + m.seq)) return;
  const key = m.from + ':' + m.ballId + ':' + m.seq;   // seq counts per sender, so the sender is part of the key
  if (seenHandoffs.has(key)) return;           // duplicate message: ignore
  seenHandoffs.add(key);
  if (seenHandoffs.size > 200) seenHandoffs.delete(seenHandoffs.values().next().value);
  if (![m.sx, m.sy, m.vx, m.vy, m.r].every(Number.isFinite)) return;
  bounds = getWindowBounds();
  // Shared screen space -> my viewport: subtracting MY top-left lines the ball up even if my window sits lower or higher.
  const z = bounds.z || 1;
  ball = { id: m.ballId, handoffSeq: m.seq, handoffFrom: m.from, x: (m.sx - bounds.x) / z, y: (m.sy - bounds.y) / z, vx: m.vx / z, vy: m.vy / z, r: m.r / z, hue: m.hue, state: 'live', bornAt: performance.now(), trail: [] };
  if (typeof m.gravity === 'boolean') gravity = m.gravity;
  // Keep the ball fully inside along the edge it came through (the shared segment may end near a corner).
  if (m.side === 'left' || m.side === 'right') ball.y = clamp(ball.y, ball.r, H - ball.r);
  else ball.x = clamp(ball.x, ball.r, W - ball.r);
  post({ type: 'ack', to: m.from, ballId: m.ballId, seq: m.seq });
  flashEdge(({ left: 'right', right: 'left', top: 'bottom', bottom: 'top' })[m.side]);
  sendBounds();
  refreshHud();
}

function step(dt) {
  if (!ball) return;
  const b = ball;
  if (grab) return;
  if (gravity && b.state === 'live') b.vy += GRAVITY * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.trail.push(b.x, b.y);
  if (b.trail.length > 28) b.trail.splice(0, 2);

  if (b.state === 'leaving') {
    const gone = b.x + b.r < 0 || b.x - b.r > W || b.y + b.r < 0 || b.y - b.r > H;
    if (gone && b.acked) { ball = null; refreshHud(); return; }
    if (!b.acked && performance.now() - b.sentAt > ACK_TIMEOUT_MS) takeBack('The other window did not answer: the ball came back');
    return;
  }
  const rest = gravity ? 0.86 : 1;
  // Right / left edges. Portal check uses the ball centre; the ball passes when its centre crosses the edge.
  if (b.vx > 0 && b.x + b.r > W) {
    const p = portalAt('right', b.y);
    if (p) { if (b.x >= W) return handoff(p); }
    else { b.x = W - b.r; b.vx = -b.vx * rest; }
  } else if (b.vx < 0 && b.x - b.r < 0) {
    const p = portalAt('left', b.y);
    if (p) { if (b.x <= 0) return handoff(p); }
    else { b.x = b.r; b.vx = -b.vx * rest; }
  }
  if (b.vy > 0 && b.y + b.r > H) {
    const p = portalAt('bottom', b.x);
    if (p) { if (b.y >= H) return handoff(p); }
    else { b.y = H - b.r; b.vy = -b.vy * rest; if (gravity && Math.abs(b.vy) < 60) b.vy = 0; }
  } else if (b.vy < 0 && b.y - b.r < 0) {
    const p = portalAt('top', b.x);
    if (p) { if (b.y <= 0) return handoff(p); }
    else { b.y = b.r; b.vy = -b.vy * rest; }
  }
  if (gravity && b.y >= H - b.r - 0.5) b.vx *= Math.pow(0.6, dt);   // rolling friction on the floor
}

// ---------- click & flick ----------
let grab = null;   // { pointerId, samples: [{x, y, t}], dx, dy }
canvas.addEventListener('pointerdown', (e) => {
  if (!ball || ball.state !== 'live') { toast(ball ? 'The ball is crossing over…' : 'The ball is in another window'); return; }
  const dx = e.clientX - ball.x, dy = e.clientY - ball.y;
  if (Math.hypot(dx, dy) > ball.r + 16) { toast('Grab the ball, then flick'); return; }
  grab = { pointerId: e.pointerId, samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }], dx, dy };
  ball.vx = ball.vy = 0;
  ball.trail = [];
  canvas.setPointerCapture(e.pointerId);
  canvas.classList.add('grabbing');
});
canvas.addEventListener('pointermove', (e) => {
  if (!grab) {
    canvas.classList.toggle('can-grab', !!ball && ball.state === 'live' && Math.hypot(e.clientX - ball.x, e.clientY - ball.y) <= ball.r + 16);
    return;
  }
  if (e.pointerId !== grab.pointerId || !ball) return;
  ball.x = clamp(e.clientX - grab.dx, ball.r, W - ball.r);
  ball.y = clamp(e.clientY - grab.dy, ball.r, H - ball.r);
  const t = performance.now();
  grab.samples.push({ x: ball.x, y: ball.y, t });
  while (grab.samples.length > 2 && t - grab.samples[0].t > 90) grab.samples.shift();
});
function release(e) {
  if (!grab || (e && e.pointerId !== grab.pointerId)) return;
  const s = grab.samples;
  grab = null;
  canvas.classList.remove('grabbing');
  if (!ball) return;
  const a = s[0], z = s[s.length - 1];
  const dt = Math.max((z.t - a.t) / 1000, 1 / 120);
  let vx = (z.x - a.x) / dt, vy = (z.y - a.y) / dt;
  const sp = Math.hypot(vx, vy);
  if (sp > MAX_SPEED) { vx *= MAX_SPEED / sp; vy *= MAX_SPEED / sp; }
  if (performance.now() - z.t > 120) { vx = 0; vy = 0; }      // held still before letting go: just drop it
  ball.vx = vx; ball.vy = vy;
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('lostpointercapture', release);

// keyboard: arrows push the ball, R respawns, G toggles gravity
window.addEventListener('keydown', (e) => {
  if (e.target && e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
  const push = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (push && ball && ball.state === 'live') { e.preventDefault(); ball.vx += push[0] * 260; ball.vy += push[1] * 260; }
  else if (e.ctrlKey || e.metaKey || e.altKey) return;           // leave Ctrl+R (reload) and other shortcuts alone
  else if (e.key === 'r' || e.key === 'R') spawnBall();
  else if (e.key === 'g' || e.key === 'G') toggleGravity();
});

// ---------- drawing ----------
const flashes = { left: 0, right: 0, top: 0, bottom: 0 };
function flashEdge(side) { if (side) flashes[side] = performance.now(); }

function drawEdge(side, from, to, active, t) {
  ctx.save();
  ctx.lineCap = 'round';
  const line = (w, style, blur) => {
    ctx.beginPath();
    if (side === 'left') { ctx.moveTo(2, from); ctx.lineTo(2, to); }
    if (side === 'right') { ctx.moveTo(W - 2, from); ctx.lineTo(W - 2, to); }
    if (side === 'top') { ctx.moveTo(from, 2); ctx.lineTo(to, 2); }
    if (side === 'bottom') { ctx.moveTo(from, H - 2); ctx.lineTo(to, H - 2); }
    ctx.lineWidth = w; ctx.strokeStyle = style; ctx.shadowBlur = blur; ctx.shadowColor = style;
    ctx.stroke();
  };
  if (active) {
    const pulse = 0.6 + 0.4 * Math.sin(t / 260);
    const fl = Math.max(0, 1 - (t - flashes[side]) / 700);
    line(10 + 6 * fl, 'rgba(51, 195, 255,' + (0.25 + 0.2 * pulse + 0.4 * fl) + ')', 28 + 20 * fl);
    line(4, 'rgba(51, 195, 255, .95)', 12);
  } else {
    line(4, 'rgba(22, 22, 26, .14)', 0);
  }
  ctx.restore();
}

function draw(t) {
  ctx.clearRect(0, 0, W, H);
  // dotted floor grid
  ctx.fillStyle = 'rgba(22, 22, 26, .07)';
  for (let x = 24; x < W; x += 32) for (let y = 24; y < H; y += 32) ctx.fillRect(x, y, 2, 2);

  // walls everywhere, glow where an edge is shared with another window
  ['left', 'right', 'top', 'bottom'].forEach((side) => {
    const len = side === 'left' || side === 'right' ? H : W;
    const segs = portals.filter((p) => p.side === side).map((p) => [clamp(p.from, 0, len), clamp(p.to, 0, len)]).sort((a, b) => a[0] - b[0]);
    let pos = 0;
    for (const [a, b] of segs) { if (a > pos) drawEdge(side, pos, a, false, t); drawEdge(side, a, b, true, t); pos = Math.max(pos, b); }
    if (pos < len) drawEdge(side, pos, len, false, t);
  });

  if (!ball) {
    let holder = null;
    for (const [pid, p] of peers) if (p.hasBall) holder = pid;
    ctx.fillStyle = 'rgba(22, 22, 26, .35)';
    ctx.font = '600 15px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(holder ? 'The ball is in window ' + shortId(holder) : 'No ball here', W / 2, H / 2);
    return;
  }
  const b = ball;
  // trail
  for (let i = 0; i < b.trail.length; i += 2) {
    const k = i / b.trail.length;
    ctx.beginPath();
    ctx.arc(b.trail[i], b.trail[i + 1], b.r * (0.25 + 0.6 * k), 0, Math.PI * 2);
    ctx.fillStyle = 'hsla(' + b.hue + ', 95%, 62%,' + (0.05 + 0.18 * k) + ')';
    ctx.fill();
  }
  // shadow + ball
  ctx.save();
  ctx.shadowColor = 'rgba(255, 90, 60, .45)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 6;
  const g = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.4, b.r * 0.1, b.x, b.y, b.r);
  g.addColorStop(0, 'hsl(' + (b.hue + 20) + ', 100%, 78%)');
  g.addColorStop(1, 'hsl(' + b.hue + ', 90%, 55%)');
  ctx.beginPath();
  ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
  if (grab) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r + 8, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(22, 22, 26, .25)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

// ---------- HUD ----------
const toastEl = $('toast');
let toastTimer = 0;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}
let lastHudKey = '';
function refreshHud() {
  const n = peers.size;
  const key = n + '|' + portals.map((p) => p.side + p.peer + Math.round(p.from) + Math.round(p.to)).join(',') + '|' + (ball ? ball.state : 'none') + gravity;
  if (key === lastHudKey) return;
  lastHudKey = key;
  $('wid').textContent = 'Window ' + shortId(myId);
  const conn = $('conn');
  conn.dataset.state = n ? 'on' : 'search';
  $('connText').textContent = n ? 'Connected to ' + n + ' window' + (n > 1 ? 's' : '') : (channel ? 'Looking for another window…' : 'BroadcastChannel is not supported here');
  const sides = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
  $('edges').textContent = portals.length
    ? 'Portals: ' + portals.map((p) => sides[p.side] + ' edge → ' + shortId(p.peer)).join(' · ')
    : n ? 'Connected, but not touching: put the windows edge to edge.' : 'Portals: none yet. Open a second window and put it next to this one.';
  $('edges').dataset.on = portals.length ? '1' : '';
  $('gravBtn').textContent = 'Gravity: ' + (gravity ? 'on' : 'off');
  $('gravBtn').setAttribute('aria-pressed', String(gravity));
}

$('spawnBtn').addEventListener('click', () => { spawnBall(); toast('New ball in this window'); });
$('gravBtn').addEventListener('click', toggleGravity);
function toggleGravity() { gravity = !gravity; post({ type: 'gravity', on: gravity }); refreshHud(); }
$('openBtn').addEventListener('click', () => {
  const w = window.outerWidth || 800, h = window.outerHeight || 600;
  const left = Math.round(window.screenX + w), top = Math.round(window.screenY);
  const win = window.open(location.href, 'portaltab-' + Date.now(), 'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top);
  toast(win ? 'Opened a window to the right. Drag it so the edges touch.' : 'Popup blocked: open this URL in a new window instead.');
});
$('helpBtn').addEventListener('click', () => {
  const help = $('help');
  help.hidden = !help.hidden;
  $('helpBtn').setAttribute('aria-expanded', String(!help.hidden));
});

// ---------- main loop ----------
let last = performance.now();
let lastBeat = 0;
let rafId = 0;
function frame(t) {
  const dt = Math.min((t - last) / 1000, 0.1);      // delta time (capped at 0.1 s so a stalled tab does not teleport the ball; sub-steps keep it exact)
  last = t;
  const nb = getWindowBounds();
  const moved = nb.x !== bounds.x || nb.y !== bounds.y || nb.width !== bounds.width || nb.height !== bounds.height;
  bounds = nb;
  if (moved) { sendBounds(); lastBeat = t; }          // regular heartbeats come from the timer below
  portals = computePortals();
  // fixed sub-steps keep fast balls from tunnelling through the edge checks
  const steps = Math.max(1, Math.ceil((ball ? Math.hypot(ball.vx, ball.vy) : 0) * dt / 12));
  for (let i = 0; i < steps && ball; i++) step(dt / steps);
  draw(t);
  refreshHud();
  rafId = requestAnimationFrame(frame);
}

// ---------- start & teardown ----------
let closed = false;
function teardown() {
  if (closed) return;
  closed = true;
  post({ type: 'bye' });
  cancelAnimationFrame(rafId);
  clearInterval(beatTimer);
  if (channel) channel.close();
}
window.addEventListener('beforeunload', teardown);
window.addEventListener('pagehide', teardown);
window.addEventListener('resize', resize);
// bfcache: a page restored from the back/forward cache had its channel closed in teardown, so start fresh
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
// The heartbeat also runs on a timer, because requestAnimationFrame stops in minimised or hidden windows.
let noBallSince = 0;
const beatTimer = setInterval(() => {
  if (closed) return;
  bounds = getWindowBounds();
  sendBounds();
  lastBeat = performance.now();
  const now = performance.now();
  for (const [pid, p] of peers) if (now - p.lastSeen > PEER_TIMEOUT_MS) dropPeer(pid, 'timeout');
  // Safety net: if no window has had the ball for 1.5 s (it was lost with a closed window), respawn it once.
  const someoneHasIt = !!ball || [...peers.values()].some((p) => p.hasBall);
  if (someoneHasIt) noBallSince = 0;
  else if (!noBallSince) noBallSince = now;
  else if (now - noBallSince > PEER_TIMEOUT_MS) { noBallSince = 0; maybeSpawn(); }
}, HEARTBEAT_MS);

resize();
refreshHud();
post({ type: 'hello', bounds });
setTimeout(maybeSpawn, 700);
rafId = requestAnimationFrame(frame);
window.PortalTab = { get ball() { return ball; }, get peers() { return peers; }, get portals() { return portals; }, id: myId, getWindowBounds };
