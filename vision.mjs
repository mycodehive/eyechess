export const squares = Array.from({length: 64}, (_, index) =>
  'abcdefgh'[index % 8] + (8 - Math.floor(index / 8)));

export function boardProjection(points) {
  if (points.length !== 4) return null;
  const signs = points.map(([x,y], i) => {
    const [u,v] = points[(i + 1) % 4];
    const [r,s] = points[(i + 2) % 4];
    return (u-x)*(s-v) - (v-y)*(r-u);
  });
  if (!signs.every(n => n > .002) && !signs.every(n => n < -.002)) return null;
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = points;
  const dx1=x1-x2, dx2=x3-x2, dx3=x0-x1+x2-x3;
  const dy1=y1-y2, dy2=y3-y2, dy3=y0-y1+y2-y3;
  const det=dx1*dy2-dx2*dy1;
  const g=(dx3*dy2-dx2*dy3)/det, h=(dx1*dy3-dx3*dy1)/det;
  return (col,row) => {
    const u=col/8, v=row/8, d=g*u+h*v+1;
    return [((x1-x0+g*x1)*u+(x3-x0+h*x3)*v+x0)/d,
            ((y1-y0+g*y1)*u+(y3-y0+h*y3)*v+y0)/d];
  };
}

export function refineBoardCorners(points, {data,width,height}) {
  const luminance = new Float32Array(width*height);
  for (let i=0; i<luminance.length; i++) {
    luminance[i] = .25*data[i*4]+.62*data[i*4+1]+.13*data[i*4+2];
  }
  const sample = ([u,v]) => {
    const x = u*width, y = v*height;
    if (x < 0 || x >= width-1 || y < 0 || y >= height-1) return NaN;
    const left = Math.floor(x), top = Math.floor(y), f = x-left, g = y-top;
    const i = top*width+left;
    return (1-g)*((1-f)*luminance[i]+f*luminance[i+1]) +
      g*((1-f)*luminance[i+width]+f*luminance[i+width+1]);
  };
  function alignment(corners) {
    const project = boardProjection(corners);
    if (!project) return 0;
    let score = 0;
    for (let line=1; line<8; line++) {
      for (let cell=0; cell<8; cell++) {
        const sign = (line+cell)%2 ? -1 : 1;
        for (const fraction of [.22,.78]) {
          const along = cell+fraction;
          const vertical = sample(project(line+.10,along))-sample(project(line-.10,along));
          const horizontal = sample(project(along,line+.10))-sample(project(along,line-.10));
          for (const contrast of [vertical,horizontal]) {
            if (Number.isFinite(contrast)) score += sign*Math.max(-42,Math.min(42,contrast));
          }
        }
      }
    }
    return Math.abs(score)/224;
  }
  const initial = alignment(points);
  let best = initial;
  let refined = points;
  const limit = Math.min(...points.map(([x,y],i) => {
    const [u,v] = points[(i+1)%4];
    return Math.hypot((x-u)*width,(y-v)*height);
  }))* .062;
  for (const step of [.5,.25,.125,.0625]) {
    for (let i=0; i<4; i++) {
      const [x,y] = refined[i];
      for (const dx of [-1,0,1]) {
        for (const dy of [-1,0,1]) {
          if (!dx && !dy) continue;
          const candidate = [x+dx*limit*step/width,y+dy*limit*step/height];
          if (candidate.some(value => value < 0 || value > 1)) continue;
          if (Math.hypot((candidate[0]-points[i][0])*width,(candidate[1]-points[i][1])*height)>limit) continue;
          const trial = refined.map((point,index) => index === i ? candidate : point);
          const score = alignment(trial);
          if (score > best) {
            best = score;
            refined = trial;
          }
        }
      }
    }
  }
  return best >= 8 && best-initial >= 2 ? refined : points;
}

export function sampleOffsets(project, width, height) {
  return squares.map((_, index) => {
    const offsets = [];
    for (let y=0; y<11; y++) {
      for (let x=0; x<11; x++) {
        const [u,v] = project(index%8 + .10 + .08*x, Math.floor(index/8) + .10 + .08*y);
        const px=Math.max(0,Math.min(width-1,Math.round(u*width)));
        const py=Math.max(0,Math.min(height-1,Math.round(v*height)));
        offsets.push(4*(py*width+px));
      }
    }
    return offsets;
  });
}

export function sampleFrame(data, offsets) {
  return offsets.map(cell => {
    const colors = new Uint8Array(cell.length * 3);
    cell.forEach((offset, index) => {
      colors[index*3] = data[offset];
      colors[index*3+1] = data[offset+1];
      colors[index*3+2] = data[offset+2];
    });
    return colors;
  });
}

export function differences(before, after) {
  // Estimate exposure and white balance shifts from the median of the 64 cells.
  const shifts = before.map((cell, i) => {
    const sums = [0,0,0];
    for (let j=0; j<cell.length; j+=3) {
      for (let c=0; c<3; c++) sums[c] += after[i][j+c]-cell[j+c];
    }
    return sums.map(sum => sum/(cell.length/3));
  });
  const drift = [0,1,2].map(c => shifts.map(cell => cell[c]).sort((a,b) => a-b)[31]);
  const scores = before.map((cell, i) => {
    let total=0, energy=0;
    for (let j=0; j<cell.length; j++) {
      const error=Math.abs(after[i][j]-cell[j]-drift[j%3]);
      total += error;
      energy += error*error;
    }
    // The RMS term keeps small pieces and subtle captures visible in the score.
    return .6*total/cell.length + .4*Math.sqrt(energy/cell.length);
  });
  const noise = [...scores].sort((a,b) => a-b)[31];
  return scores.map(score => Math.max(0,score-noise));
}

export function moveFootprint(move) {
  const changed = [move.from, move.to];
  const rank = move.from[1];
  if (move.flags.includes('e')) changed.push(move.to[0] + rank);
  if (move.flags.includes('k')) changed.push('h'+rank,'f'+rank);
  if (move.flags.includes('q')) changed.push('a'+rank,'d'+rank);
  return changed.map(square => squares.indexOf(square));
}

export function inferMoves(scores, moves) {
  const background = [...scores].sort((a,b) => a-b)[51];
  const minimum = Math.max(2.6, background*1.6 + 1.25);
  const footprints = new Map();
  for (const move of moves) {
    const affected = moveFootprint(move);
    const values = affected.map(index => scores[index]);
    const weakest = Math.min(...values);
    const strongest = Math.max(...values);
    if (weakest < minimum || strongest < minimum+.85) continue;
    const outside = scores.filter((score,i) => !affected.includes(i) && score >= minimum);
    if (outside.length > 2 || outside.filter(score => score >= weakest*.9).length > 1 ||
        Math.max(0,...outside) > Math.max(weakest*1.45,strongest*.56)) continue;
    const key = [...affected].sort((a,b) => a-b).join(',');
    const group = footprints.get(key) ?? {strength:weakest + .3*values.reduce((sum,n) => sum+n,0)/values.length,moves:[]};
    group.moves.push(move);
    footprints.set(key,group);
  }
  const [best,second] = [...footprints.values()].sort((a,b) => b.strength-a.strength);
  if (!best || (second && best.strength-second.strength < Math.max(.85,best.strength*.14))) return [];
  return best.moves;
}
