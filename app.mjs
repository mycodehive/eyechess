import { Chess } from './vendor/chess.mjs';
import { boardProjection, refineBoardCorners, squares, sampleOffsets, sampleFrame, differences, inferMoves } from './vision.mjs';
import {startCaptureGame, recordCapture} from './capture-review.mjs';
import {playVoice, prepareVoice, stopVoice} from './voice.mjs';

const $ = id => document.getElementById(id);
const video = $('video');
const overlay = $('overlay');
const context = overlay.getContext('2d');
const capture = document.createElement('canvas');
const captureSize = 640;
const captureContext = capture.getContext('2d', {willReadFrequently: true});
const corners = ['a8', 'h8', 'h1', 'a1'];
const pieceNames = {p:'폰', n:'나이트', b:'비숍', r:'룩', q:'퀸', k:'킹'};
const colorName = color => color === 'w' ? '백' : '흑';
const status = message => { if ($('status').textContent !== message) $('status').textContent = message; };
const notation = move => move.from + move.to + (move.promotion || '');

let stream, projection, offsets, worker, board, aiColor, expected, baseline, previous, stableFrame;
let cornersPicked = [], legal = [];
let engineReady = false, connecting = false, picking = false, thinking = false;
let candidateKey = '', candidateSince = 0, stableSince = 0, promotionMoves = [];
let turnMessage = '';
let scoreHistory = [], unclearSince = null;
let voiceCue = [];
const defaultZoom = Number($('zoom').defaultValue);
let zoom = defaultZoom;
let viewWidth = 1, viewHeight = 1;

function announce(keys) {
  voiceCue = keys;
  $('repeatVoice').disabled = !$('voiceEnabled').checked || !keys.length;
  if (!keys.length || !$('voiceEnabled').checked) stopVoice();
  else if ($('voiceEnabled').checked) playVoice(keys).catch(() => {
    $('repeatVoice').title = '음성을 재생할 수 없습니다. 다시 듣기를 눌러 재시도하세요.';
  });
}

function controls() {
  const active = !!board;
  $('start').disabled = active || !offsets || !engineReady;
  $('confirm').disabled = !$('legal').value;
  $('connect').disabled = connecting || active;
  $('devices').disabled = connecting || active;
  $('calibrate').disabled = !stream || active;
  $('zoom').disabled = connecting || !stream;
  $('resetZoom').disabled = connecting || !stream || zoom === defaultZoom;
  $('reset').disabled = !active;
  $('aiColor').disabled = active;
  $('level').disabled = active;
}

function launchEngine() {
  worker?.terminate();
  engineReady = false;
  thinking = false;
  $('engineState').textContent = 'Stockfish 연결 중';
  worker = new Worker('./vendor/stockfish-17.1-lite-single-03e3232.js');
  worker.onerror = () => {
    engineReady = false;
    $('engineState').textContent = 'Stockfish 연결 실패';
    if (thinking) status('AI 엔진 오류가 발생했습니다. 경기 종료 후 페이지를 새로고침하세요.');
    controls();
  };
  worker.onmessage = ({data}) => {
    for (const line of String(data).split('\n')) {
      if (line.trim() === 'uciok') worker.postMessage('isready');
      if (line.trim() === 'readyok') {
        engineReady = true;
        $('engineState').textContent = 'Stockfish 준비 완료';
        controls();
      }
      if (!thinking || !board || !line.startsWith('bestmove ')) continue;
      thinking = false;
      expected = legal.find(move => notation(move) === line.trim().split(/\s+/)[1]);
      if (!expected) {
        status('AI가 둘 수 있는 수를 반환하지 않았습니다. 경기를 종료하고 다시 시작하세요.');
        continue;
      }
      showTurn();
    }
  };
  worker.postMessage('uci');
}

async function cameraDevices() {
  const current = $('devices').value;
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput');
  $('devices').replaceChildren(new Option('자동 선택', ''));
  devices.forEach((device, i) => $('devices').add(new Option(device.label || '카메라 '+(i+1), device.deviceId)));
  $('devices').value = [...$('devices').options].some(option => option.value === current) ? current : '';
  return devices;
}

