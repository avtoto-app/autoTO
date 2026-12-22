(() => {
  "use strict";

  const API = "https://autoto-api.rooslan-st.workers.dev";
  const DB_NAME = "autoto";
  const STORE_NAME = "s";
  const TOKEN_KEY = "autoto-auth-token-v1";

  let currentUser = null;
  let busy = false;
  let sessionUnavailable = false;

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
      <div class="settings-section" id="autotoAccountSection">
        <h3>Аккаунт AutoTO</h3>
        <p class="m2" id="autotoAuthStatus" aria-live="polite">Проверяем состояние аккаунта…</p>
        <button class="p widebtn" id="autotoTelegramLogin" type="button">Войти через Telegram</button>
        <button class="s widebtn" id="autotoTelegramLogout" type="button" hidden>Выйти из аккаунта</button>
        <p class="m2" style="margin-top:9px">Вход не изменяет данные автомобиля на этом устройстве. Облачная синхронизация пока не включена.</p>
      </div>`;
  }

  function renderPanel() {
    const section = document.getElementById("autotoAccountSection");
    if (!section) return;

    const status = section.querySelector("#autotoAuthStatus");
    const login = section.querySelector("#autotoTelegramLogin");
    const logout = section.querySelector("#autotoTelegramLogout");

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
      logout.hidden = false;
    } else if (sessionUnavailable) {
      status.textContent = "Не удалось проверить аккаунт из-за ошибки сети. Сохранённая сессия не удалена. Повторите проверку позже.";
      login.hidden = false;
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
      sessionUnavailable = false;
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
      currentUser = null;
      sessionUnavailable = false;
    } catch (error) {
      console.error("AutoTO logout failed:", error);
      alert("Не удалось завершить выход: " + (error.message || "ошибка"));
    } finally {
      busy = false;
      renderPanel();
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
      if (logoutButton) logoutButton.onclick = logout;

      renderPanel();
    }

    wrappedSettingsSheet.__autotoAuthWrapped = true;
    window.settingsSheet = wrappedSettingsSheet;
  }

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
