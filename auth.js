(() => {
  "use strict";

  const API = "https://autoto-api.rooslan-st.workers.dev";
  const DB_NAME = "autoto";
  const STORE_NAME = "s";
  const TOKEN_KEY = "autoto-auth-token-v1";
  const BASELINE_KEY = "autoto-cloud-baseline-v1";
  const ACCOUNTS_KEY = "autoto-accounts-v1";
  const LOCAL_OWNER_KEY = "autoto-local-garage-owner-v1";

  let currentUser = null;
  let busy = false;
  let sessionUnavailable = false;
  let syncBusy = false;
  let cloudState = null;
  let syncMessage = "";
  let applyingCloudSnapshot = false;
  let backgroundSyncTimer = null;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      let settled = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        resolve(request.result);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        reject(request.error || new Error("Не удалось открыть локальное хранилище"));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        reject(new Error("Локальное хранилище занято"));
      };
    });
  }

  async function readToken() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let token = null;
      let settled = false;
      const finishError = error => {
        if (settled) return;
        settled = true;
        db.close();
        reject(error || new Error("Не удалось прочитать сессию"));
      };
      let tx;
      try {
        tx = db.transaction(STORE_NAME, "readonly");
        const request = tx.objectStore(STORE_NAME).get(TOKEN_KEY);
        request.onsuccess = () => {
          token = typeof request.result === "string" ? request.result : null;
        };
        request.onerror = () => finishError(request.error);
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          db.close();
          resolve(token);
        };
        tx.onerror = () => finishError(tx.error);
        tx.onabort = () => finishError(tx.error);
      } catch (error) {
        finishError(error);
      }
    });
  }

  async function writeToken(token) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(token, TOKEN_KEY);
      } catch (error) {
        db.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error("Не удалось сохранить сессию")); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("Сохранение сессии отменено")); };
    });
  }

  async function storedGet(key) {
    const db = await openDb();
    return new Promise((resolve,reject) => { const tx=db.transaction(STORE_NAME,"readonly"); const req=tx.objectStore(STORE_NAME).get(key); req.onsuccess=()=>resolve(req.result==null?null:req.result); tx.oncomplete=()=>db.close(); tx.onerror=()=>{db.close();reject(tx.error)}; tx.onabort=()=>{db.close();reject(tx.error)}; });
  }
  async function storedPut(key,value) {
    const db=await openDb();
    return new Promise((resolve,reject)=>{const tx=db.transaction(STORE_NAME,"readwrite");tx.objectStore(STORE_NAME).put(value,key);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};tx.onabort=()=>{db.close();reject(tx.error)}});
  }
  async function getAccounts(){const v=await storedGet(ACCOUNTS_KEY);return Array.isArray(v)?v.filter(x=>x&&x.id&&x.token):[]}
  async function saveAccount(user,token){if(!user||user.id==null||!token)return;const xs=await getAccounts(),id=String(user.id),entry={id,token,display_name:user.display_name||"",username:user.username||""},i=xs.findIndex(x=>String(x.id)===id);if(i<0)xs.push(entry);else xs[i]=entry;await storedPut(ACCOUNTS_KEY,xs)}
  function htmlSafe(v){return String(v==null?"":v).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
  async function renderAccountList(){const el=document.getElementById("autotoAccountList");if(!el)return;const xs=await getAccounts();el.innerHTML=xs.length?xs.map(x=>{const active=currentUser&&String(currentUser.id)===String(x.id),name=x.display_name||(x.username?"@"+x.username:"Аккаунт Telegram");return '<button type="button" class="s widebtn" data-account-id="' + htmlSafe(x.id) + '" ' + (active?'disabled aria-current="true"':'') + ' style="display:flex;justify-content:space-between;margin:7px 0"><span>'+htmlSafe(name)+'</span><span>'+(active?"Выбран":"Выбрать")+'</span></button>'}).join(""):'<p class="m2">Пока нет подключённых аккаунтов.</p>';el.querySelectorAll("[data-account-id]").forEach(b=>b.onclick=()=>switchAccount(b.dataset.accountId))}
  async function switchAccount(id){if(busy||syncBusy)return;const xs=await getAccounts(),x=xs.find(v=>String(v.id)===String(id));if(!x||currentUser&&String(currentUser.id)===String(id))return;const bridge=window.AutoTOGarage;const summary=bridge&&bridge.getSummary?bridge.getSummary():null;if(currentUser&&summary&&summary.cars>0&&await storedGet(LOCAL_OWNER_KEY)==null)await storedPut(LOCAL_OWNER_KEY,String(currentUser.id));busy=true;cloudState=null;syncMessage="";try{await writeToken(x.token);currentUser=null;await refreshSession()}catch(e){alert("Не удалось переключить аккаунт: "+(e.message||"ошибка"))}finally{busy=false;renderPanel();renderAccountList()}}

  async function deleteToken() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(TOKEN_KEY);
      } catch (error) {
        db.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error("Не удалось удалить сессию")); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("Удаление сессии отменено")); };
    });
  }

  function panelMarkup() {
    return `
      <div id="autotoAccountSection">
        <div id="autotoAccountList" aria-label="Подключённые аккаунты"></div>
        <p class="m2" id="autotoAuthStatus" aria-live="polite">Проверяем состояние аккаунта…</p>
        <div id="autotoAccountActions" style="display:grid;row-gap:22px!important;margin-top:14px">
          <button class="p widebtn" id="autotoTelegramLogin" type="button">Войти через Telegram</button>
          <button class="s widebtn" id="autotoTelegramAdd" type="button" hidden>Добавить аккаунт</button>
          <button class="s widebtn" id="autotoTelegramLogout" type="button" hidden>Выйти из аккаунта</button>
        </div>
        <p class="m2" style="margin-top:9px">Вход не изменяет данные автомобиля на этом устройстве.</p>
        <details id="autotoGarageSync" style="margin-top:14px;border-top:1px solid var(--line);padding-top:12px" hidden>
          <summary style="cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;font-weight:600;padding:5px 0">
            <span>Облачная синхронизация</span><span aria-hidden="true" style="color:var(--mut)">⌄</span>
          </summary>
          <div style="padding-top:10px">
            <p class="m2" id="autotoGarageSyncStatus" aria-live="polite">Автоматическая синхронизация проверяет облачный гараж…</p>
            <div id="autotoGarageActions" hidden style="display:grid;gap:8px">
              <button class="s widebtn" id="autotoGarageCheck" type="button">Проверить версии гаража</button>
              <button class="p widebtn" id="autotoGarageUpload" type="button">Сохранить гараж с этого устройства в облаке</button>
              <button class="s widebtn" id="autotoGarageRestore" type="button" hidden>Восстановить гараж из облака</button>
            </div>
            <p class="m2" style="margin-top:9px">Изменения гаража автоматически синхронизируются между устройствами. Если версии расходятся, AutoTO сохраняет обе копии и сообщает о конфликте.</p>
          </div>
        </details>
      </div>`;
  }

  function renderPanel() {
    const section = document.getElementById("autotoAccountSection");
    if (!section) return;

    const status = section.querySelector("#autotoAuthStatus");
    const login = section.querySelector("#autotoTelegramLogin");
    const logout = section.querySelector("#autotoTelegramLogout");
    const addAccount = section.querySelector("#autotoTelegramAdd");
    const sync = section.querySelector("#autotoGarageSync");
    const syncCheck = section.querySelector("#autotoGarageCheck");
    const syncUpload = section.querySelector("#autotoGarageUpload");
    const syncRestore = section.querySelector("#autotoGarageRestore");

    if (sync) {
      sync.hidden = !currentUser;
      if (syncCheck) syncCheck.disabled = busy || syncBusy;
      if (syncUpload) syncUpload.disabled = busy || syncBusy || !cloudState;
      if (syncRestore) syncRestore.disabled = busy || syncBusy || !cloudState || !cloudState.exists;
      renderSyncPanel();
    }

    if (busy) {
      status.textContent = "Выполняется проверка…";
      login.disabled = true;
      logout.disabled = true;
      return;
    }

    login.disabled = false;
    logout.disabled = false;

    if (currentUser) {
      const name = currentUser.display_name ||
        (currentUser.username ? "@" + currentUser.username : "Пользователь Telegram");
      status.textContent = "Вы вошли: " + name;
      login.hidden = true;
      if (addAccount) addAccount.hidden = false;
      logout.hidden = false;
    } else if (sessionUnavailable) {
      status.textContent = "Не удалось проверить аккаунт из-за ошибки сети. Сохранённая сессия не удалена. Повторите проверку позже.";
      login.hidden = false;
      if (addAccount) addAccount.hidden = true;
      logout.hidden = true;
    } else {
      status.textContent = "Вы не вошли в аккаунт AutoTO.";
      login.hidden = false;
      logout.hidden = true;
    }
  }

  async function refreshSession() {
    let token;
    try {
      token = await readToken();
    } catch (error) {
      console.error("AutoTO auth storage:", error);
      currentUser = null;
      sessionUnavailable = true;
      renderPanel();
      return false;
    }

    if (!token) {
      currentUser = null;
      sessionUnavailable = false;
      renderPanel();
      return false;
    }

    try {
      const response = await fetch(API + "/auth/me", {
        method: "GET",
        headers: { Authorization: "Bearer " + token },
        cache: "no-store"
      });
      const result = await response.json().catch(() => ({}));

      if (response.status === 401 || response.status === 403 ||
          (response.ok && (!result.authenticated || !result.user))) {
        await deleteToken();
        currentUser = null;
        sessionUnavailable = false;
        renderPanel();
        return false;
      }

      if (!response.ok) {
        throw new Error("Сервер временно недоступен (HTTP " + response.status + ")");
      }

      currentUser = result.user;
      await saveAccount(currentUser, token);
      if (await storedGet(LOCAL_OWNER_KEY) == null) {
        const localSummary = window.AutoTOGarage && window.AutoTOGarage.getSummary ? window.AutoTOGarage.getSummary() : null;
        if (localSummary && localSummary.cars > 0) await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
      }
      sessionUnavailable = false;
      renderPanel();
      // On every verified login, reconcile only unambiguous first-device cases.
      // Never overwrite two non-empty, different copies automatically.
      await autoSyncOnLogin();
      renderPanel();
      return true;
    } catch (error) {
      console.error("AutoTO auth check failed:", error);
      currentUser = null;
      sessionUnavailable = true;
      renderPanel();
      return false;
    }
  }

  function renderSyncPanel() {
    const status = document.getElementById("autotoGarageSyncStatus");
    const actions = document.getElementById("autotoGarageActions");
    const upload = document.getElementById("autotoGarageUpload");
    const restore = document.getElementById("autotoGarageRestore");
    if (!status || !actions) return;
    if (syncBusy) {
      status.textContent = "Проверяем или передаём данные…";
      actions.hidden = true;
      return;
    }
    const p = cloudState && cloudState.payload || {};
    const cars = Array.isArray(p.cars) ? p.cars : [];
    const cloudSummary = {
      cars: cars.length,
      maintenanceItems: cars.reduce((n, c) => n + (c.items || []).length, 0),
      maintenanceRecords: cars.reduce((n, c) => n + (c.log || []).length, 0),
      odometerRecords: cars.reduce((n, c) => n + (c.h || []).length, 0)
    };
    const bridge = window.AutoTOGarage;
    const localSummary = bridge && typeof bridge.getSummary === "function" ? bridge.getSummary() : null;
    const localTimestamp = bridge && typeof bridge.getLastModified === "function" ? bridge.getLastModified() : null;
    const localDate = localTimestamp ? new Date(localTimestamp).toLocaleString("ru-RU") : "дата пока не отслеживалась";
    const cloudDate = cloudState && cloudState.updated_at
      ? new Date(String(cloudState.updated_at).replace(" ", "T") + "Z").toLocaleString("ru-RU")
      : "дата неизвестна";
    if (syncMessage && /разные версии|конфликт/i.test(syncMessage)) {
      status.textContent = syncMessage + (localSummary
        ? " На устройстве: " + garageCounts(localSummary) + " · последняя редакция: " + localDate + "."
        : "") + (cloudState && cloudState.exists
        ? " В облаке: " + garageCounts(cloudSummary) + " · последняя редакция: " + cloudDate + " · версия " + cloudState.revision + "."
        : " В облаке гараж отсутствует.");
    } else if (syncMessage) {
      status.textContent = syncMessage + (localSummary ? " На устройстве: последняя редакция " + localDate + "." : "");
    } else if (!cloudState) status.textContent = "Автоматическая синхронизация ожидает подключения к облаку.";
    else if (!cloudState.exists) {
      status.textContent = "На устройстве: " + (localSummary ? garageCounts(localSummary) + " · последняя редакция: " + localDate : "гараж не найден") +
        ". В облаке гаража пока нет. Локальные данные не затронуты.";
    } else {
      status.textContent = "На устройстве: " + (localSummary ? garageCounts(localSummary) + " · последняя редакция: " + localDate : "данные недоступны") +
        ". В облаке: " + garageCounts(cloudSummary) + " · версия " + cloudState.revision + " · последняя редакция: " + cloudDate + ".";
    }
    actions.hidden = !cloudState;
    if (upload) upload.textContent = cloudState && cloudState.exists
      ? "Заменить облачную копию данными этого устройства"
      : "Загрузить данные этого устройства";
    if (restore) restore.hidden = !(cloudState && cloudState.exists);
  }

  async function garageRequest(method, body) {
    const token = await readToken();
    if (!token) throw new Error("Сессия AutoTO не найдена. Войдите через Telegram.");
    const response = await fetch(API + "/garage", {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 409) {
        cloudState = null;
        throw new Error("Облачная версия изменилась на другом устройстве. Сначала снова проверьте облако.");
      }
      throw new Error(result.error || ("Ошибка облачного API (HTTP " + response.status + ")"));
    }
    return result;
  }

  function stableJson(value) {
    if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
    if (value && typeof value === "object") {
      return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
    }
    return JSON.stringify(value);
  }

  function comparableJson(value) {
    if (value == null) return "null";
    const copy = JSON.parse(JSON.stringify(value));
    delete copy._savedAt;
    return stableJson(copy);
  }
  async function readBaseline() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(BASELINE_KEY + ":" + String(currentUser && currentUser.id || "legacy"));
      req.onsuccess = () => resolve(req.result || null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }
  async function writeBaseline(payload, revision) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ payload: payload == null ? null : JSON.parse(JSON.stringify(payload)), revision: Number(revision) || 0 }, BASELINE_KEY + ":" + String(currentUser && currentUser.id || "legacy"));
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }
  async function applyCloudSnapshot(bridge, payload) {
    applyingCloudSnapshot = true;
    try { bridge.replaceSnapshot(payload); }
    finally { applyingCloudSnapshot = false; }
  }
  function scheduleBackgroundSync() {
    if (applyingCloudSnapshot || !currentUser) return;
    clearTimeout(backgroundSyncTimer);
    backgroundSyncTimer = setTimeout(() => { runBackgroundSync(); }, 1400);
  }
  async function runBackgroundSync() {
    if (!currentUser || syncBusy || applyingCloudSnapshot || !navigator.onLine) return;
    const bridge = window.AutoTOGarage;
    if (!bridge || typeof bridge.getSnapshot !== "function" || typeof bridge.createSafetyBackup !== "function") return;
    const localOwner = await storedGet(LOCAL_OWNER_KEY);
    if (localOwner && String(localOwner) !== String(currentUser.id)) {
      syncMessage = "Автосинхронизация приостановлена: локальный гараж принадлежит другой учётной записи.";
      renderPanel();
      return;
    }
    syncBusy = true;
    try {
      const baseline = await readBaseline();
      if (!baseline || !Object.prototype.hasOwnProperty.call(baseline, "payload")) return;
      const cloud = await garageRequest("GET");
      const cloudPayload = cloud.exists ? cloud.payload : null;
      const local = bridge.getSnapshot();
      const base = comparableJson(baseline.payload);
      const localChanged = comparableJson(local) !== base;
      const cloudChanged = comparableJson(cloudPayload) !== base;
      if (!localChanged && !cloudChanged) {
        if ((Number(cloud.revision) || 0) !== (Number(baseline.revision) || 0)) await writeBaseline(cloudPayload, cloud.revision);
        cloudState = cloud;
        return;
      }
      if (localChanged && !cloudChanged) {
        const result = await garageRequest("PUT", { expected_revision: Number(cloud.revision) || 0, payload: local });
        cloudState = { exists: true, revision: result.revision, updated_at: result.updated_at, payload: local };
        await writeBaseline(local, result.revision);
        await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
        syncMessage = "Изменения автоматически сохранены в облаке.";
        return;
      }
      if (!localChanged && cloudChanged) {
        if (cloudPayload && Array.isArray(cloudPayload.cars) && cloudPayload.cars.length) {
          const backup = await bridge.createSafetyBackup();
          if (!backup || !backup.key) throw new Error("Не удалось подтвердить резервную копию");
          await applyCloudSnapshot(bridge, cloudPayload);
        }
        await writeBaseline(cloudPayload, cloud.revision);
        cloudState = cloud;
        syncMessage = "Получены изменения из облака. Локальная резервная копия сохранена.";
        return;
      }
      cloudState = cloud;
      syncMessage = "Обнаружены одновременные изменения на устройствах. Обе версии сохранены без перезаписи; требуется разрешить конфликт.";
    } catch (error) {
      console.error("AutoTO background cloud sync:", error);
      syncMessage = "Фоновая синхронизация не завершилась. Локальные данные сохранены.";
    } finally {
      syncBusy = false;
      renderPanel();
    }
  }

  async function autoSyncOnLogin() {
    if (syncBusy || !currentUser) return;
    const bridge = window.AutoTOGarage;
    if (!bridge || typeof bridge.getSnapshot !== "function" ||
        typeof bridge.getSummary !== "function" ||
        typeof bridge.createSafetyBackup !== "function" ||
        typeof bridge.replaceSnapshot !== "function") {
      syncMessage = "Аккаунт подключён. Автосинхронизация пока недоступна в этой версии приложения.";
      return;
    }

    syncBusy = true;
    syncMessage = "Проверяем облачный гараж после входа…";
    renderPanel();
    try {
      const cloud = await garageRequest("GET");
      cloudState = cloud;
      const local = bridge.getSnapshot();
      const summary = bridge.getSummary();
      const localHasCars = summary.cars > 0;
      const cloudHasCars = !!(cloud.exists && cloud.payload &&
        Array.isArray(cloud.payload.cars) && cloud.payload.cars.length > 0);
      const localOwner = await storedGet(LOCAL_OWNER_KEY);
      if (localHasCars && localOwner && String(localOwner) !== String(currentUser.id)) {
        syncMessage = "Выбран другой аккаунт. Локальный гараж связан с другой учётной записью; автоматическая отправка и замена отключены. Сравните версии и выберите действие вручную.";
        return;
      }

      if (!localHasCars && cloudHasCars) {
        const backup = await bridge.createSafetyBackup();
        if (!backup || !backup.key) throw new Error("Не удалось подтвердить резервную копию устройства");
        await applyCloudSnapshot(bridge, cloud.payload);
        await writeBaseline(bridge.getSnapshot(), cloud.revision);
        await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
        syncMessage = "Гараж автоматически восстановлен из облака. Предыдущая локальная копия сохранена.";
      } else if (localHasCars && !cloudHasCars) {
        const backup = await bridge.createSafetyBackup();
        if (!backup || !backup.key) throw new Error("Не удалось подтвердить резервную копию устройства");
        const result = await garageRequest("PUT", {
          expected_revision: cloud.exists ? cloud.revision : 0,
          payload: local
        });
        cloudState = { exists: true, revision: result.revision, updated_at: result.updated_at, payload: local };
        await writeBaseline(local, result.revision);
        await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
        syncMessage = "Локальный гараж автоматически сохранён в облаке. Локальные данные не удалялись.";
      } else if (!localHasCars && !cloudHasCars) {
        await writeBaseline(local, cloud.revision || 0);
        syncMessage = "Аккаунт подключён. Облачный и локальный гаражи пока пустые.";
      } else if (comparableJson(local) === comparableJson(cloud.payload)) {
        await writeBaseline(local, cloud.revision);
        syncMessage = "Гараж уже синхронизирован с облаком.";
      } else {
        syncMessage = "На устройстве и в облаке есть разные версии гаража. АвтоТО сохранил обе копии без изменений. Проверьте их перед синхронизацией.";
      }
    } catch (error) {
      console.error("AutoTO automatic cloud sync:", error);
      syncMessage = "Вход выполнен, но автоматическая синхронизация не завершилась: " +
        (error.message || "ошибка сети") + ". Локальные данные не изменены.";
    } finally {
      syncBusy = false;
      renderPanel();
    }
  }

  async function checkGarageCloud() {
    if (syncBusy) return;
    syncBusy = true; syncMessage = ""; renderPanel();
    try {
      cloudState = await garageRequest("GET");
      syncMessage = cloudState.exists
        ? "Облачная копия найдена. Выберите действие только после сравнения данных."
        : "Облако пустое. Можно безопасно отправить сюда локальную копию.";
    } catch (error) {
      syncMessage = "Не удалось проверить облако: " + (error.message || "ошибка сети");
      cloudState = null;
    } finally {
      syncBusy = false; renderPanel();
    }
  }

  function garageCounts(summary) {
    return summary.cars + " авто, " + summary.maintenanceItems + " расходников, " +
      summary.maintenanceRecords + " записей обслуживания, " + summary.odometerRecords + " записей пробега" +
      (summary.carNames && summary.carNames.length ? " (" + summary.carNames.join("; ") + ")" : "");
  }

  async function uploadLocalGarage() {
    if (syncBusy || !cloudState) return;
    const bridge = window.AutoTOGarage;
    if (!bridge) { alert("Не удалось подключиться к локальному гаражу. Обновите приложение."); return; }
    const local = bridge.getSnapshot();
    const summary = bridge.getSummary();
    const replacing = !!cloudState.exists;
    const question = "Локально: " + garageCounts(summary) + ".\n\n" +
      (replacing
        ? "Облачная копия версии " + cloudState.revision + " будет заменена. Перед отправкой AutoTO создаст и проверит дополнительную резервную копию на этом устройстве. Продолжить?"
        : "В облако будет отправлена копия этих данных. Перед отправкой AutoTO создаст и проверит дополнительную резервную копию на этом устройстве. Продолжить?");
    if (!confirm(question)) return;
    syncBusy = true; syncMessage = ""; renderPanel();
    try {
      const backup = await bridge.createSafetyBackup();
      if (!backup || !backup.key) throw new Error("Локальная резервная копия не подтверждена");
      const result = await garageRequest("PUT", {
        expected_revision: cloudState.revision,
        payload: local
      });
      cloudState = { exists: true, revision: result.revision, updated_at: result.updated_at, payload: local };
      await writeBaseline(local, result.revision);
      await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
      syncMessage = "Гараж сохранён в облаке. Локальная копия сохранена и не удалялась.";
      alert(syncMessage);
    } catch (error) {
      syncMessage = "Не удалось загрузить гараж: " + (error.message || "ошибка");
      alert(syncMessage + "\nЛокальные данные остались на устройстве.");
      if (/изменилась|версия/i.test(error.message || "")) cloudState = null;
    } finally {
      syncBusy = false; renderPanel();
    }
  }

  async function restoreCloudGarage() {
    if (syncBusy || !cloudState || !cloudState.exists || !cloudState.payload) return;
    const bridge = window.AutoTOGarage;
    if (!bridge) { alert("Не удалось подключиться к локальному гаражу. Обновите приложение."); return; }
    const summary = {
      cars: Array.isArray(cloudState.payload.cars) ? cloudState.payload.cars.length : 0,
      maintenanceItems: (cloudState.payload.cars || []).reduce((n, c) => n + (c.items || []).length, 0),
      maintenanceRecords: (cloudState.payload.cars || []).reduce((n, c) => n + (c.log || []).length, 0),
      odometerRecords: (cloudState.payload.cars || []).reduce((n, c) => n + (c.h || []).length, 0)
    };
    if (!confirm("В облаке: " + garageCounts(summary) + ".\n\nТекущие данные на этом устройстве будут заменены облачной копией. Перед заменой AutoTO создаст и проверит дополнительную локальную резервную копию. Продолжить?")) return;
    syncBusy = true; syncMessage = ""; renderPanel();
    try {
      const backup = await bridge.createSafetyBackup();
      if (!backup || !backup.key) throw new Error("Локальная резервная копия не подтверждена");
      await applyCloudSnapshot(bridge, cloudState.payload);
      await writeBaseline(bridge.getSnapshot(), cloudState.revision);
      await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
      syncMessage = "Облачная копия восстановлена. Предыдущие локальные данные сохранены в резервной копии на устройстве.";
      alert(syncMessage);
    } catch (error) {
      syncMessage = "Не удалось восстановить облачный гараж: " + (error.message || "ошибка");
      alert(syncMessage + "\nПредыдущие локальные данные не были намеренно удалены.");
    } finally {
      syncBusy = false; renderPanel();
    }
  }

  async function exchangeHandoff(code) {
    busy = true;
    renderPanel();

    try {
      const response = await fetch(API + "/auth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        cache: "no-store"
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok || typeof result.access_token !== "string") {
        throw new Error(result.error || "Не удалось завершить вход");
      }

      await writeToken(result.access_token);
      const verified = await refreshSession();
      if (!verified) {
        throw new Error("Код принят, но сервер пока не подтвердил сессию. Токен сохранён; откройте настройки и повторите проверку позже.");
      }
      alert("Вход в AutoTO через Telegram выполнен.");
    } catch (error) {
      console.error("AutoTO Telegram handoff failed:", error);
      alert("Не удалось завершить вход: " + (error.message || "ошибка сети"));
    } finally {
      busy = false;
      renderPanel();
    }
  }

  async function logout() {
    if (busy) return;
    if (!confirm("Выйти из аккаунта AutoTO на этом устройстве? Данные автомобиля останутся на телефоне.")) {
      return;
    }

    busy = true;
    renderPanel();

    try {
      const token = await readToken();
      if (token) {
        const response = await fetch(API + "/auth/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + token },
          cache: "no-store"
        });
        if (!response.ok && response.status !== 401 && response.status !== 403) {
          throw new Error("Сервер не подтвердил выход (HTTP " + response.status + "). Локальная сессия сохранена.");
        }
      }
      await deleteToken();
      const remaining = (await getAccounts()).filter(x => String(x.id) !== String(currentUser && currentUser.id));
      await storedPut(ACCOUNTS_KEY, remaining);
      currentUser = null;
      sessionUnavailable = false;
      if (remaining.length) { await writeToken(remaining[0].token); await refreshSession(); }
    } catch (error) {
      console.error("AutoTO logout failed:", error);
      alert("Не удалось завершить выход: " + (error.message || "ошибка"));
    } finally {
      busy = false;
      renderPanel();
      renderAccountList();
    }
  }

  function attachPanel() {
    const original = window.settingsSheet;
    if (typeof original !== "function" || original.__autotoAuthWrapped) return;

    function wrappedSettingsSheet() {
      original.apply(this, arguments);
      const placeholder = Array.from(
        document.querySelectorAll(".settings-placeholder")
      ).find(item => item.textContent.includes("Аккаунт и синхронизация"));

      if (placeholder) {
        placeholder.outerHTML = panelMarkup();
      } else if (!document.getElementById("autotoAccountSection")) {
        const other = Array.from(
          document.querySelectorAll(".settings-section")
        ).find(item => item.textContent.includes("Другие настройки"));
        if (other) other.insertAdjacentHTML("beforebegin", panelMarkup());
      }

      const login = document.getElementById("autotoTelegramLogin");
      const logoutButton = document.getElementById("autotoTelegramLogout");

      if (login) {
        login.onclick = () => {
          if (!busy) location.href = API + "/auth/telegram";
        };
      }
      const addAccount = document.getElementById("autotoTelegramAdd");
      if (addAccount) addAccount.onclick = async () => {
        if (busy) return;
        const bridge = window.AutoTOGarage;
        const summary = bridge && bridge.getSummary ? bridge.getSummary() : null;
        if (currentUser && summary && summary.cars > 0 && await storedGet(LOCAL_OWNER_KEY) == null) {
          await storedPut(LOCAL_OWNER_KEY, String(currentUser.id));
        }
        location.href = API + "/auth/telegram";
      };
      if (logoutButton) logoutButton.onclick = logout;
      const syncCheck = document.getElementById("autotoGarageCheck");
      const syncUpload = document.getElementById("autotoGarageUpload");
      const syncRestore = document.getElementById("autotoGarageRestore");
      if (syncCheck) syncCheck.onclick = checkGarageCloud;
      if (syncUpload) syncUpload.onclick = uploadLocalGarage;
      if (syncRestore) syncRestore.onclick = restoreCloudGarage;

      renderPanel();
      renderAccountList();
    }

    wrappedSettingsSheet.__autotoAuthWrapped = true;
    window.settingsSheet = wrappedSettingsSheet;
  }

  window.AutoTOCloudSync = { schedule: scheduleBackgroundSync, flush: runBackgroundSync };
  window.addEventListener("online", scheduleBackgroundSync);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") scheduleBackgroundSync(); });

  async function start() {
    attachPanel();

    const url = new URL(location.href);
    const handoffCode = url.searchParams.get("auth_code");

    if (handoffCode) {
      url.searchParams.delete("auth_code");
      history.replaceState(history.state, "", url.pathname + url.search + url.hash);
      await exchangeHandoff(handoffCode);
    } else {
      await refreshSession();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