function clearCalibration() {
  projection = offsets = null;
  cornersPicked = [];
  picking = false;
  overlay.classList.remove('picking');
}

async function connectCamera() {
  if (connecting || board) return;
  connecting = true;
  controls();
  clearCalibration();
  try {
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    const selected = $('devices').value;
    const open = deviceId => navigator.mediaDevices.getUserMedia({audio:false, video:{
      width:{ideal:1280}, height:{ideal:720}, ...(deviceId ? {deviceId:{exact:deviceId}} : {})
    }});
    stream = await open(selected);
    const devices = await cameraDevices();
    const external = devices.find(device => /046d:081b|logitech/i.test(device.label));
    if (!selected && external && stream.getVideoTracks()[0].getSettings().deviceId !== external.deviceId) {
      stream.getTracks().forEach(track => track.stop());
      stream = await open(external.deviceId);
    }
    const track = stream.getVideoTracks()[0];
    track.addEventListener('ended', () => {
      if (stream?.getVideoTracks()[0] !== track) return;
      endGame();
      stream = null;
      video.srcObject = null;
      clearCalibration();
      $('placeholder').hidden = false;
      controls();
      status('카메라 연결이 끊겼습니다. 카메라를 다시 켜세요.');
    });
    video.srcObject = stream;
    await video.play();
    const shortest = Math.min(video.videoWidth,video.videoHeight);
    const longest = Math.max(video.videoWidth,video.videoHeight);
    viewWidth = video.videoWidth/shortest;
    viewHeight = video.videoHeight/shortest;
    video.style.width = viewWidth*100+'%';
    video.style.height = viewHeight*100+'%';
    capture.width = Math.round(captureSize*video.videoWidth/longest);
    capture.height = Math.round(captureSize*video.videoHeight/longest);
    $('devices').value = track.getSettings().deviceId || selected;
    $('placeholder').hidden = true;
    $('connect').textContent = '카메라 다시 연결';
    beginCalibration();
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    $('placeholder').hidden = false;
    status(error.name === 'NotAllowedError' ? '브라우저에서 카메라 권한을 허용한 뒤 다시 연결하세요.' :
      '카메라에 연결할 수 없습니다. 연결 상태와 다른 앱의 카메라 사용 여부를 확인하세요.');
  } finally {
    connecting = false;
    controls();
  }
}

function beginCalibration() {
  if (!stream || board) return;
  clearCalibration();
  picking = true;
  overlay.classList.add('picking');
  $('cameraHint').textContent = '보드 테두리의 바깥 꼭짓점을 a8 → h8 → h1 → a1 순서로 클릭하세요.';
  status('흑 룩이 있는 a8 칸의 바깥 꼭짓점을 클릭하세요.');
  controls();
}

overlay.addEventListener('pointerdown', event => {
  if (!picking) return;
  const rect = overlay.getBoundingClientRect();
  const x = ((event.clientX-rect.left)/rect.width-.5)/(zoom*viewWidth)+.5;
  const y = ((event.clientY-rect.top)/rect.height-.5)/(zoom*viewHeight)+.5;
  if (x < -.003 || x > 1.003 || y < -.003 || y > 1.003) {
    status('영상 안에서 ' + corners[cornersPicked.length] + ' 칸의 바깥 꼭짓점을 클릭하세요.');
    return;
  }
  cornersPicked.push([x,y]);
  if (cornersPicked.length < 4) {
    status(corners[cornersPicked.length] + ' 칸의 바깥 꼭짓점을 클릭하세요.');
    return;
  }
  projection = boardProjection(cornersPicked);
  if (!projection) {
    cornersPicked = [];
    status('꼭짓점을 다시 지정하세요. a8부터 시작하세요.');
    return;
  }
  if (video.readyState >= 2) {
    const clicked = cornersPicked;
    cornersPicked = refineBoardCorners(clicked,readCamera());
    projection = boardProjection(cornersPicked);
    $('cameraHint').textContent = cornersPicked === clicked ?
      '격자가 보드와 맞는지 확인하세요. 경기 중 카메라와 판을 고정하세요.' :
      '영상의 격자선에 맞춰 꼭짓점을 보정했습니다. 격자가 보드와 맞는지 확인하세요.';
  }
  offsets = sampleOffsets(projection, capture.width, capture.height);
  picking = false;
  overlay.classList.remove('picking');
  status('기물을 기본 배치한 뒤 손을 떼고 경기 시작을 누르세요.');
  controls();
});

