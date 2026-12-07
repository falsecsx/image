export function openCreativeStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ConversationStudio', 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces');
    request.onsuccess = () => resolve(request.result);
  });
}

export function loadCreativeWorkspace(db, owner) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('workspaces').objectStore('workspaces').get(owner);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function saveCreativeWorkspace(db, owner, state) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('workspaces', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore('workspaces').put(state, owner);
  });
}
