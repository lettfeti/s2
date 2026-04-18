(() => {
  'use strict';

  // =====================================================================
  //                          CONFIG & CONSTANTS
  // =====================================================================

  const COLS = 20;
  const ROWS = 28;
  const START_LENGTH = 4;

  const TICK_BASE_MS = 145;       // starting cadence (~6.9 Hz)
  const TICK_MIN_MS = 85;         // fastest
  const TICK_SPEEDUP_PER_FOOD_MS = 3;

  const COUNTDOWN_SEC = 3;
  const POST_ROUND_DELAY_MS = 1100;

  const PEER_PREFIX = 's2-lettfeti-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const STORAGE_STATS = 's2_stats_v1';
  const STORAGE_NAME = 's2_name_v1';

  // slot 0 = HOST (green), slot 1 = JOINER (pink)
  const COLORS = [
    { main: '#7fff6a', glow: '#b0ffa2', dark: '#3fa845' },
    { main: '#ff6ac0', glow: '#ffb0dc', dark: '#a83f84' },
  ];

  // =====================================================================
  //                               STATE
  // =====================================================================

  const S = {
    screen: 'home',

    // net
    peer: null,
    conn: null,
    code: null,
    isHost: false,
    connected: false,

    // identity
    myName: '',
    oppName: 'Opponent',
    mySlot: 0,                  // host fills 0, joiner fills 1
    oppSlot: 1,

    // match
    rounds: { mine: 0, opp: 0, draws: 0 },

    // round
    snakes: null,               // [{body[], dir, queue[], alive, score, deathReason}]
    food: null,                 // {x, y}
    tickMs: TICK_BASE_MS,
    phase: 'idle',              // 'idle' | 'countdown' | 'playing' | 'over'
    countdownT: COUNTDOWN_SEC,
    winnerSlot: null,           // 0, 1, 'draw', or null
    foodsEaten: 0,

    // rematch
    myWantsRematch: false,
    oppWantsRematch: false,

    // loop / timing
    lastFrame: 0,
    tickAcc: 0,
    countdownAcc: 0,
    overAcc: 0,
  };

  const $ = (id) => document.getElementById(id);

  // =====================================================================
  //                          UTILITIES
  // =====================================================================

  function genCode() {
    let out = '';
    const buf = new Uint32Array(6);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    for (let i = 0; i < 6; i++) out += CODE_CHARS[buf[i] % CODE_CHARS.length];
    return out;
  }
  function peerIdFromCode(code) { return PEER_PREFIX + code.toUpperCase() + '-host'; }

  function show(screen) {
    S.screen = screen;
    document.querySelectorAll('.screen').forEach((el) => {
      el.hidden = el.dataset.screen !== screen;
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function opposite(a, b) {
    return (a === 'up' && b === 'down') || (a === 'down' && b === 'up')
        || (a === 'left' && b === 'right') || (a === 'right' && b === 'left');
  }
  function step(p, dir) {
    if (dir === 'up')    return { x: p.x,     y: p.y - 1 };
    if (dir === 'down')  return { x: p.x,     y: p.y + 1 };
    if (dir === 'left')  return { x: p.x - 1, y: p.y };
    return                    { x: p.x + 1, y: p.y };
  }
  function inBounds(p) { return p.x >= 0 && p.x < COLS && p.y >= 0 && p.y < ROWS; }

  // =====================================================================
  //                          STATS PERSISTENCE
  // =====================================================================

  function loadStats() {
    try { return JSON.parse(localStorage.getItem(STORAGE_STATS) || '{}'); }
    catch { return {}; }
  }
  function saveStats(stats) { localStorage.setItem(STORAGE_STATS, JSON.stringify(stats)); }
  function recordResult(opp, result) {
    const stats = loadStats();
    const key = opp || 'Opponent';
    if (!stats[key]) stats[key] = { w: 0, l: 0, d: 0 };
    stats[key][result] = (stats[key][result] || 0) + 1;
    saveStats(stats);
  }

  // =====================================================================
  //                          ROUND LIFECYCLE
  // =====================================================================

  function newSnake(slot) {
    const row = slot === 0 ? 8 : ROWS - 9;
    const col = slot === 0 ? START_LENGTH - 1 : COLS - START_LENGTH;
    const dir = slot === 0 ? 'right' : 'left';
    const body = [];
    for (let i = 0; i < START_LENGTH; i++) {
      const x = slot === 0 ? col - i : col + i;
      body.push({ x, y: row });
    }
    return { slot, body, dir, queue: [], alive: true, score: 0, deathReason: null };
  }

  function placeFood() {
    // pick random empty cell
    const occupied = new Set();
    for (const sn of S.snakes) for (const seg of sn.body) occupied.add(seg.y * COLS + seg.x);
    const free = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!occupied.has(y * COLS + x)) free.push({ x, y });
      }
    }
    if (!free.length) return null;
    return free[(Math.random() * free.length) | 0];
  }

  function startRound() {
    S.snakes = [newSnake(0), newSnake(1)];
    S.food = placeFood();
    S.tickMs = TICK_BASE_MS;
    S.phase = 'countdown';
    S.countdownT = COUNTDOWN_SEC;
    S.countdownAcc = 0;
    S.tickAcc = 0;
    S.overAcc = 0;
    S.winnerSlot = null;
    S.foodsEaten = 0;
    S.myWantsRematch = false;
    S.oppWantsRematch = false;
    $('endbar').hidden = true;
    updateHUD();
    render();
    if (S.isHost) sendState();      // immediate push so joiner sees countdown too
    show('game');
  }

  function endRound(winnerSlot) {
    S.phase = 'over';
    S.winnerSlot = winnerSlot;
    S.overAcc = 0;
    if (winnerSlot === 'draw') S.rounds.draws++;
    else if (winnerSlot === S.mySlot) S.rounds.mine++;
    else S.rounds.opp++;

    const result = winnerSlot === 'draw' ? 'd' : (winnerSlot === S.mySlot ? 'w' : 'l');
    recordResult(S.oppName, result);
    if (S.isHost) sendState();
    showEndBar();
  }

  // =====================================================================
  //                           TICK (HOST)
  // =====================================================================

  function applyQueuedDir(sn) {
    while (sn.queue.length) {
      const next = sn.queue.shift();
      if (next !== sn.dir && !opposite(next, sn.dir)) {
        sn.dir = next;
        break;
      }
      // else: discard (same dir or 180° reverse) and look at next queued
    }
  }

  // One simulation tick. Host only.
  function tickHost() {
    const s0 = S.snakes[0], s1 = S.snakes[1];
    // commit next dirs
    applyQueuedDir(s0);
    applyQueuedDir(s1);

    // compute new heads
    const h0 = step(s0.body[0], s0.dir);
    const h1 = step(s1.body[0], s1.dir);

    // will each eat food this tick?
    const ate0 = S.food && h0.x === S.food.x && h0.y === S.food.y;
    const ate1 = S.food && h1.x === S.food.x && h1.y === S.food.y;

    // wall
    if (!inBounds(h0)) { s0.alive = false; s0.deathReason = 'wall'; }
    if (!inBounds(h1)) { s1.alive = false; s1.deathReason = 'wall'; }

    // head-on collision: same new head cell
    if (s0.alive && s1.alive && h0.x === h1.x && h0.y === h1.y) {
      s0.alive = false; s1.alive = false;
      s0.deathReason = s1.deathReason = 'head-on';
    }
    // swap: s0's head goes to s1's current head and vice versa
    if (s0.alive && s1.alive &&
        h0.x === s1.body[0].x && h0.y === s1.body[0].y &&
        h1.x === s0.body[0].x && h1.y === s0.body[0].y) {
      s0.alive = false; s1.alive = false;
      s0.deathReason = s1.deathReason = 'head-on';
    }

    // self / other body (tail moves out, so exclude last segment unless that snake eats)
    function bodyHit(head, owner, ownerAte, other, otherAte) {
      // own body (skip tail if not eating)
      const ownCheck = ownerAte ? owner.body : owner.body.slice(0, -1);
      for (const seg of ownCheck) if (seg.x === head.x && seg.y === head.y) return 'self';
      // other body (skip other's tail if they're not eating)
      if (!other.alive) {
        for (const seg of other.body) if (seg.x === head.x && seg.y === head.y) return 'other';
      } else {
        const oCheck = otherAte ? other.body : other.body.slice(0, -1);
        for (const seg of oCheck) if (seg.x === head.x && seg.y === head.y) return 'other';
      }
      return null;
    }
    if (s0.alive) {
      const hit = bodyHit(h0, s0, ate0, s1, ate1);
      if (hit) { s0.alive = false; s0.deathReason = hit; }
    }
    if (s1.alive) {
      const hit = bodyHit(h1, s1, ate1, s0, ate0);
      if (hit) { s1.alive = false; s1.deathReason = hit; }
    }

    // apply movement (only for survivors — dead ones freeze in place)
    if (s0.alive) {
      s0.body.unshift(h0);
      if (ate0) { s0.score++; } else { s0.body.pop(); }
    }
    if (s1.alive) {
      s1.body.unshift(h1);
      if (ate1) { s1.score++; } else { s1.body.pop(); }
    }

    // respawn food if eaten
    if (ate0 || ate1) {
      S.foodsEaten++;
      S.food = placeFood();
      // speed up a tad
      S.tickMs = Math.max(TICK_MIN_MS, TICK_BASE_MS - S.foodsEaten * TICK_SPEEDUP_PER_FOOD_MS);
    }

    // round end?
    if (!s0.alive && !s1.alive) {
      // both dead same tick
      if (s0.score > s1.score) endRound(0);
      else if (s1.score > s0.score) endRound(1);
      else endRound('draw');
    } else if (!s0.alive) {
      endRound(1);
    } else if (!s1.alive) {
      endRound(0);
    } else {
      sendState();
    }
  }

  // =====================================================================
  //                            GAME LOOP
  // =====================================================================

  function loop(now) {
    const dt = Math.min(100, now - S.lastFrame);
    S.lastFrame = now;

    if (S.screen === 'game' && S.phase !== 'idle') {
      if (S.isHost) {
        if (S.phase === 'countdown') {
          S.countdownAcc += dt;
          if (S.countdownAcc >= 1000) {
            S.countdownAcc -= 1000;
            S.countdownT--;
            // countdownT reaches 0 → one tick showing "Go!", then start playing
            if (S.countdownT < 0) {
              S.phase = 'playing';
              S.tickAcc = 0;
              hideCountdown();
            }
            sendState();
          }
        } else if (S.phase === 'playing') {
          S.tickAcc += dt;
          while (S.tickAcc >= S.tickMs && S.phase === 'playing') {
            S.tickAcc -= S.tickMs;
            tickHost();
          }
        }
      } else {
        // joiner: countdown display fed by snapshots; nothing to simulate
      }
    }

    render();
    updateCountdown();
    requestAnimationFrame(loop);
  }

  // =====================================================================
  //                              PeerJS
  // =====================================================================

  const TRANSIENT = new Set(['network', 'socket-error', 'socket-closed', 'server-error', 'disconnected']);
  const ERR_MSG = {
    'network': 'Network issue — check your connection',
    'socket-error': 'Network issue — check your connection',
    'socket-closed': 'Connection dropped',
    'server-error': 'Matchmaking server unavailable',
    'disconnected': 'Disconnected from matchmaking',
    'browser-incompatible': 'Browser does not support WebRTC',
    'peer-unavailable': 'Could not find that game. Check the code.',
    'invalid-id': 'Invalid game code',
    'unavailable-id': 'Code already in use',
  };
  function errText(e) { return (e && ERR_MSG[e.type]) || (e && e.message) || 'Unknown error'; }

  function createPeer(id) {
    if (typeof Peer === 'undefined') throw new Error('PeerJS failed to load. Reload the page.');
    const opts = { debug: 1 };
    return id ? new Peer(id, opts) : new Peer(opts);
  }

  let hostRetries = 0, joinRetries = 0;

  function hostGame() {
    const code = genCode();
    S.code = code;
    S.isHost = true;
    S.mySlot = 0; S.oppSlot = 1;
    S.rounds = { mine: 0, opp: 0, draws: 0 };
    show('waiting');
    $('codeDisplay').textContent = code;
    $('hostStatus').textContent = 'Starting…';
    $('hostRetryBtn').hidden = true;
    $('hostSpinner').hidden = false;

    destroyPeer();
    let peer;
    try { peer = createPeer(peerIdFromCode(code)); }
    catch (e) {
      $('hostStatus').textContent = e.message;
      $('hostSpinner').hidden = true; $('hostRetryBtn').hidden = false;
      return;
    }
    S.peer = peer;

    peer.on('open', () => {
      hostRetries = 0;
      $('hostStatus').textContent = 'Waiting for opponent…';
    });
    peer.on('connection', (conn) => {
      if (S.conn && S.conn.open) { try { conn.close(); } catch {} return; }
      S.conn = conn;
      setupConn(conn);
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });
    peer.on('error', (err) => {
      console.error('[host] peer error', err);
      if (err.type === 'unavailable-id') { destroyPeer(); setTimeout(hostGame, 200); return; }
      if (TRANSIENT.has(err.type) && hostRetries < 2) {
        hostRetries++;
        $('hostStatus').textContent = `Network hiccup, retrying (${hostRetries}/2)…`;
        destroyPeer();
        setTimeout(hostGame, 800 * hostRetries);
        return;
      }
      $('hostStatus').textContent = errText(err);
      $('hostSpinner').hidden = true; $('hostRetryBtn').hidden = false;
    });
  }

  function joinGame(code) {
    code = (code || '').toUpperCase().trim();
    if (code.length !== 6) { $('joinStatus').textContent = 'Code must be 6 characters.'; return; }
    S.code = code;
    S.isHost = false;
    S.mySlot = 1; S.oppSlot = 0;
    S.rounds = { mine: 0, opp: 0, draws: 0 };
    show('connecting');
    $('connectStatus').textContent = 'Finding opponent…';
    $('joinRetryBtn').hidden = true;

    destroyPeer();
    let peer;
    try { peer = createPeer(null); }
    catch (e) { $('connectStatus').textContent = e.message; $('joinRetryBtn').hidden = false; return; }
    S.peer = peer;

    peer.on('open', () => {
      joinRetries = 0;
      $('connectStatus').textContent = 'Connecting to opponent…';
      const conn = peer.connect(peerIdFromCode(code), { reliable: true });
      S.conn = conn;
      setupConn(conn);
      setTimeout(() => {
        if (!S.connected && S.screen === 'connecting') {
          $('connectStatus').textContent = 'Could not find that game. Check the code.';
          $('joinRetryBtn').hidden = false;
        }
      }, 9000);
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });
    peer.on('error', (err) => {
      console.error('[join] peer error', err);
      if (TRANSIENT.has(err.type) && joinRetries < 2) {
        joinRetries++;
        $('connectStatus').textContent = `Network hiccup, retrying (${joinRetries}/2)…`;
        destroyPeer();
        setTimeout(() => joinGame(code), 800 * joinRetries);
        return;
      }
      if (S.screen === 'connecting') {
        $('connectStatus').textContent = errText(err);
        $('joinRetryBtn').hidden = false;
      }
    });
  }

  function setupConn(conn) {
    let helloSent = false;
    conn.on('open', () => {
      S.connected = true;
      setConnDot(true);
      if (!helloSent) {
        conn.send({ type: 'hello', name: S.myName });
        helloSent = true;
      }
    });
    conn.on('data', onMessage);
    conn.on('close', () => {
      S.connected = false;
      setConnDot(false);
      if (S.screen === 'game') {
        $('connText').textContent = 'Opponent disconnected';
        if (S.phase === 'playing' || S.phase === 'countdown') {
          S.phase = 'over';
          S.winnerSlot = S.mySlot;
          showEndBar(true);
        }
      } else if (S.screen === 'connecting') {
        $('connectStatus').textContent = 'Disconnected';
      } else if (S.screen === 'waiting') {
        $('hostStatus').textContent = 'Connection lost';
      }
    });
    conn.on('error', (e) => console.error('conn err', e));
  }

  function destroyPeer() {
    try { if (S.conn) S.conn.close(); } catch {}
    try { if (S.peer) S.peer.destroy(); } catch {}
    S.peer = null; S.conn = null; S.connected = false;
  }

  function send(msg) { if (S.conn && S.conn.open) S.conn.send(msg); }

  // =====================================================================
  //                           MESSAGING
  // =====================================================================

  function onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'hello': {
        S.oppName = (msg.name || 'Opponent').slice(0, 20);
        if (S.isHost) {
          // host starts the first round
          S.rounds = { mine: 0, opp: 0, draws: 0 };
          startRound();
        }
        break;
      }
      case 'dir': {
        if (!S.isHost) return;
        if (S.phase !== 'playing') return;
        const sn = S.snakes && S.snakes[S.oppSlot];
        if (sn && sn.alive) {
          const d = msg.dir;
          if (['up','down','left','right'].includes(d)) {
            if (sn.queue.length < 2) sn.queue.push(d);
          }
        }
        break;
      }
      case 'state': {
        // joiner applies full state
        applyState(msg);
        break;
      }
      case 'rematch': {
        S.oppWantsRematch = true;
        maybeStartRematch();
        break;
      }
      case 'bye': {
        if (S.screen === 'game') $('connText').textContent = 'Opponent left';
        break;
      }
    }
  }

  function sendState() {
    if (!S.isHost || !S.conn || !S.conn.open) return;
    S.conn.send({
      type: 'state',
      phase: S.phase,
      countdownT: S.countdownT,
      winnerSlot: S.winnerSlot,
      tickMs: S.tickMs,
      rounds: S.rounds,
      food: S.food,
      snakes: S.snakes.map((s) => ({
        slot: s.slot,
        body: s.body,
        dir: s.dir,
        alive: s.alive,
        score: s.score,
      })),
    });
  }

  function applyState(msg) {
    const prevPhase = S.phase;
    S.phase = msg.phase;
    S.countdownT = msg.countdownT;
    S.winnerSlot = msg.winnerSlot;
    S.tickMs = msg.tickMs;
    S.rounds = msg.rounds || S.rounds;
    S.food = msg.food;
    S.snakes = (msg.snakes || []).map((s) => ({
      slot: s.slot, body: s.body, dir: s.dir, queue: [],
      alive: s.alive, score: s.score, deathReason: null,
    }));
    if (S.screen !== 'game') show('game');
    if (prevPhase !== 'over' && S.phase === 'over') {
      // book-keeping handled locally (so joiner also records stats)
      const result = S.winnerSlot === 'draw' ? 'd'
        : (S.winnerSlot === S.mySlot ? 'w' : 'l');
      // only credit once, not again if further state packets say 'over'
      if (!S._recordedThisRound) {
        recordResult(S.oppName, result);
        S._recordedThisRound = true;
      }
      showEndBar();
    }
    if (S.phase === 'countdown') S._recordedThisRound = false;
    updateHUD();
  }

  // =====================================================================
  //                          REMATCH
  // =====================================================================

  function maybeStartRematch() {
    const btn = $('rematchBtn');
    if (S.myWantsRematch && S.oppWantsRematch) {
      if (S.isHost) startRound();
      else {
        // joiner just waits; host will start and push state
        btn.textContent = 'Starting…';
      }
      btn.disabled = false;
      btn.textContent = 'Rematch';
    } else if (S.oppWantsRematch && !S.myWantsRematch) {
      btn.textContent = 'Rematch (opponent ready)';
    }
  }

  function onRematchClicked() {
    if (!S.connected) { goHome(); return; }
    S.myWantsRematch = true;
    $('rematchBtn').textContent = 'Waiting for opponent…';
    $('rematchBtn').disabled = true;
    send({ type: 'rematch' });
    maybeStartRematch();
    setTimeout(() => { $('rematchBtn').disabled = false; }, 400);
  }

  // =====================================================================
  //                          INPUT (directions)
  // =====================================================================

  function sendDir(d) {
    if (S.phase !== 'playing') return;
    if (S.isHost) {
      const sn = S.snakes && S.snakes[S.mySlot];
      if (!sn || !sn.alive) return;
      if (sn.queue.length >= 2) return;
      const cur = sn.queue.length ? sn.queue[sn.queue.length - 1] : sn.dir;
      if (d === cur || opposite(d, cur)) return;
      sn.queue.push(d);
    } else {
      send({ type: 'dir', dir: d });
    }
  }

  function wireInput() {
    // keyboard
    const keymap = {
      ArrowUp: 'up', w: 'up', W: 'up',
      ArrowDown: 'down', s: 'down', S: 'down',
      ArrowLeft: 'left', a: 'left', A: 'left',
      ArrowRight: 'right', d: 'right', D: 'right',
    };
    window.addEventListener('keydown', (e) => {
      if (S.screen !== 'game') return;
      const d = keymap[e.key];
      if (d) { sendDir(d); e.preventDefault(); }
    });

    // d-pad
    document.querySelectorAll('.dbtn[data-dir]').forEach((b) => {
      const d = b.dataset.dir;
      const trigger = (e) => { e.preventDefault(); sendDir(d); };
      b.addEventListener('pointerdown', trigger);
      b.addEventListener('click', trigger);
    });

    // canvas swipes — trigger during drag, threshold 22px; reset origin on trigger
    const canvas = $('game');
    let active = false, sx = 0, sy = 0;
    const TH = 22;
    canvas.addEventListener('pointerdown', (e) => {
      active = true; sx = e.clientX; sy = e.clientY;
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!active) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      const adx = Math.abs(dx), ady = Math.abs(dy);
      if (Math.max(adx, ady) < TH) return;
      if (adx > ady) sendDir(dx > 0 ? 'right' : 'left');
      else sendDir(dy > 0 ? 'down' : 'up');
      sx = e.clientX; sy = e.clientY;
    });
    const end = () => { active = false; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', end);
  }

  // =====================================================================
  //                            RENDERING
  // =====================================================================

  function render() {
    if (S.screen !== 'game') return;
    const canvas = $('game');
    const W = canvas.width, H = canvas.height;
    const ctx = canvas.getContext('2d');
    const cw = W / COLS, ch = H / ROWS;

    // background
    ctx.fillStyle = '#0a0e14';
    ctx.fillRect(0, 0, W, H);

    // faint grid
    ctx.strokeStyle = 'rgba(120, 160, 200, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 1; x < COLS; x++) { ctx.moveTo(x * cw, 0); ctx.lineTo(x * cw, H); }
    for (let y = 1; y < ROWS; y++) { ctx.moveTo(0, y * ch); ctx.lineTo(W, y * ch); }
    ctx.stroke();

    // food
    if (S.food && S.phase !== 'idle') {
      const cx = S.food.x * cw + cw / 2;
      const cy = S.food.y * ch + ch / 2;
      const t = performance.now() * 0.005;
      const r = Math.min(cw, ch) * 0.34 * (1 + Math.sin(t) * 0.08);
      ctx.save();
      ctx.shadowColor = '#ffd056';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#ffd056';
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // snakes
    if (S.snakes) {
      for (const sn of S.snakes) drawSnake(ctx, sn, cw, ch);
    }
  }

  function drawSnake(ctx, sn, cw, ch) {
    const col = COLORS[sn.slot];
    const bodyPad = Math.min(cw, ch) * 0.12;
    const rad = Math.min(cw, ch) * 0.22;

    for (let i = sn.body.length - 1; i >= 0; i--) {
      const seg = sn.body[i];
      const x = seg.x * cw + bodyPad;
      const y = seg.y * ch + bodyPad;
      const w = cw - bodyPad * 2;
      const h = ch - bodyPad * 2;
      ctx.save();
      if (!sn.alive) ctx.globalAlpha = 0.45;
      // subtle gradient per segment
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, col.glow);
      g.addColorStop(1, col.main);
      ctx.fillStyle = g;
      if (i === 0) {
        ctx.shadowColor = col.main;
        ctx.shadowBlur = 14;
      }
      roundRect(ctx, x, y, w, h, rad);
      ctx.fill();
      ctx.restore();

      // head eyes
      if (i === 0 && sn.alive) drawEyes(ctx, sn, x, y, w, h);
    }
  }

  function drawEyes(ctx, sn, x, y, w, h) {
    ctx.save();
    const cx = x + w / 2, cy = y + h / 2;
    const off = Math.min(w, h) * 0.18;
    let a = { x: 0, y: 0 }, b = { x: 0, y: 0 };
    if (sn.dir === 'up')    { a = { x: -off, y: -off/2 }; b = { x: off, y: -off/2 }; }
    if (sn.dir === 'down')  { a = { x: -off, y:  off/2 }; b = { x: off, y:  off/2 }; }
    if (sn.dir === 'left')  { a = { x: -off/2, y: -off }; b = { x: -off/2, y: off }; }
    if (sn.dir === 'right') { a = { x:  off/2, y: -off }; b = { x:  off/2, y: off }; }
    ctx.fillStyle = '#0a0e14';
    const r = Math.min(w, h) * 0.09;
    ctx.beginPath(); ctx.arc(cx + a.x, cy + a.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + b.x, cy + b.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function updateCountdown() {
    if (S.screen !== 'game') return;
    const cd = $('countdown');
    if (S.phase === 'countdown') {
      const n = Math.max(0, Math.ceil(S.countdownT));
      cd.textContent = n > 0 ? String(n) : 'Go!';
      cd.hidden = false;
    } else {
      cd.hidden = true;
    }
  }
  function hideCountdown() {
    const cd = $('countdown');
    if (cd) cd.hidden = true;
  }

  // =====================================================================
  //                              HUD
  // =====================================================================

  function updateHUD() {
    if (S.screen !== 'game') return;
    const mySw = $('mySwatch');
    const oppSw = $('oppSwatch');
    mySw.className = 'swatch ' + (S.mySlot === 0 ? 'p1' : 'p2');
    oppSw.className = 'swatch ' + (S.oppSlot === 0 ? 'p1' : 'p2');
    $('myName').textContent = S.myName || 'You';
    $('oppName').textContent = S.oppName || 'Opponent';
    const myScore = (S.snakes && S.snakes[S.mySlot]) ? S.snakes[S.mySlot].score : 0;
    const oppScore = (S.snakes && S.snakes[S.oppSlot]) ? S.snakes[S.oppSlot].score : 0;
    $('myScore').textContent = myScore;
    $('oppScore').textContent = oppScore;
    $('myRounds').textContent = S.rounds.mine;
    $('oppRounds').textContent = S.rounds.opp;

    const lbl = $('stateLabel');
    lbl.classList.remove('win', 'lose', 'draw');
    if (S.phase === 'countdown') { lbl.textContent = 'Ready'; }
    else if (S.phase === 'playing') { lbl.textContent = 'Go'; }
    else if (S.phase === 'over') {
      if (S.winnerSlot === 'draw') { lbl.textContent = 'Draw'; lbl.classList.add('draw'); }
      else if (S.winnerSlot === S.mySlot) { lbl.textContent = 'You won'; lbl.classList.add('win'); }
      else { lbl.textContent = 'You lost'; lbl.classList.add('lose'); }
    } else {
      lbl.textContent = '—';
    }
  }

  function showEndBar(disconnectLoss) {
    const bar = $('endbar');
    const txt = $('endText');
    txt.classList.remove('win', 'lose', 'draw');
    if (disconnectLoss) {
      txt.textContent = 'Opponent left';
      txt.classList.add('win');
    } else if (S.winnerSlot === 'draw') {
      txt.textContent = "It's a draw";
      txt.classList.add('draw');
    } else if (S.winnerSlot === S.mySlot) {
      txt.textContent = 'You win!';
      txt.classList.add('win');
    } else {
      txt.textContent = `${S.oppName} wins`;
      txt.classList.add('lose');
    }
    $('rematchBtn').textContent = 'Rematch';
    $('rematchBtn').disabled = false;
    bar.hidden = false;
    updateHUD();
  }

  function setConnDot(ok) {
    const dot = $('connDot');
    const txt = $('connText');
    if (!dot) return;
    dot.classList.toggle('bad', !ok);
    txt.textContent = ok ? 'Connected' : 'Offline';
  }

  // =====================================================================
  //                          STATS UI
  // =====================================================================

  function renderStats() {
    const stats = loadStats();
    const keys = Object.keys(stats).sort();
    const body = $('statsBody');
    body.innerHTML = '';
    if (!keys.length) {
      body.innerHTML = '<div class="stats-empty">No rounds played yet.</div>';
      return;
    }
    let tw = 0, tl = 0, td = 0;
    for (const k of keys) {
      const s = stats[k];
      tw += s.w || 0; tl += s.l || 0; td += s.d || 0;
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `
        <div class="stat-name">${escapeHtml(k)}</div>
        <div class="stat-val w" title="Wins">${s.w || 0}W</div>
        <div class="stat-val l" title="Losses">${s.l || 0}L</div>
        <div class="stat-val d" title="Draws">${s.d || 0}D</div>`;
      body.appendChild(row);
    }
    const total = document.createElement('div');
    total.className = 'stat-row';
    total.style.borderColor = 'rgba(255,255,255,0.18)';
    total.innerHTML = `
      <div class="stat-name">Total</div>
      <div class="stat-val w">${tw}W</div>
      <div class="stat-val l">${tl}L</div>
      <div class="stat-val d">${td}D</div>`;
    body.appendChild(total);
  }

  // =====================================================================
  //                           NAVIGATION
  // =====================================================================

  function goHome() {
    if (S.screen === 'game' && S.connected) { try { send({ type: 'bye' }); } catch {} }
    destroyPeer();
    S.phase = 'idle';
    S.snakes = null;
    S.food = null;
    show('home');
  }

  // =====================================================================
  //                              WIRING
  // =====================================================================

  function wire() {
    S.myName = (localStorage.getItem(STORAGE_NAME) || '').trim();
    const nameInput = $('nameInput');
    nameInput.value = S.myName;
    nameInput.addEventListener('input', () => {
      S.myName = nameInput.value.trim().slice(0, 16);
      localStorage.setItem(STORAGE_NAME, S.myName);
    });

    $('hostBtn').addEventListener('click', () => {
      if (!S.myName) { nameInput.focus(); nameInput.placeholder = 'Enter your name first'; return; }
      hostGame();
    });
    $('joinBtn').addEventListener('click', () => {
      if (!S.myName) { nameInput.focus(); nameInput.placeholder = 'Enter your name first'; return; }
      show('join');
      $('joinCode').value = '';
      $('joinStatus').textContent = '';
      setTimeout(() => $('joinCode').focus(), 50);
    });
    $('statsBtn').addEventListener('click', () => { renderStats(); show('stats'); });

    $('copyCodeBtn').addEventListener('click', async () => {
      if (!S.code) return;
      try { await navigator.clipboard.writeText(S.code); } catch {}
    });
    $('copyLinkBtn').addEventListener('click', async () => {
      if (!S.code) return;
      try {
        const url = `${location.origin}${location.pathname}?c=${S.code}`;
        await navigator.clipboard.writeText(url);
      } catch {}
    });

    $('joinCode').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
    });
    $('joinGoBtn').addEventListener('click', () => joinGame($('joinCode').value));
    $('joinCode').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') joinGame(e.target.value);
    });

    $('hostRetryBtn').addEventListener('click', () => { hostRetries = 0; hostGame(); });
    $('joinRetryBtn').addEventListener('click', () => {
      joinRetries = 0;
      if (S.code) joinGame(S.code); else goHome();
    });

    $('rematchBtn').addEventListener('click', onRematchClicked);
    $('leaveBtn').addEventListener('click', goHome);

    $('clearStatsBtn').addEventListener('click', () => {
      if (confirm('Clear all stats?')) { saveStats({}); renderStats(); }
    });

    document.querySelectorAll('[data-back]').forEach((el) => el.addEventListener('click', goHome));

    // Deep link ?c=CODE
    const url = new URL(location.href);
    const joinParam = url.searchParams.get('c');
    if (joinParam) {
      const code = joinParam.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 6);
      $('joinCode').value = code;
      if (S.myName && code.length === 6) joinGame(code);
      else setTimeout(() => nameInput.focus(), 200);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    wire();
    wireInput();
    S.lastFrame = performance.now();
    requestAnimationFrame(loop);
  });
})();
