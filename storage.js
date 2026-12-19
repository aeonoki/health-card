"use strict";

window.HealthStorage = (() => {
  const categories = {
    tests: { title: "Анализы", color: "" },
    vaccines: { title: "Вакцинация", color: "mint" },
    exams: { title: "Обследования", color: "blue" },
    certificates: { title: "Справки", color: "blue" },
    discharges: { title: "Выписки из стационаров", color: "rose" },
    reports: { title: "Заключения", color: "rose" },
    prescriptions: { title: "Назначения", color: "amber" },
    other: { title: "Прочее", color: "" },
  };
  const types = ["doctors", "visits", "documents", "reminders"];
  const maxFile = 20 * 1024 * 1024;
  const maxBackup = 100 * 1024 * 1024;
  const iterations = 600000;
  const medicalFields = ["diagnosis", "medicines"];
  const medicalPriorities = { high: "Да", low: "Нет" };
  const storedMedicalPriorities = new Set(["high", "medium", "low", "unrated"]);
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

  const medicalEntryText = entries => entries.map(entry => entry.text).join("\n");
  const medicalImportance = priority => priority === "low" ? "low" : "high";

  function validMedicalEntries(entries) {
    return Array.isArray(entries) && entries.every(entry => entry && typeof entry.text === "string"
      && entry.text.trim() && storedMedicalPriorities.has(entry.priority))
      && medicalEntryText(entries).length <= 16000;
  }

  function medicalEntriesFor(record, field) {
    const stored = record?.medicalEntries?.[field];
    const entries = validMedicalEntries(stored)
      ? stored.map(({ text, priority }) => ({ text, priority: medicalImportance(priority) })) : null;
    const legacy = typeof record?.[field] === "string" ? record[field].trim() : "";
    if (entries && (record[field] === undefined || medicalEntryText(entries) === legacy)) return entries;

    // Older versions store one text field. Keep unchanged entries' priorities if that text was edited there.
    return legacy.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(text => ({
      text, priority: entries?.find(entry => entry.text === text)?.priority ?? "high",
    }));
  }

  let token;

  async function request(path, method = "GET", data, session = token) {
    let response;
    try {
      response = await fetch("/api/" + path, {
        method,
        cache: "no-store",
        headers: {
          "X-Health-Card": "1",
          ...(session && { Authorization: "Bearer " + session }),
          ...(data && { "Content-Type": "application/json" }),
        },
        body: data && JSON.stringify(data),
      });
    } catch {
      throw Object.assign(new Error("Локальный сервер недоступен. Запусти его и разблокируй карту."), { status: 503 });
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
      throw Object.assign(new Error(result?.message || "Сервер карты недоступен. Проверь запуск."), { status: result ? response.status : 503 });
    }
    return result;
  }

  function unpackState(state) {
    if (!state) return blank();
    return {
      ...state,
      documents: state.documents.map(({ attachment, ...record }) => attachment === undefined
        ? record
        : { ...record, file: new Blob([decode(attachment)], { type: "application/octet-stream" }) }),
    };
  }

  async function packState(state) {
    const documents = [];
    for (const { file, ...record } of state.documents) {
      if (file) record.attachment = encode(new Uint8Array(await file.arrayBuffer()));
      documents.push(record);
    }
    return { ...state, documents };
  }

  async function unlock(password) {
    const result = await request("unlock", "POST", { password }, null);
    const card = unpackState(result.state);
    token = result.token;
    return card;
  }

  async function lock() {
    const session = token;
    token = undefined;
    if (session) await request("lock", "POST", undefined, session);
  }

  async function access(edit) {
    const session = token;
    if (!session) throw Object.assign(new Error("Разблокируй базу перед сохранением."), { status: 423 });
    const { state, revision } = await request("state", "GET", undefined, session);
    const current = unpackState(state);
    if (!edit) return current;
    const updated = edit(current);
    const packed = await packState(updated);
    if (session !== token) throw Object.assign(new Error("База закрыта. Разблокируй карту."), { status: 423 });
    await request("state", "PUT", { revision, state: packed }, session);
    return updated;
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
        if (kind === "doctors") {
          record.pinned = row.pinned === true;
          if (row.medicalEntries !== undefined) {
            if (!row.medicalEntries || typeof row.medicalEntries !== "object" || Array.isArray(row.medicalEntries)) {
              throw new Error("Повреждённые медицинские записи в копии.");
            }
            record.medicalEntries = {};
            for (const field of medicalFields) {
              const entries = row.medicalEntries[field];
              if (entries === undefined) continue;
              if (!validMedicalEntries(entries)) throw new Error("Повреждённые медицинские записи в копии.");
              record.medicalEntries[field] = entries.map(({ text, priority }) => ({ text, priority: medicalImportance(priority) }));
              if (row[field] === undefined) record[field] = medicalEntryText(entries);
            }
          }
        }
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
    const payload = new TextEncoder().encode(JSON.stringify(await packState(state)));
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

  return { categories, types, maxFile, dateOffset, access, unlock, lock, makeBackup, unpackBackup,
    medicalFields, medicalPriorities, medicalEntryText, medicalEntriesFor };
})();
