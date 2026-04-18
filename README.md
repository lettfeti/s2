# Snake 2

Two-player Snake, browser-only, peer-to-peer. Portrait-first for phones and tablets.

**Live:** https://lettfeti.github.io/s2/

## How it works

- Pure HTML / CSS / JS — no backend.
- WebRTC via [PeerJS](https://peerjs.com/) (free public signaling broker).
- Host creates a 6-character code; joiner enters it (or opens a share link).
- Host simulates the board; joiner sends directional inputs. State syncs ~15×/s.
- Rounds: both snakes live on one board. Hit a wall, your tail, or the other snake → you lose the round. Head-on collision → draw.
- Round wins / losses / draws tracked per opponent name in `localStorage`.

## Play

1. Open the link on both devices.
2. Host taps **Create game**, shares the code.
3. Joiner taps **Join game**, enters the code.
4. Countdown → go. First death ends the round. Tap **Rematch**.

### Controls

**Touch:** swipe on the board, or use the d-pad.
**Keyboard:** arrow keys or WASD.

You can't reverse into yourself — the queued direction skips any 180° flip.

## Deploy

Static site — GitHub Pages serves `index.html` from `main`. No build.

## Local dev

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Files

- `index.html` — markup, screens, canvas
- `style.css` — all visuals
- `game.js` — game logic, PeerJS wiring, stats
- `peerjs.min.js` — vendored
- `manifest.webmanifest` — PWA