function readCamera() {
  captureContext.drawImage(video,0,0,capture.width,capture.height);
  return captureContext.getImageData(0,0,capture.width,capture.height);
}

function readBoard() {
  return offsets && video.readyState >= 2 ? sampleFrame(readCamera().data,offsets) : null;
}

function resetDetection(frame) {
  baseline = frame;
  previous = stableFrame = null;
  candidateKey = '';
  stableSince = 0;
  scoreHistory = [];
  unclearSince = null;
  promotionMoves = [];
  $('choices').hidden = true;
  $('choices').replaceChildren();
}

function startGame() {
  const frame = readBoard();
  if (!frame || !engineReady || board) return;
  if ($('voiceEnabled').checked) prepareVoice().catch(() => {});
  aiColor = $('aiColor').value;
  board = new Chess();
  startCaptureGame(colorName(aiColor),capture);
  $('history').replaceChildren();
  $('emptyHistory').hidden = false;
  $('manual').open = false;
  worker.postMessage('ucinewgame');
  worker.postMessage('setoption name Skill Level value ' + $('level').value);
  resetDetection(frame);
  nextTurn();
  controls();
}

function endGame() {
  if (!board) return;
  board = null;
  expected = null;
  announce([]);
  resetDetection(null);
  $('pending').hidden = $('manual').hidden = true;
  if (thinking) launchEngine();
  status('경기가 종료되었습니다. 새 경기를 시작하려면 기물을 기본 배치하세요.');
  controls();
}

function nextTurn() {
  expected = null;
  $('pending').hidden = $('manual').hidden = true;
  if (board.isGameOver()) {
    announce([]);
    const reason = board.isCheckmate() ? colorName(board.turn() === 'w' ? 'b' : 'w') + ' 승리 · 체크메이트' :
      board.isStalemate() ? '무승부 · 스테일메이트' : board.isThreefoldRepetition() ? '무승부 · 같은 포지션 3회 반복' :
      board.isInsufficientMaterial() ? '무승부 · 기물 부족' : '무승부 · 50수 규칙';
    status(reason + '.');
    legal = [];
    return;
  }
  legal = board.moves({verbose:true});
  if (board.turn() === aiColor) {
    announce([]);
    thinking = true;
    status('AI ' + colorName(aiColor) + ' 차례 · 수를 계산 중입니다.');
    const played = board.history({verbose:true}).map(notation);
    worker.postMessage('position startpos' + (played.length ? ' moves ' + played.join(' ') : ''));
    worker.postMessage('go movetime 700');
    return;
  }
  showTurn();
}

function showTurn() {
  const voiceSide = board.turn() === 'w' ? 'white' : 'black';
  const voice = [voiceSide + (expected ? '-ai' : '-human')];
  if (expected) {
    voice.push('piece-'+expected.piece,expected.from,'from',expected.to,'move');
    if (expected.promotion) voice.push('piece-'+expected.promotion,'promote');
    if (expected.flags.includes('e')) voice.push('en-passant');
    if (/[kq]/.test(expected.flags)) {
      const rank = expected.from[1];
      const kingside = expected.flags.includes('k');
      voice.push('then','piece-r',(kingside?'h':'a')+rank,'from',(kingside?'f':'d')+rank,'move');
    }
    const special = expected.promotion ? ' 도착 칸에서 ' + pieceNames[expected.promotion] + '으로 승격하세요.' :
      expected.flags.includes('e') ? ' 앙파상으로 잡힌 폰을 치우세요.' :
      /[kq]/.test(expected.flags) ? ' 캐슬링은 킹부터 옮기고 룩도 표시된 칸으로 옮기세요.' : '';
    $('pending').textContent = expected.from + ' → ' + expected.to;
    $('pending').hidden = false;
    turnMessage = 'AI ' + colorName(aiColor) + '의 ' + pieceNames[expected.piece] + '을 표시된 칸으로 옮기세요.' + special;
  } else {
    turnMessage = '상대 ' + colorName(board.turn()) + ' 차례입니다. 실물판에서 한 수 두고 손을 떼세요.';
  }
  const moves = expected ? [expected] : legal;
  $('legal').replaceChildren(...moves.map(move => new Option(
    move.from + ' → ' + move.to + ' (' + move.san + ')', notation(move))));
  if (!expected) {
    $('legal').prepend(new Option('이동한 수 선택', ''));
    $('legal').value = '';
  }
  $('manual').hidden = false;
  controls();
  status(turnMessage);
  announce(voice);
}

