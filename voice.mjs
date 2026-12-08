let context, assets;
let scheduled = [];
let revision = 0;

export function stopVoice() {
  revision++;
  scheduled.forEach(source => source.stop());
  scheduled = [];
}

export async function prepareVoice() {
  context ??= new AudioContext();
  await context.resume();
}

export async function playVoice(keys) {
  stopVoice();
  const request = revision;
  await prepareVoice();
  assets ??= Promise.all([
    fetch('./voice-ko-google.json').then(response => response.json()),
    fetch('./voice-ko-google.wav').then(response => response.arrayBuffer()).then(bytes => context.decodeAudioData(bytes))
  ]).catch(error => {
    assets = null;
    throw error;
  });
  const [{rate,clips}, buffer] = await assets;
  if (request !== revision) return;
  let time = context.currentTime + .025;
  for (const key of keys) {
    const [offset,length] = clips[key];
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(time,offset/rate,length/rate);
    scheduled.push(source);
    source.onended = () => {
      source.disconnect();
      scheduled = scheduled.filter(clip => clip !== source);
    };
    time += length/rate + .075;
  }
}
