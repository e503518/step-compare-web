import { cacheName, wasmURL } from './pwa-config.js';

const status = document.getElementById('offline-status');

function setStatus(message, state) {
  status.textContent = message;
  status.dataset.state = state;
}

function waitForController(registration) {
  const worker = registration.installing || registration.waiting || registration.active;
  if (worker && worker === navigator.serviceWorker.controller && worker.state === 'activated') {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Service Worker 啟動逾時')), 30000);
    function finish(error) {
      clearTimeout(timeout);
      worker?.removeEventListener('statechange', check);
      navigator.serviceWorker.removeEventListener('controllerchange', check);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (!worker || worker.state === 'redundant') {
        finish(new Error('Service Worker 安裝失敗'));
      } else if (worker === navigator.serviceWorker.controller && worker.state === 'activated') {
        finish();
      }
    }
    worker?.addEventListener('statechange', check);
    navigator.serviceWorker.addEventListener('controllerchange', check);
    check();
  });
}

export async function prepareOffline() {
  if (!window.isSecureContext || !navigator.serviceWorker || !window.caches) {
    setStatus('離線模式需要透過 HTTPS 開啟。', 'error');
    return false;
  }

  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { type: 'module' });
    await waitForController(registration);
    const cache = await caches.open(cacheName);
    if (!(await cache.match(wasmURL))) {
      setStatus('正在下載離線比對引擎（約 66 MB）。請保持此畫面開啟。', 'loading');
      const response = await fetch(wasmURL, { cache: 'no-store' });
      if (response.status !== 200 || !/^application\/wasm\b/i.test(response.headers.get('Content-Type') || '')) {
        throw new Error('無法下載 WASM，請檢查伺服器是否以 application/wasm 提供檔案');
      }
      await cache.put(wasmURL, response);
    }
    setStatus('離線檔案已儲存，正在啟動比對引擎…', 'loading');
    return true;
  } catch (error) {
    console.error(error);
    setStatus('離線準備失敗。請連上網路後重新整理再試一次。', 'error');
    return false;
  }
}

export function showOfflineReady() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const message = standalone
    ? '已可離線使用'
    : '已可離線使用。iPhone 可在 Safari 分享選單加入主畫面，再從主畫面開啟確認。';
  setStatus(message, 'ready');
}
