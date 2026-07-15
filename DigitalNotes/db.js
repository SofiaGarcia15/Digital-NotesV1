/* ------------------------------------------------------------------
   Digital Notes 2026 - IndexedDB Storage Engine (db.js)
   ------------------------------------------------------------------ */

(function(window) {
  const DB_NAME = 'DigitalNotesDB';
  const DB_VERSION = 2;
  let dbInstance = null;

  // --- Database Initialization ---
  function init() {
    return new Promise((resolve, reject) => {
      if (dbInstance) return resolve(dbInstance);

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = function(e) {
        const db = e.target.result;
        
        if (!db.objectStoreNames.contains('notebooks')) {
          db.createObjectStore('notebooks', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('notes')) {
          db.createObjectStore('notes', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('texts')) {
          db.createObjectStore('texts', { keyPath: 'noteId' });
        }
        if (!db.objectStoreNames.contains('images')) {
          db.createObjectStore('images', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('stickers')) {
          db.createObjectStore('stickers', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('drawings')) {
          db.createObjectStore('drawings', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('templates')) {
          db.createObjectStore('templates', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('thumbnails')) {
          db.createObjectStore('thumbnails', { keyPath: 'noteId' });
        }
      };

      request.onsuccess = function(e) {
        dbInstance = e.target.result;
        resolve(dbInstance);
      };

      request.onerror = function(e) {
        console.error('Failed to open IndexedDB:', e.target.error);
        reject(e.target.error);
      };
    });
  }

  // --- Generic Store CRUD Helpers ---
  function getStore(storeName, mode = 'readonly') {
    const transaction = dbInstance.transaction(storeName, mode);
    return transaction.objectStore(storeName);
  }

  function getAll(storeName) {
    return new Promise((resolve, reject) => {
      const store = getStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function get(storeName, key) {
    return new Promise((resolve, reject) => {
      const store = getStore(storeName);
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function put(storeName, value) {
    return new Promise((resolve, reject) => {
      const store = getStore(storeName, 'readwrite');
      const request = store.put(value);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function deleteRecord(storeName, key) {
    return new Promise((resolve, reject) => {
      const store = getStore(storeName, 'readwrite');
      const request = store.delete(key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  // --- Asset Compression ---
  function compressImageBlob(blobOrFile, maxDim = 1200) {
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(blobOrFile);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        
        // WebP is primary, with 0.8 quality (crisp, small size, preserves transparency)
        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            // Fallback to original type or png
            const type = blobOrFile.type || 'image/png';
            canvas.toBlob((fallbackBlob) => {
              resolve(fallbackBlob || blobOrFile);
            }, type, 0.8);
          }
        }, 'image/webp', 0.8);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(blobOrFile); // Fallback to original
      };
      img.src = url;
    });
  }

  // Convert base64 dataUrl to Blob
  function dataURLtoBlob(dataUrl) {
    const parts = dataUrl.split(',');
    const mime = parts[0].match(/:(.*?);/)[1];
    const bstr = atob(parts[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  }

  // --- Asset Management helpers ---
  async function saveAsset(storeName, asset) {
    // asset is { id, noteId, data: Blob }
    return put(storeName, asset);
  }

  async function getAsset(storeName, id) {
    const record = await get(storeName, id);
    return record ? record.data : null;
  }

  async function deleteAsset(storeName, id) {
    return deleteRecord(storeName, id);
  }

  // --- Hydration / Dehydration of HTML ---
  async function hydrateNoteHTML(noteId, html) {
    if (!html) return '';
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const imgs = doc.querySelectorAll('img');
    
    for (let img of imgs) {
      const src = img.getAttribute('src') || '';
      if (src.startsWith('asset://')) {
        const parts = src.replace('asset://', '').split('/');
        if (parts.length === 2) {
          const storeName = parts[0];
          const assetId = parts[1];
          try {
            const blob = await getAsset(storeName, assetId);
            if (blob) {
              const blobUrl = URL.createObjectURL(blob);
              img.src = blobUrl;
              img.setAttribute('data-asset-id', assetId);
              img.setAttribute('data-asset-store', storeName);
            }
          } catch (e) {
            console.error(`Failed to load asset ${src}:`, e);
          }
        }
      }
    }
    return doc.body.innerHTML;
  }

  async function dehydrateNoteHTML(noteId, html) {
    if (!html) return { html: '', newAssets: [] };
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const imgs = doc.querySelectorAll('img');
    const newAssets = [];
    
    for (let img of imgs) {
      const src = img.getAttribute('src') || '';
      const assetId = img.getAttribute('data-asset-id');
      const assetStore = img.getAttribute('data-asset-store');
      
      if (src.startsWith('asset://')) {
        continue;
      }
      
      if (assetId && assetStore) {
        img.setAttribute('src', `asset://${assetStore}/${assetId}`);
      } else if (src.startsWith('data:') || src.startsWith('blob:')) {
        let storeName = 'images';
        if (img.classList.contains('template-inline')) {
          storeName = 'templates';
        } else if (img.classList.contains('drawing-fs') || src.includes('drawing')) {
          storeName = 'drawings';
        }
        
        const newId = `${storeName}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
        try {
          let blob;
          if (src.startsWith('data:')) {
            blob = dataURLtoBlob(src);
          } else {
            blob = await fetch(src).then(r => r.blob());
          }
          
          const compressedBlob = await compressImageBlob(blob);
          newAssets.push({ storeName, id: newId, noteId, blob: compressedBlob });
          
          img.setAttribute('data-asset-id', newId);
          img.setAttribute('data-asset-store', storeName);
          img.setAttribute('src', `asset://${storeName}/${newId}`);
        } catch (e) {
          console.error('Error saving new asset:', e);
        }
      }
    }
    
    return {
      html: doc.body.innerHTML,
      newAssets
    };
  }

  // --- Save note thumbnail ---
  async function saveNoteThumbnail(noteId, html) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const firstImg = doc.querySelector('img');
    
    if (!firstImg) {
      await deleteRecord('thumbnails', noteId);
      return false;
    }
    
    const src = firstImg.getAttribute('src') || '';
    try {
      let blob;
      if (src.startsWith('asset://')) {
        const parts = src.replace('asset://', '').split('/');
        if (parts.length === 2) {
          blob = await getAsset(parts[0], parts[1]);
        }
      } else if (src.startsWith('data:')) {
        blob = dataURLtoBlob(src);
      } else if (src.startsWith('blob:')) {
        blob = await fetch(src).then(r => r.blob());
      }
      
      if (blob) {
        const thumbBlob = await compressImageBlob(blob, 200);
        await put('thumbnails', { noteId, id: noteId, data: thumbBlob });
        return true;
      }
    } catch (e) {
      console.error('Error saving note thumbnail:', e);
    }
    return false;
  }

  // --- Bulk Deletions ---
  async function deleteNote(id) {
    await deleteRecord('notes', id);
    await deleteRecord('texts', id);
    await deleteRecord('thumbnails', id);
    
    // Clean up assets in other stores
    const assetStores = ['images', 'stickers', 'drawings', 'templates'];
    for (let storeName of assetStores) {
      const store = getStore(storeName, 'readwrite');
      const request = store.openCursor();
      request.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          if (cursor.value.noteId === id) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
    }
  }

  // --- Export and Import Helpers ---
  async function exportFullBackup() {
    const notebooks = await getAll('notebooks');
    const notes = await getAll('notes');
    const texts = await getAll('texts');
    const thumbnails = await getAll('thumbnails');

    // Convert blobs to base64 for JSON export
    const blobToDataURL = (blob) => new Promise((res) => {
      const reader = new FileReader();
      reader.onloadend = () => res(reader.result);
      reader.readAsDataURL(blob);
    });

    const exportAssets = async (storeName) => {
      const assets = await getAll(storeName);
      const converted = [];
      for (let asset of assets) {
        if (asset.data instanceof Blob) {
          const dataUrl = await blobToDataURL(asset.data);
          converted.push({ id: asset.id, noteId: asset.noteId, data: dataUrl });
        } else {
          converted.push(asset);
        }
      }
      return converted;
    };

    const images = await exportAssets('images');
    const stickers = await exportAssets('stickers');
    const drawings = await exportAssets('drawings');
    const templates = await exportAssets('templates');
    
    const convertedThumbnails = [];
    for (let thumb of thumbnails) {
      if (thumb.data instanceof Blob) {
        const dataUrl = await blobToDataURL(thumb.data);
        convertedThumbnails.push({ noteId: thumb.noteId, data: dataUrl });
      } else {
        convertedThumbnails.push(thumb);
      }
    }

    return {
      notebooks,
      notes,
      texts,
      thumbnails: convertedThumbnails,
      images,
      stickers,
      drawings,
      templates
    };
  }

  async function importFullBackup(backup) {
    if (!backup) return;

    const clearStore = (storeName) => new Promise((resolve) => {
      const store = getStore(storeName, 'readwrite');
      const request = store.clear();
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
    });

    const stores = ['notebooks', 'notes', 'texts', 'thumbnails', 'images', 'stickers', 'drawings', 'templates'];
    for (let s of stores) {
      await clearStore(s);
    }

    const saveBackupStore = async (storeName, data, isThumbnail = false) => {
      if (!data || !Array.isArray(data)) return;
      for (let item of data) {
        if (item.data && typeof item.data === 'string' && item.data.startsWith('data:')) {
          item.data = dataURLtoBlob(item.data);
        }
        await put(storeName, item);
      }
    };

    if (backup.notebooks) await saveBackupStore('notebooks', backup.notebooks);
    if (backup.notes) await saveBackupStore('notes', backup.notes);
    if (backup.texts) await saveBackupStore('texts', backup.texts);
    if (backup.thumbnails) {
      for (let thumb of backup.thumbnails) {
        if (thumb.data && typeof thumb.data === 'string' && thumb.data.startsWith('data:')) {
          thumb.data = dataURLtoBlob(thumb.data);
        }
        await put('thumbnails', thumb);
      }
    }
    if (backup.images) await saveBackupStore('images', backup.images);
    if (backup.stickers) await saveBackupStore('stickers', backup.stickers);
    if (backup.drawings) await saveBackupStore('drawings', backup.drawings);
    if (backup.templates) await saveBackupStore('templates', backup.templates);
  }

  // --- Expose API ---
  window.DigitalNotesDB = {
    init,
    getStore,
    getAll,
    get,
    put,
    deleteRecord,
    compressImageBlob,
    dataURLtoBlob,
    saveAsset,
    getAsset,
    deleteAsset,
    hydrateNoteHTML,
    dehydrateNoteHTML,
    saveNoteThumbnail,
    deleteNote,
    exportFullBackup,
    importFullBackup
  };

})(window);
