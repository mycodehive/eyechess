import {listGames, listCaptures, saveCapture} from './capture-store.mjs';

const $ = id => document.getElementById(id);
const gameSelect = $('captureGame');
const stepSelect = $('captureStep');
const games = new Map();
let latestGame, latestFrames = [], shownFrames = [];
let storageError = false;

function showCapture() {
  const current = shownFrames.find(frame => frame.step === Number(stepSelect.value));
  const before = current && shownFrames.find(frame => frame.step === current.step-1);
  $('capturePair').hidden = !current;
  $('beforeCapture').hidden = !before;
  if (before) $('beforeImage').src = before.image;
  else $('beforeImage').removeAttribute('src');
  if (current) {
    $('afterCaption').textContent = before ? '이동 후' : '경기 시작';
    $('afterImage').src = current.image;
  } else {
    $('afterImage').removeAttribute('src');
  }
}

function showSteps(frames, preferredStep) {
  shownFrames = frames;
  const latest = frames.at(-1)?.step;
  stepSelect.replaceChildren(...frames.map(frame => new Option(frame.label,String(frame.step))));
  stepSelect.disabled = !frames.length;
  stepSelect.value = String(preferredStep ?? latest ?? '');
  $('captureState').textContent = storageError ? '브라우저 저장소에 쓰지 못했습니다. 이번 경기의 캡처는 페이지를 닫기 전까지 볼 수 있습니다.' :
    frames.length ? '' : '저장된 캡처가 없습니다.';
  showCapture();
}

function showGames(selected) {
  const ordered = [...games.values()].sort((a,b) => b.createdAt-a.createdAt);
  gameSelect.replaceChildren(...ordered.map(game => new Option(
    new Date(game.createdAt).toLocaleString('ko-KR') + ' · AI ' + game.color, game.id)));
  gameSelect.disabled = !ordered.length;
  if (games.has(selected)) gameSelect.value = selected;
}

async function selectGame() {
  const id = gameSelect.value;
  if (!id || id === latestGame?.id) {
    showSteps(id ? latestFrames : []);
    return;
  }
  showSteps([]);
  $('captureState').textContent = '캡처를 불러오는 중입니다.';
  try {
    const frames = await listCaptures(id);
    if (gameSelect.value === id) showSteps(frames);
  } catch {
    if (gameSelect.value === id) $('captureState').textContent = '저장된 캡처를 불러올 수 없습니다.';
  }
}

export function startCaptureGame(color, canvas) {
  latestGame = {id:crypto.randomUUID(), createdAt:Date.now(), color};
  latestFrames = [];
  games.set(latestGame.id,latestGame);
  showGames(latestGame.id);
  recordCapture('시작 배치',canvas);
}

export function recordCapture(label, canvas) {
  const previous = latestFrames.at(-1)?.step;
  const step = latestFrames.length;
  const frame = {gameId:latestGame.id, step, label:step ? step+'수 · '+label : label,
    image:canvas.toDataURL('image/jpeg',.82)};
  const follow = !step || Number(stepSelect.value) === previous;
  latestFrames.push(frame);
  if (gameSelect.value === latestGame.id) showSteps(latestFrames,follow ? step : Number(stepSelect.value));
  saveCapture(latestGame,frame).catch(() => {
    storageError = true;
    $('captureState').textContent = '브라우저 저장소에 쓰지 못했습니다. 이번 경기의 캡처는 페이지를 닫기 전까지 볼 수 있습니다.';
  });
}

gameSelect.onchange = selectGame;
stepSelect.onchange = showCapture;
listGames().then(saved => {
  const selected = gameSelect.value;
  for (const game of saved) games.set(game.id, game);
  showGames(selected);
  if (!selected) selectGame();
}).catch(() => {
  storageError = true;
  $('captureState').textContent = '브라우저의 캡처 저장소를 열 수 없습니다.';
});
