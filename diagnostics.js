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
      let summary = raw ? 'localStorage: данные найдены' : 'localStorage: пользовательские данные пока не сохранены';
      if (raw) {
        const data = JSON.parse(raw);
        const count = Array.isArray(data.cars) ? data.cars.length : (data.items ? 1 : 0);
        summary += ' · автомобилей: ' + count;
      }

      if (!window.indexedDB) {
        return { status: 'ВНИМАНИЕ', detail: summary + ' · IndexedDB недоступна' };
      }

      // Не открываем базу, пока не убедимся, что она уже существует:
      // обычный indexedDB.open() может создать новую пустую базу.
      if (typeof indexedDB.databases !== 'function') {
        return {
          status: 'OK',
          detail: summary + ' · проверка IndexedDB пропущена: браузер не предоставляет безопасный способ проверить существование базы'
        };
      }

      const knownDatabases = await indexedDB.databases();
      const knownDatabase = knownDatabases.some(function (item) { return item.name === 'autoto'; });
      if (!knownDatabase) {
        return { status: 'OK', detail: summary + ' · IndexedDB autoto ещё не создана' };
      }

      const idbSummary = await new Promise(function (resolve) {
        let settled = false;
        const finish = function (message) {
          if (settled) return;
          settled = true;
          resolve(message);
        };
        const request = indexedDB.open('autoto');
        request.onsuccess = function () {
          const db = request.result;
          db.onversionchange = function () { db.close(); };
          if (!db.objectStoreNames.contains('s')) {
            db.close();
            return finish('IndexedDB autoto открылась, хранилище s не найдено');
          }
          let tx;
          try {
            tx = db.transaction('s', 'readonly');
            const get = tx.objectStore('s').get('data');
            get.onsuccess = function () {
              const found = typeof get.result === 'string' && get.result.length > 0;
              finish(found ? 'IndexedDB: резервная копия найдена' : 'IndexedDB: запись резервной копии data отсутствует');
            };
            get.onerror = function () { finish('Не удалось прочитать запись IndexedDB'); };
            tx.oncomplete = function () { db.close(); };
            tx.onerror = function () { db.close(); finish('Ошибка чтения IndexedDB'); };
            tx.onabort = function () { db.close(); finish('Чтение IndexedDB прервано'); };
          } catch (error) {
            db.close();
            finish('Ошибка чтения IndexedDB: ' + error.message);
          }
        };
        request.onerror = function () {
          finish('Не удалось открыть существующую IndexedDB: ' + (request.error && request.error.message));
        };
        request.onblocked = function () {
          finish('Открытие IndexedDB заблокировано другой вкладкой');
        };
      });
      return { status: 'OK', detail: summary + ' · ' + idbSummary };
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
    footer.textContent = 'Готово за ' + (Date.now() - started) + ' мс. Проверка не выполняла запись или удаление данных.';
  }
  run().catch(function (error) {
    row(results, 'Диагностика', 'ОШИБКА', error.message || String(error));
    footer.textContent = 'Проверка завершилась с ошибкой.';
  });
})();
