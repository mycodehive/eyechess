const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('camera-chess', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('games', {keyPath:'id'});
    request.result.createObjectStore('captures', {keyPath:['gameId','step']});
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function saveCapture(game, capture) {
  const db = await database;
  return new Promise((resolve,reject) => {
    const transaction = db.transaction(['games','captures'],'readwrite');
    transaction.objectStore('games').put(game);
    transaction.objectStore('captures').put(capture);
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

async function read(store, range) {
  const db = await database;
  return new Promise((resolve,reject) => {
    const request = db.transaction(store).objectStore(store).getAll(range);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const listGames = () => read('games');
export const listCaptures = id => read('captures',IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]));