function commit(move, frame) {
  if (!frame || !move || !board || thinking || (board.turn() === aiColor && move !== expected)) return;
  const played = board.move({from:move.from, to:move.to, promotion:move.promotion});
  const item = document.createElement('li');
  const side = played.color === aiColor ? 'AI' : '상대';
  item.textContent = side + ' ' + colorName(played.color) + ' · ' + played.san + ' (' + played.from + ' → ' + played.to + ')';
  recordCapture(item.textContent,capture);
  $('history').append(item);
  $('history').scrollTop = $('history').scrollHeight;
  $('emptyHistory').hidden = true;
  $('manual').open = false;
  resetDetection(frame);
  nextTurn();
}

function detectMove() {
  if (!board || thinking || !legal.length || (board.turn() === aiColor && !expected)) return;
  const frame = readBoard();
  if (!frame) return;
  if (!previous || Math.max(...differences(previous,frame)) > 4.2 ||
      !stableFrame || Math.max(...differences(stableFrame,frame)) > 4.8) {
    stableSince = performance.now();
    stableFrame = frame;
    candidateKey = '';
    scoreHistory = [];
    unclearSince = null;
  }
  previous = frame;
  const now = performance.now();
  if (now-stableSince < 400) return;
  scoreHistory.push(differences(baseline,frame));
  if (scoreHistory.length < 3) return;
  const scores = scoreHistory[0].map((first,i) =>
    [first,scoreHistory[1][i],scoreHistory[2][i]].sort((a,b) => a-b)[1]);
  scoreHistory.shift();
  const matched = inferMoves(scores, legal);
  const candidates = expected ? matched.filter(move => move === expected) : matched;
  const key = candidates.map(notation).join(' ');
  if (key !== candidateKey) {
    candidateKey = key;
    candidateSince = now;
  }
  if (!key) {
    if (promotionMoves.length) {
      promotionMoves = [];
      $('choices').hidden = true;
    }
    const noiseFloor = [...scores].sort((a,b) => a-b)[51];
    const changed = scores.filter(score => score >= Math.max(3.4,noiseFloor*2+1.5));
    const looksLikeMove = changed.length >= 2 && changed.length <= 6 && Math.max(...changed) >= 5;
    if (expected && matched.length) {
      status('안내와 다른 이동이 감지되었습니다. 기물을 되돌리고 표시된 수를 두세요.');
    } else if (looksLikeMove) {
      unclearSince ??= now;
      if (now-unclearSince > 3200) {
        status('움직인 칸을 구분하기 어렵습니다. 잠시 손을 떼거나 이동을 직접 확인하세요.');
      }
    } else {
      unclearSince = null;
      status(turnMessage);
    }
    return;
  }
  unclearSince = null;
  if (now-candidateSince < 1000) return;
  if (candidates.length === 1) {
    commit(candidates[0],frame);
    return;
  }
  if (!promotionMoves.length && candidates.every(move => move.promotion &&
      move.from === candidates[0].from && move.to === candidates[0].to)) {
    promotionMoves = candidates;
    status('실물판에서 승격한 기물을 고르세요.');
    $('choices').replaceChildren(...candidates.map(move => {
      const button = document.createElement('button');
      button.textContent = pieceNames[move.promotion];
      button.onclick = () => {
        const current = readBoard();
        if (current && inferMoves(differences(baseline,current),legal).includes(move)) commit(move,current);
      };
      return button;
    }));
    $('choices').hidden = false;
  }
}

