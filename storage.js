"use strict";

window.HealthStorage = (() => {
  const categories = {
    tests: { title: "Анализы", color: "" },
    vaccines: { title: "Прививки", color: "mint" },
    exams: { title: "Обследования", color: "blue" },
    reports: { title: "Заключения", color: "rose" },
    prescriptions: { title: "Назначения", color: "amber" },
    other: { title: "Прочее", color: "" },
  };
  const types = ["doctors", "visits", "documents", "reminders"];
  const maxFile = 20 * 1024 * 1024;
  const maxBackup = 100 * 1024 * 1024;
  const iterations = 600000;
  const fields = {
    doctors: ["id", "title", "specialty", "clinic", "notes"],
    visits: ["id", "title", "date", "doctor", "notes"],
    documents: ["id", "title", "date", "category", "doctor", "visit", "notes", "filename"],
    reminders: ["id", "title", "date", "doctor", "source", "notes", "status"],
  };
  const optionalFields = {
    doctors: ["diagnosis", "medicines", "operations"],
    visits: ["doctorFullName", "clinic"],
    documents: ["origin", "doctorFullName", "clinic"],
    reminders: ["type"],
  };

  function dateOffset(days = 0) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }

  function blank() {
    return { version: 1, doctors: [], visits: [], documents: [], reminders: [], profile: { allergies: "", contact: "" } };
  }

  const ready = new Promise((resolve, reject) => {
    // Keep storage from the earlier seeded prototype available for recovery.
    const request = indexedDB.open("my-health-card-local", 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("card")) {
        request.result.createObjectStore("card").put(blank(), "state");
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Закрой другие вкладки карты и открой её снова."));
  });
  let temporaryCard;

  async function access(edit) {
    let db;
    try {
      db = await ready;
    } catch (error) {
      if (location.protocol !== "file:" || !["SecurityError", "InvalidStateError", "ReferenceError"].includes(error?.name)) throw error;
      temporaryCard ??= blank();
      if (edit) temporaryCard = edit(structuredClone(temporaryCard));
      return structuredClone(temporaryCard);
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction("card", edit ? "readwrite" : "readonly");
      const store = tx.objectStore("card");
      const request = store.get("state");
      let state;
      let failure;
      request.onsuccess = () => {
        state = request.result ?? blank();
        if (!edit) return;
        try {
          state = edit(state);
          store.put(state, "state");
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(state);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("Сохранение прервано."));
    });
  }

  function normalizeBackup(data) {
    if (data?.version !== 1) throw new Error("Формат копии не поддерживается.");
    const restored = blank();
    for (const key of ["allergies", "contact"]) {
      const value = data.profile?.[key];
      if (typeof value === "string" && value.length <= 16000) restored.profile[key] = value;
    }
    for (const kind of types) {
      const seen = new Set();
      if (!Array.isArray(data[kind])) throw new Error("В копии отсутствует раздел.");
      restored[kind] = data[kind].map(row => {
        if (!row || typeof row !== "object") throw new Error("Повреждённая запись в копии.");
        const record = {};
        for (const field of fields[kind]) {
          if (typeof row[field] !== "string" || row[field].length > 16000) throw new Error("Повреждённая запись в копии.");
          record[field] = row[field];
        }
        for (const field of optionalFields[kind] ?? []) {
          if (row[field] !== undefined && (typeof row[field] !== "string" || row[field].length > 16000)) {
            throw new Error("Повреждённая запись в копии.");
          }
          record[field] = row[field] ?? "";
        }
        if (kind === "doctors") record.pinned = row.pinned === true;
        if (!/^[\w-]{1,80}$/.test(record.id) || seen.has(record.id) || !record.title.trim()) throw new Error("Неверный идентификатор или название в копии.");
        seen.add(record.id);
        if (record.date && !/^\d{4}-\d{2}-\d{2}$/.test(record.date)) throw new Error("Неверная дата в копии.");
        if (kind === "documents") {
          if (!Object.hasOwn(categories, record.category)) throw new Error("Неизвестный раздел документов.");
          if (row.attachment !== undefined) {
            if (typeof row.attachment !== "string" || row.attachment.length > Math.ceil(maxFile / 3) * 4) throw new Error("Повреждённое вложение.");
            record.file = new Blob([decode(row.attachment)], { type: "application/octet-stream" });
          }
        }
        if (kind === "reminders" && !["open", "done"].includes(record.status)) throw new Error("Неизвестный статус напоминания.");
        return record;
      });
    }
    return restored;
  }

  function encode(bytes) {
    if (bytes.toBase64) return bytes.toBase64();
    const parts = [];
    for (let start = 0; start < bytes.length; start += 8192) parts.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
    return btoa(parts.join(""));
  }

  function decode(value) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
    return Uint8Array.from(atob(value), char => char.charCodeAt(0));
  }

  async function derive(password, salt) {
    if (!crypto.subtle) throw new Error("Для защищённых копий открой карту через локальный сервер или HTTPS.");
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  async function makeBackup(state, password) {
    const size = state.documents.reduce((sum, record) => sum + (record.file?.size ?? 0), 0);
    if (size > maxBackup / 2) throw new Error("Вложения превышают размер одной резервной копии. Сохрани файлы отдельно.");
    const documents = [];
    for (const { file, ...record } of state.documents) {
      if (file) record.attachment = encode(new Uint8Array(await file.arrayBuffer()));
      documents.push(record);
    }
    const payload = new TextEncoder().encode(JSON.stringify({ ...state, documents }));
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(password, salt);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, payload));
    const result = JSON.stringify({ format: "health-card-1", salt: encode(salt), iv: encode(iv), data: encode(encrypted) });
    if (result.length > maxBackup) throw new Error("Резервная копия превышает допустимый размер.");
    return result;
  }

  async function unpackBackup(file, password) {
    if (file.size > maxBackup) throw new Error("Слишком большой файл резервной копии.");
    const envelope = JSON.parse(await file.text());
    if (envelope?.format !== "health-card-1") throw new Error("Выбери резервную копию этой карты.");
    const salt = decode(envelope.salt);
    const iv = decode(envelope.iv);
    if (salt.length !== 16 || iv.length !== 12 || typeof envelope.data !== "string") throw new Error("Повреждённый файл резервной копии.");
    const key = await derive(password, salt);
    let payload;
    try {
      payload = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, decode(envelope.data));
    } catch {
      throw new Error("Не удалось открыть копию. Проверь пароль и файл.");
    }
    return normalizeBackup(JSON.parse(new TextDecoder().decode(payload)));
  }

  return { categories, types, maxFile, dateOffset, blank, access, makeBackup, unpackBackup, get temporary() { return Boolean(temporaryCard); } };
})();
