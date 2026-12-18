/* AutoTO browser diagnostics — read-only */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  if (params.get('diagnostics') !== '1') return;

  const started = Date.now();
  const errors = [];
  window.addEventListener('error', function (event) {
    errors.push({
      type: 'JavaScript',
      message: event.message || 'Ошибка загрузки ресурса',
      source: event.filename || '',
      line: event.lineno || 0
    });
  });
  window.addEventListener('unhandledrejection', function (event) {
    errors.push({ type: 'Promise', message: String(event.reason || 'Необработанная ошибка') });
  });

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }
  function row(root, name, status, detail) {
    const item = element('div');
    item.style.cssText = 'display:grid;grid-template-columns: minmax(130px,1fr) auto;gap:12px;padding:9px 0;border-bottom:1px solid #30343b;font-size:13px';
    const left = element('div');
    left.appendChild(element('b', name));
    if (detail) {
      const small = element('div', detail);
      small.style.cssText = 'color:#a1a1aa;font-size:12px;margin-top:3px;overflow-wrap:anywhere';
      left.appendChild(small);
    }
    const right = element('b', status);
    right.style.color = status === 'OK' ? '#86d49b' : status === 'ВНИМАНИЕ' ? '#f0c36d' : '#ff8585';
    item.append(left, right);
    root.appendChild(item);
  }

  const panel = element('section');
  panel.id = 'autoto-diagnostics';
  panel.style.cssText = 'position:fixed;z-index:2147483647;inset:12px 12px 90px;overflow:auto;background:#17191e;color:#f4f4f5;border:1px solid #424750;border-radius:16px;padding:16px;box-shadow:0 12px 50px #000b;font:14px/1.45 system-ui,sans-serif';
  const header = element('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px';
  const title = element('h2', 'Диагностика АвтоТО');
  title.style.cssText = 'font-size:19px;margin:0';
  const close = element('button', 'Закрыть');
  close.type = 'button';
  close.style.cssText = 'background:#30343b;color:white;border:0;border-radius:9px;padding:8px 12px';
  close.onclick = function () { panel.remove(); };
  header.append(title, close);
  const intro = element('p', 'Проверка только читает данные. Ничего не удаляет и не изменяет.');
  intro.style.cssText = 'color:#b5bac3;font-size:12px;margin:0 0 12px';
  const results = element('div');
  const footer = element('p', 'Проверка выполняется…');
  footer.style.cssText = 'color:#a1a1aa;font-size:11px;margin:12px 0 0';
  panel.append(header, intro, results, footer);
  (document.body || document.documentElement).appendChild(panel);

  async function checkFile(path, optional) {
    try {
      const response = await fetch(new URL(path, document.baseURI), { cache: 'no-store' });
      if (response.ok) return { status: 'OK', detail: response.status + ' · ' + path };
      return { status: optional ? 'ВНИМАНИЕ' : 'ОШИБКА', detail: response.status + ' · ' + path };
    } catch (error) {
      return { status: optional ? 'ВНИМАНИЕ' : 'ОШИБКА', detail: path + ' · ' + error.message };
    }
  }

  async function checkDatabase() {
    try {
      const raw = localStorage.getItem('autoto-v1');
      let summary = raw ? 'localStorage: данные найдены' : 'localStorage: ключ autoto-v1 пока пуст';
      if (raw) {
        const data = JSON.parse(raw);
        summary += ' · автомобилей: ' + (Array.isArray(data.cars) ? data.cars.length : (data.items ? 1 : 0));
      }
      const idb = await new Promise(function (resolve) {
        if (!window.indexedDB) return resolve('IndexedDB недоступна');
        const request = indexedDB.open('autoto', 1);
        request.onsuccess = function () {
          const db = request.result;
          if (!db.objectStoreNames.contains('s')) {
            db.close();
            return resolve('База autoto открылась, хранилище s не найдено');
          }
          const tx = db.transaction('s', 'readonly');
          const get = tx.objectStore('s').get('data');
          get.onsuccess = function () {
            const found = typeof get.result === 'string' && get.result.length > 0;
            db.close();
            resolve(found ? 'IndexedDB: резервные данные найдены' : 'IndexedDB: резервная запись data отсутствует');
          };
          get.onerror = function () { db.close(); resolve('Не удалось прочитать запись IndexedDB'); };
        };
        request.onerror = function () { resolve('Не удалось открыть IndexedDB: ' + (request.error && request.error.message)); };
        request.onblocked = function () { resolve('Открытие IndexedDB заблокировано другой вкладкой'); };
      });
      return { status: 'OK', detail: summary + ' · ' + idb };
    } catch (error) {
      return { status: 'ОШИБКА', detail: 'Хранилище: ' + error.message };
    }
  }

  async function run() {
    const checks = [
      ['index.html', 'Основная страница', false],
      ['cars.js', 'Справочник автомобилей', false],
      ['sw.js', 'Service Worker', false],
      ['manifest.webmanifest', 'Манифест приложения', false],
      ['icon-192.png', 'Иконка 192 px', false],
      ['icon-512.png', 'Иконка 512 px', false],
      ['images/car-cover.png', 'Обложка автомобиля (необязательная)', true]
    ];
    const files = await Promise.all(checks.map(async function (entry) {
      const result = await checkFile(entry[0], entry[2]);
      return [entry[1], result];
    }));
    files.forEach(function (item) { row(results, item[0], item[1].status, item[1].detail); });

    const storage = await checkDatabase();
    row(results, 'Локальные данные', storage.status, storage.detail);
    row(results, 'Service Worker API', 'serviceWorker' in navigator ? 'OK' : 'ВНИМАНИЕ',
      'Поддержка браузером' + (navigator.serviceWorker && navigator.serviceWorker.controller ? ' · страница контролируется SW' : ' · активный контроллер не обнаружен'));

    await new Promise(function (resolve) { setTimeout(resolve, 150); });
    if (errors.length) {
      errors.forEach(function (error, index) {
        row(results, 'Ошибка ' + (index + 1), 'ОШИБКА', error.type + ': ' + error.message + (error.source ? ' · ' + error.source + ':' + error.line : ''));
      });
    } else {
      row(results, 'Ошибки JavaScript', 'OK', 'Зафиксированных ошибок пока нет');
    }
    const failed = results.querySelectorAll('b[style*="255, 133, 133"]').length;
    footer.textContent = 'Готово за ' + (Date.now() - started) + ' мс. Проверка не выполняла запись или удаление данных.';
  }
  run().catch(function (error) {
    row(results, 'Диагностика', 'ОШИБКА', error.message || String(error));
    footer.textContent = 'Проверка завершилась с ошибкой.';
  });
})();