function drawOverlay() {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(overlay.clientWidth*ratio);
  const height = Math.round(overlay.clientHeight*ratio);
  if (overlay.width !== width || overlay.height !== height) {
    overlay.width = width;
    overlay.height = height;
  }
  context.clearRect(0,0,width,height);
  const pixels = ([x,y]) => [((x-.5)*zoom*viewWidth+.5)*width,((y-.5)*zoom*viewHeight+.5)*height];
  const point = (x,y) => pixels(projection(x,y));
  const line = (from,to) => {
    context.beginPath();
    context.moveTo(...from);
    context.lineTo(...to);
    context.stroke();
  };
  if (projection) {
    context.strokeStyle = '#75d798a0';
    context.lineWidth = ratio;
    for (let i=0;i<=8;i++) {
      line(point(i,0),point(i,8));
      line(point(0,i),point(8,i));
    }
  }
  cornersPicked.forEach((corner,i) => {
    const [x,y] = pixels(corner);
    if (x < 0 || x > width || y < 0 || y > height) return;
    context.fillStyle = '#c5ffaf';
    context.beginPath();
    context.arc(x,y,4*ratio,0,2*Math.PI);
    context.fill();
    context.font = 'bold '+(13*ratio)+'px system-ui';
    context.fillText(corners[i], Math.min(width-20*ratio,x+5*ratio), Math.max(14*ratio,y-5*ratio));
  });
  if (!projection || !expected) return;
  const arrow = (from,to,color) => {
    const cell = square => {
      const i = squares.indexOf(square);
      return [i%8,Math.floor(i/8)];
    };
    const outline = (square, fill) => {
      const [x,y] = cell(square);
      context.beginPath();
      context.moveTo(...point(x,y));
      for (const [u,v] of [[x+1,y],[x+1,y+1],[x,y+1]]) context.lineTo(...point(u,v));
      context.closePath();
      context.fillStyle = fill;
      context.fill();
      context.lineWidth = 2*ratio;
      context.strokeStyle = color;
      context.stroke();
      return point(x+.5,y+.5);
    };
    const a = outline(from,color+'65');
    const b = outline(to,color+'30');
    const angle = Math.atan2(b[1]-a[1],b[0]-a[0]);
    const length = Math.min(18*ratio,Math.hypot(b[1]-a[1],b[0]-a[0])*.35);
    context.strokeStyle = '#162419';
    context.lineWidth = 9*ratio;
    line(a,b);
    context.strokeStyle = color;
    context.lineWidth = 5*ratio;
    line(a,b);
    context.beginPath();
    context.moveTo(...b);
    for (const side of [-.48,.48]) context.lineTo(b[0]-length*Math.cos(angle+side),b[1]-length*Math.sin(angle+side));
    context.closePath();
    context.fillStyle = color;
    context.fill();
  };
  const rank = expected.from[1];
  if (expected.flags.includes('k')) arrow('h'+rank,'f'+rank,'#7cd7ff');
  if (expected.flags.includes('q')) arrow('a'+rank,'d'+rank,'#7cd7ff');
  arrow(expected.from,expected.to,'#d4ff71');
}

$('connect').onclick = connectCamera;
$('calibrate').onclick = beginCalibration;
function updateZoom() {
  zoom = $('zoom').valueAsNumber;
  video.style.transform = 'translate(-50%, -50%) scale(' + zoom + ')';
  $('zoomValue').textContent = zoom.toFixed(1) + '×';
  drawOverlay();
  controls();
}
$('zoom').oninput = updateZoom;
$('resetZoom').onclick = () => {
  $('zoom').value = String(defaultZoom);
  updateZoom();
};
$('start').onclick = startGame;
$('reset').onclick = endGame;
$('legal').onchange = controls;
$('voiceEnabled').onchange = () => announce(voiceCue);
$('repeatVoice').onclick = () => announce(voiceCue);
$('confirm').onclick = () => {
  const manualMove = legal.find(move => notation(move) === $('legal').value);
  commit(manualMove,readBoard());
};
$('aiColor').onchange = () => {
  const ai = $('aiColor').value;
  $('setup').textContent = '상대는 '+colorName(ai === 'w' ? 'b' : 'w')+'입니다. 실물판에서 백은 1·2행, 흑은 7·8행에 기본 배치하세요.';
};
setInterval(detectMove, 125);
setInterval(drawOverlay, 100);
updateZoom();
launchEngine();
cameraDevices().catch(() => {});
