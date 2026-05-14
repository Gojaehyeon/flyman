import * as THREE from 'three';
import { PoseTracker } from './pose.ts';
import { FlyGame } from './game.ts';

const gameCanvas = document.getElementById('game') as HTMLCanvasElement;
const birdCanvas = document.getElementById('bird-canvas') as HTMLCanvasElement;
const video = document.getElementById('webcam') as HTMLVideoElement;
const overlay = document.getElementById('webcam-overlay') as HTMLCanvasElement;
const overlayEl = document.getElementById('overlay') as HTMLDivElement;
const startBtn = document.getElementById('start-btn') as HTMLButtonElement;
const scoreEl = document.getElementById('score') as HTMLSpanElement;
const coinsEl = document.getElementById('coins') as HTMLSpanElement;
const distanceEl = document.getElementById('distance') as HTMLSpanElement;
const speedEl = document.getElementById('speed') as HTMLSpanElement;
const statusEl = document.getElementById('status') as HTMLDivElement;
const boostFill = document.getElementById('boost-fill') as HTMLDivElement;
const boostContainer = document.getElementById('boost-container') as HTMLDivElement;
const flashEl = document.getElementById('flash') as HTMLDivElement;
const wingsHintEl = document.getElementById('wings-hint') as HTMLDivElement;
const dFps = document.getElementById('d-fps') as HTMLSpanElement;
const dPxy = document.getElementById('d-pxy') as HTMLSpanElement;
const dCam = document.getElementById('d-cam') as HTMLSpanElement;
const dWings = document.getElementById('d-wings') as HTMLSpanElement;
const dPose = document.getElementById('d-pose') as HTMLSpanElement;
const dAlive = document.getElementById('d-alive') as HTMLSpanElement;
const dParent = document.getElementById('d-parent') as HTMLSpanElement;
const dLocal = document.getElementById('d-local') as HTMLSpanElement;
const dScreen = document.getElementById('d-screen') as HTMLSpanElement;
const dWin = document.getElementById('d-win') as HTMLSpanElement;
const dCv = document.getElementById('d-cv') as HTMLSpanElement;
const dDpr = document.getElementById('d-dpr') as HTMLSpanElement;

const game = new FlyGame(gameCanvas, birdCanvas);
const tracker = new PoseTracker(video, overlay);

let running = false;
let gameOver = false;
let wasBoosting = false;
let fpsLastT = 0;
let fpsCount = 0;
let fpsValue = 0;

async function start() {
  startBtn.disabled = true;
  startBtn.textContent = '카메라 준비 중...';
  try {
    await tracker.init();
  } catch (err) {
    startBtn.disabled = false;
    startBtn.textContent = '다시 시도';
    statusEl.textContent = `웹캠/포즈 모델 로딩 실패: ${(err as Error).message}`;
    return;
  }
  overlayEl.classList.add('hidden');
  boostContainer.classList.remove('hidden');
  running = true;
  gameOver = false;
  game.reset();
  game.start();
  loop();
}

function loop() {
  if (!running) return;
  const input = tracker.update();
  game.update(input);
  const stats = game.getStats();
  scoreEl.textContent = String(stats.score);
  coinsEl.textContent = String(stats.coins);
  distanceEl.textContent = String(Math.floor(stats.distance));
  speedEl.textContent = String(Math.floor(stats.speed));
  const pct = stats.boosting ? 100 : Math.floor(stats.boostEnergy * 100);
  boostFill.style.width = pct + '%';
  boostContainer.classList.toggle('boosting', stats.boosting);
  if (stats.boosting && !wasBoosting) {
    flashEl.classList.add('boost-flash');
    setTimeout(() => flashEl.classList.remove('boost-flash'), 300);
  }
  wasBoosting = stats.boosting;
  // Show a hint while the game is running and the player hasn't yet spread their wings.
  const showHint = stats.alive && !input.wingsOpen;
  wingsHintEl.classList.toggle('hidden', !showHint);

  // Debug HUD.
  const now = performance.now();
  fpsCount += 1;
  if (now - fpsLastT >= 500) {
    fpsValue = Math.round((fpsCount * 1000) / (now - fpsLastT));
    fpsLastT = now;
    fpsCount = 0;
  }
  const p = game.worldPos;
  const c = game.camera.position;
  dFps.textContent = String(fpsValue);
  dPxy.textContent = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}`;
  dCam.textContent = `${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)} rx=${game.camera.rotation.x.toFixed(3)}`;
  dWings.textContent = input.wingsOpen ? 'OPEN' : 'closed';
  dPose.textContent = input.detected ? 'ok' : 'none';
  dAlive.textContent = stats.alive ? 'yes' : 'no';
  const parent = game.player.parent;
  dParent.textContent = parent ? (parent.type ?? 'unknown') : 'none';
  const lp = game.player.position;
  dLocal.textContent = `${lp.x.toFixed(2)}, ${lp.y.toFixed(2)}, ${lp.z.toFixed(2)}`;
  // Project the bird's actual world position to canvas pixels.
  const birdWorldBefore = new THREE.Vector3();
  game.player.getWorldPosition(birdWorldBefore);
  const birdWorld = birdWorldBefore.clone();
  birdWorld.project(game.camera);
  const sx = Math.round((birdWorld.x + 1) / 2 * gameCanvas.clientWidth);
  const sy = Math.round((1 - (birdWorld.y + 1) / 2) * gameCanvas.clientHeight);
  dScreen.textContent = `ndc(${birdWorld.x.toFixed(3)}, ${birdWorld.y.toFixed(3)}) px(${sx}, ${sy})`;
  dWin.textContent = `${window.innerWidth}x${window.innerHeight}`;
  dCv.textContent = `${gameCanvas.width}x${gameCanvas.height}`;
  dDpr.textContent = String(window.devicePixelRatio);
  if (!stats.alive && !gameOver) {
    gameOver = true;
    wingsHintEl.classList.add('hidden');
    // Continue rendering particles for a moment, then show overlay.
    setTimeout(() => showGameOver(stats), 900);
    requestAnimationFrame(loop);
    return;
  }
  requestAnimationFrame(loop);
}

function showGameOver(stats: { score: number; coins: number; distance: number }) {
  overlayEl.classList.remove('hidden');
  boostContainer.classList.add('hidden');
  const card = overlayEl.querySelector('.card') as HTMLDivElement;
  card.innerHTML = `
    <h1>💥 추락!</h1>
    <p>점수 <strong>${stats.score}</strong></p>
    <p>코인 ${stats.coins} · 비행 거리 ${Math.floor(stats.distance)}m</p>
    <button id="restart-btn">다시 도전</button>
  `;
  const btn = card.querySelector('#restart-btn') as HTMLButtonElement;
  btn.addEventListener('click', () => {
    overlayEl.classList.add('hidden');
    boostContainer.classList.remove('hidden');
    gameOver = false;
    game.reset();
    game.start();
    if (!running) running = true;
    loop();
  });
}

startBtn.addEventListener('click', () => {
  void start();
});
