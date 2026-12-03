"use strict";

const db = window.HealthStorage;
const $ = selector => document.querySelector(selector);
const view = $("#view");
const dialog = $("#dialog");
const modalBody = $("#modal-body");
const homeSearch = $("#search");
const ambient = $(".ambient");
const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
const config = {
  doctors: { title: "Врачи", single: "Врач", icon: "✚" },
  visits: { title: "Приёмы", single: "Приём", icon: "▣" },
  documents: { title: "Документы", single: "Документ", icon: "▰" },
  reminders: { title: "Напоминания", single: "Напоминание", icon: "◷" },
};
const navigation = [
  ["home", "Главная", "home"],
  ["doctors", "Врачи", "doctor"],
  ["documents/exams", "Исследования", "exam"],
  ["documents/tests", "Анализы", "test"],
  ["documents/vaccines", "Прививки", "vaccine"],
];
const pagesAvailable = new Set(["home", ...Object.keys(config), "document", "reminder", "backup", "history", "doctor-docs", "summary"]);
const reminderTypes = [["visit", "Повторный приём"], ["test", "Повторный анализ"], ["other", "Другое"]];
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("health-card-local-changes") : null;
let state;
let toastTimer;
let route = { page: "home", id: "" };
let sectionQuery = "";
let sectionSearchOpen = false;

function escapeHtml(value = "") {
  const special = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, char => special[char]);
}
const esc = escapeHtml;
const newRecordId = () => typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
const itemById = (kind, id) => state[kind].find(record => record.id === id);
const doctorRole = record => record?.specialty?.trim() || record?.title?.trim() || "";
const doctorHeading = record => {
  const role = doctorRole(record);
  return /^врач(?:\s|-|$)/i.test(role) ? role : "Врач-" + role.toLocaleLowerCase("ru");
};
const sorted = records => [...records].sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.title.localeCompare(b.title, "ru"));
const openFirst = records => [...records].sort((a, b) => a.status.localeCompare(b.status) * -1 || (a.date || "9999").localeCompare(b.date || "9999") || a.title.localeCompare(b.title, "ru"));

function dateText(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return "";
  const [year, month, day] = date.split("-");
  return day + "." + month + "." + year.slice(-2);
}

function notify(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4600);
}

function friendly(error) {
  return error?.message || "Не удалось выполнить действие. Повтори попытку.";
}

async function accessCard(mutator) {
  try {
    return await db.access(mutator);
  } catch (error) {
    if (error.status === 423 || error.status === 503) {
      showUnlock(error.message);
      void db.lock().catch(() => {});
    }
    throw error;
  }
}

async function change(mutator) {
  state = await accessCard(mutator);
  channel?.postMessage("updated");
  render();
}

function action(label, name, data = "", style = "") {
  return `<button type="button" class="button ${style}" data-action="${name}" data-value="${esc(data)}">${esc(label)}</button>`;
}

function heading(title, note = "", controls = "") {
  return `<header class="page-heading"><div><h1>${esc(title)}</h1>${note ? `<p>${esc(note)}</p>` : ""}</div>${controls}</header>`;
}

function section(title, content, link = "") {
  return `<section class="section"><div class="section-head"><h2>${esc(title)}</h2>${link}</div>${content}</section>`;
}

function link(text, path, style = "text-link") {
  return `<a class="${style}" href="#${esc(path)}">${esc(text)}</a>`;
}

const outline = (text, path) => link(text, path, "button outline-button");

function back(path) {
  return `<div class="bottom-actions">${outline("Назад", path)}</div>`;
}

function searchActions(addButton) {
  return `<div class="page-actions">
    <button type="button" class="button outline-button search-toggle" data-action="search-toggle" aria-expanded="${sectionSearchOpen}"${sectionSearchOpen ? ' aria-controls="section-search"' : ""}>Поиск</button>${addButton}</div>`;
}

function sectionSearch(placeholder) {
  return sectionSearchOpen ? `<label class="search section-search"><span class="glyph search-glyph" aria-hidden="true"></span>
    <input id="section-search" type="search" value="${esc(sectionQuery)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}">
  </label>` : "";
}

function matchesSearch(term, values) {
  const normalize = value => String(value ?? "").toLocaleLowerCase("ru").replace(/ё/g, "е");
  return normalize(term).trim().split(/\s+/).every(word => values.some(value => normalize(value).includes(word)));
}

function list(items, emptyText) {
  return `<div class="panel">${items.length ? `<ul class="list">${items.join("")}</ul>` : `<p class="empty">${esc(emptyText)}</p>`}</div>`;
}

function meta(...parts) {
  return `<div class="metadata">${parts.filter(Boolean).map(esc).join(" · ")}</div>`;
}

function tag(label, style = "") {
  return `<span class="tag ${style}">${esc(label)}</span>`;
}

function listItem({ leading = "", title, path = "", metadata = "", notes = "", actions = "" }) {
  const titleMarkup = path ? `<a class="item-title" href="#${esc(path)}">${esc(title)}</a>` : `<span class="item-title">${esc(title)}</span>`;
  return `<li class="item">${leading}<div class="item-body">${titleMarkup}${metadata}${notes ? `<p class="metadata">${esc(notes)}</p>` : ""}</div>${actions ? `<div class="item-actions">${actions}</div>` : ""}</li>`;
}

function dateTile(date) {
  if (!date) return "";
  const value = new Date(date + "T12:00:00");
  if (Number.isNaN(value.valueOf())) return "";
  const month = value.toLocaleDateString("ru-RU", { month: "short" }).replace(".", "");
  return `<span class="date-tile" aria-hidden="true"><strong>${value.getDate()}</strong>${esc(month)}</span>`;
}

function avatar(name) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => [...part][0]).join("").toUpperCase();
  return `<span class="avatar" aria-hidden="true">${esc(initials)}</span>`;
}

function doctorName(id) {
  return doctorRole(itemById("doctors", id));
}

function visitRow(record, preview = false) {
  return listItem({
    leading: dateTile(record.date), title: record.title, path: "visits/" + record.id,
    metadata: meta(dateText(record.date), doctorName(record.doctor), record.doctorFullName, record.clinic),
    notes: preview ? "" : record.notes,
  });
}

function documentIcon(category) {
  return `<span class="tile-icon ${db.categories[category].color}" aria-hidden="true"><span class="folder-shape"></span></span>`;
}

function documentRow(record, returnPath = "") {
  const fileActions = record.file
    ? action("Открыть файл", "open-file", record.id)
    : "";
  return listItem({
    leading: documentIcon(record.category), title: record.title, path: documentPath(record.id, returnPath),
    metadata: meta(dateText(record.date), db.categories[record.category].title, doctorName(record.doctor || itemById("visits", record.visit)?.doctor), record.doctorFullName, record.clinic),
    actions: fileActions + (record.category === "tests" ? action("Напомнить о повторной сдаче", "repeat", record.id) : ""),
  });
}

function reminderRow(record, preview = false, returnTo = "") {
  const done = record.status === "done";
  const late = !done && record.date && record.date < db.dateOffset();
  return listItem({
    leading: dateTile(record.date), title: record.title, path: "reminder/" + record.id + (returnTo ? "/" + returnTo : ""),
    metadata: meta(dateText(record.date) || "Без даты", doctorName(record.doctor))
      + (done ? tag("Выполнено", "done") : late ? tag("Срок прошёл", "late") : ""),
    actions: preview ? "" : action(done ? "Вернуть" : "Выполнено", "toggle", record.id),
  });
}

function home() {
  const today = db.dateOffset();
  const pending = openFirst(state.reminders.filter(record => record.status === "open"));
  const group = (label, kind) => {
    const items = pending.filter(record => reminderKind(record) === kind);
    const upcoming = items.filter(record => record.date && record.date >= today).slice(0, 2);
    return `<section class="agenda-group"><h2>Предстоящие <em>${esc(label)}</em></h2>${upcoming.length
      ? `<ul class="agenda-list">${upcoming.map(item => `<li><a href="#reminder/${esc(item.id)}/home"><span>${esc(item.title)}</span><time datetime="${esc(item.date)}">${esc(dateText(item.date))}</time></a></li>`).join("")}</ul>`
      : '<p class="metadata">Пока ничего не запланировано.</p>'}
      ${items.length > upcoming.length ? `<p class="agenda-more">${link("Смотреть все в отдельной вкладке", "reminders/" + kind)}</p>` : ""}</section>`;
  };
  return `<div class="home-stack"><div class="agenda">${group("анализы", "test")}
    ${group("приёмы", "visit")}</div>
    <div class="home-links">${action("Добавить", "add-record", "", "outline-button")}${outline("Краткая выписка", "summary")}</div></div>`;
}

function reminderKind(record) {
  return record.type || (itemById("documents", record.source)?.category === "tests" ? "test" : record.doctor ? "visit" : "other");
}

function doctors() {
  const rows = state.doctors.filter(record => !sectionQuery.trim() || matchesSearch(sectionQuery, [doctorHeading(record),
    ...state.visits.filter(visit => visit.doctor === record.id).map(visit => visit.doctorFullName)]));
  return heading("Врачи", "", searchActions(action("Добавить врача", "new", "doctors", "primary")))
    + sectionSearch("Найти врача…")
    + list(rows.map(record => listItem({
      leading: avatar(doctorRole(record)), title: doctorHeading(record), path: "doctors/" + record.id,
      actions: `<button type="button" class="button outline-button" data-action="pin-doctor" data-value="${esc(record.id)}" aria-pressed="${record.pinned === true}">${record.pinned ? "Открепить" : "Закрепить"}</button>`,
    })), sectionQuery.trim() ? "По этому запросу врачи не найдены." : "Список врачей пока пуст.");
}

function doctorPage(record) {
  const title = doctorHeading(record);
  const prefix = title.match(/^врач(?:[\s–—-]+|$)/i)?.[0] ?? "";
  const info = [["Основной диагноз", record.diagnosis], ["Препараты", record.medicines], ["Операции", record.operations]]
    .filter(([, value]) => value).map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("");
  return `<section class="doctor-profile" aria-labelledby="doctor-title">
    <h1 id="doctor-title">${esc(prefix)}<em>${esc(title.slice(prefix.length))}</em></h1>
    <div class="page-actions doctor-actions">${action("Редактировать", "edit", "doctors/" + record.id)}${outline("Краткая выписка", "summary/" + record.id)}</div>
    <dl class="doctor-info">${info}</dl>`
    + detailNote(record.notes)
    + `<nav class="doctor-links" aria-label="Разделы карточки врача">${outline("История приёмов", "history/" + record.id)}
      ${outline("Исследования", "doctor-docs/" + record.id + "/exams")}
      ${outline("Анализы", "doctor-docs/" + record.id + "/tests")}</nav></section>` + back("doctors");
}

function doctorHistory(record) {
  const visits = sorted(state.visits.filter(visit => visit.doctor === record.id));
  return heading("История приёмов", doctorHeading(record), `<div class="page-actions">
    ${action("Напомнить о повторном приёме", "plan-visit", record.id)}
    ${action("Добавить приём", "new", "visits/doctor/" + record.id, "primary")}</div>`)
    + list(visits.map(visit => visitRow(visit, true)), "Связанных приёмов пока нет.")
    + back("doctors/" + record.id);
}

function doctorDocuments(record) {
  const category = route.extra === "tests" ? "tests" : "exams";
  return documentList(category, record.id);
}

function visitPage(record) {
  const docs = sorted(state.documents.filter(doc => doc.visit === record.id));
  const doctor = itemById("doctors", record.doctor);
  const context = [dateText(record.date), doctor ? doctorHeading(doctor) : "", record.doctorFullName, record.clinic].filter(Boolean).join(" · ");
  return heading(record.title, context, action("Редактировать", "edit", "visits/" + record.id))
    + (record.notes ? section("Краткая выжимка", detailNote(record.notes)) : "")
    + section("Документы приёма", list(docs.map(doc => documentRow(doc, "visits/" + record.id)), "К приёму пока ничего не прикреплено."), action("Прикрепить документ", "new", "documents/visit/" + record.id + "/reports"))
    + back(doctor ? "history/" + doctor.id : "visits");
}

function documentPath(id, origin) {
  return "document/" + id + (origin ? "/" + encodeURIComponent(origin) : "");
}

function documentBack(record) {
  let origin = "";
  try { origin = decodeURIComponent(route.extra || ""); } catch { /* An invalid URL has no parent route. */ }
  if (/^(documents\/(exams|tests|vaccines)|doctor-docs\/[\w-]+\/(exams|tests)|visits\/[\w-]+)$/.test(origin)) return origin;
  if (itemById("visits", record.visit)) return "visits/" + record.visit;
  return ["exams", "tests", "vaccines"].includes(record.category) ? "documents/" + record.category : "home";
}

function documentList(category, doctorId = "") {
  const documents = sorted(state.documents.filter(doc => doc.category === category
    && (!doctorId || [doc.doctor, itemById("visits", doc.visit)?.doctor].includes(doctorId))));
  const term = sectionQuery.trim();
  const matched = term ? documents.filter(doc => matchesSearch(term, [doc.title, doc.date, dateText(doc.date), doc.filename, doc.notes, doc.doctorFullName, doc.clinic])) : documents;
  const addLabels = { tests: "Добавить анализ", exams: "Добавить исследование", vaccines: "Добавить прививку" };
  const add = doctorId ? "documents/doctor/" + doctorId + "/" + category : "documents/category/" + category;
  const title = category === "exams" ? "Исследования" : db.categories[category].title;
  const origin = doctorId ? "doctor-docs/" + doctorId + "/" + category : "documents/" + category;
  return heading(title, doctorId ? doctorHeading(itemById("doctors", doctorId)) : "", searchActions(action(addLabels[category], "new", add, "primary")))
    + sectionSearch("Найти в разделе…")
    + list(matched.map(doc => documentRow(doc, origin)), term ? "По этому запросу ничего не найдено." : "Здесь пока нет записей.")
    + back(doctorId ? "doctors/" + doctorId : "home");
}

function documentPage(record) {
  const doctor = itemById("doctors", record.doctor);
  const visit = itemById("visits", record.visit);
  return heading(record.title, dateText(record.date), action("Редактировать", "edit", "documents/" + record.id))
    + `<div class="panel backup-card">
      <h2>Реквизиты документа</h2>
      ${doctor ? `<p>Врач · ${link(doctorRole(doctor), "doctors/" + doctor.id)}</p>` : ""}
      ${visit ? `<p>Приём · ${link(visit.title, "visits/" + visit.id)}</p>` : ""}
      ${record.category === "exams" && (record.doctorFullName || record.clinic) ? `<p>${[record.doctorFullName, record.clinic].filter(Boolean).map(esc).join(" · ")}</p>` : ""}
      ${record.category !== "exams" && record.origin ? `<p>Источник · ${esc(record.origin)}</p>` : ""}
      <p class="metadata">${record.file ? esc(record.filename || "Вложение") : "Файл не прикреплён."}</p>
      <div class="page-actions">${record.file ? action("Открыть файл", "open-file", record.id) + action("Скачать вложение", "file", record.id) : ""}
      ${record.category === "tests" ? action("Напомнить о повторной сдаче", "repeat", record.id, "primary") : ""}</div>
    </div>`
    + (record.notes ? section("Заметка", detailNote(record.notes)) : "")
    + (!["tests", "exams", "vaccines"].includes(record.category) ? section("Последующие дела", list(state.reminders.filter(reminder => reminder.source === record.id).map(row => reminderRow(row)), "Напоминаний по документу пока нет."), action("Добавить напоминание", "new", "reminders/source/" + record.id)) : "")
    + back(documentBack(record));
}

function reminderPage(record) {
  const doctor = itemById("doctors", record.doctor);
  const source = itemById("documents", record.source);
  const origin = route.extra === "home" ? "home" : "reminders" + (["test", "visit"].includes(route.extra) ? "/" + route.extra : "");
  const date = dateText(record.date) || "Срок предстоит уточнить";
  return heading(record.title, "Напоминание · " + date, action("Редактировать", "edit", "reminders/" + record.id))
    + `<div class="panel backup-card">
      ${record.status === "done" ? tag("Выполнено", "done") : record.date && record.date < db.dateOffset() ? tag("Срок прошёл", "late") : tag("Открыто")}
      ${doctor ? `<p>Врач · ${link(doctorRole(doctor), "doctors/" + doctor.id)}</p>` : ""}
      ${source ? `<p>Источник · ${link(source.title, "document/" + source.id)}</p>` : ""}
      <div class="form-buttons">${action(record.status === "done" ? "Вернуть в открытые" : "Отметить выполненным", "toggle", record.id)}
      ${record.date && record.status === "open" ? action("В календарь (.ics)", "calendar", record.id, "primary") : ""}</div>
      ${record.date && record.status === "open" ? '<p class="metadata">Импортируй скачанный файл в свой календарь. Название события — «Личное напоминание».</p>' : ""}
    </div>` + (record.notes ? section("Заметка", detailNote(record.notes)) : "") + back(origin);
}

function remindersPage(kind) {
  const records = openFirst(state.reminders.filter(record => !kind || reminderKind(record) === kind));
  const open = records.filter(record => record.status === "open");
  const today = db.dateOffset();
  const overdue = open.filter(record => record.date && record.date < today);
  const title = kind === "test" ? "Напоминания об анализах" : kind === "visit" ? "Напоминания о приёмах" : "Напоминания";
  return heading(title, "", action("Добавить напоминание", "new", "reminders/type/" + (kind || "other"), "primary"))
    + section("Запланировано", list(open.filter(record => record.date >= today).map(row => reminderRow(row, false, kind)), "Запланированных напоминаний нет."))
    + (overdue.length ? section("Срок прошёл", list(overdue.map(row => reminderRow(row, false, kind)), "")) : "")
    + section("Без даты", list(open.filter(record => !record.date).map(row => reminderRow(row, false, kind)), "Напоминаний без даты нет."))
    + section("Выполнено", list(records.filter(record => record.status === "done").map(row => reminderRow(row, false, kind)), "Выполненных напоминаний пока нет."))
    + back("home");
}

function backupPage() {
  return heading("Резервная копия", "Сохрани записи и вложения отдельно от рабочей базы.")
    + `<div class="panel backup-card"><h2>Сохранить копию</h2><p class="subtle">Копия защищена паролем и включает вложения. Пароль понадобится для восстановления.</p>${action("Скачать копию", "backup-save", "", "primary")}</div>
       <div class="panel backup-card"><h2>Восстановить или перенести</h2><p class="subtle">Файл можно открыть на другом устройстве. После подтверждения копия заменит записи и вложения карты в рабочей базе.</p>${action("Открыть копию", "backup-load")}</div>
       <div class="panel backup-card"><h2>Рабочая база</h2><p class="subtle">Записи и вложения хранятся в локальной зашифрованной базе SQLCipher.</p>${action("Заблокировать базу", "lock-card")}</div>` + back("summary");
}

function summaryPage(doctor) {
  const source = doctor ? [doctor] : state.doctors;
  const join = field => [...new Set(source.map(record => record[field]?.trim()).filter(Boolean))].join("\n");
  const doctorVisits = doctor ? sorted(state.visits.filter(visit => visit.doctor === doctor.id)) : [];
  const doctorExams = doctor ? sorted(state.documents.filter(doc => doc.category === "exams"
    && [doc.doctor, itemById("visits", doc.visit)?.doctor].includes(doctor.id))) : [];
  const latest = [
    ...doctorVisits.slice(0, 3).map(visit => [dateText(visit.date), visit.title, visit.notes].filter(Boolean).join(" · ")),
    ...doctorExams.slice(0, 3).map(doc => [dateText(doc.date), doc.title].filter(Boolean).join(" · ")),
  ].join("\n");
  const rows = doctor
    ? [["Диагнозы", join("diagnosis")], ["Препараты", join("medicines")], ["Операции", join("operations")], ["Приёмы и исследования", latest]]
    : [["Аллергии", state.profile?.allergies], ["Текущие препараты", join("medicines")], ["Значимые диагнозы", join("diagnosis")], ["Операции", join("operations")], ["Контакт близкого", state.profile?.contact]];
  return heading(doctor ? "Выписка для нового врача" : "Экстренная карточка", doctor ? doctorHeading(doctor) : "Краткая выписка по всей карте",
    `<div class="page-actions">${doctor ? "" : action("Редактировать данные", "profile")}${action("Сохранить PDF", "print", "", "primary")}</div>`)
    + `<div class="summary-grid"><div class="summary-controls"><h2>Что включить</h2>
      ${rows.map(([label], i) => `<label><input type="checkbox" data-summary-row="${i}" checked>${esc(label)}</label>`).join("")}</div>
      <article class="panel summary-paper">
        ${rows.map(([label, value], i) => `<section id="summary-row-${i}"><h2>${esc(label)}</h2><p>${esc(value || "Не указано")}</p></section>`).join("")}
        <p class="metadata">Подготовлено ${esc(dateText(db.dateOffset()))}</p>
      </article></div>`
    + `<div class="bottom-actions">${outline("Назад", doctor ? "doctors/" + doctor.id : "home")}${doctor ? "" : outline("Резервная копия", "backup")}</div>`;
}

function profileForm() {
  const current = state.profile ?? {};
  openModal("Экстренная карточка", `<form id="profile-form" class="form">
    <label class="field">Аллергии и реакции<textarea name="allergies" maxlength="16000">${esc(current.allergies)}</textarea></label>
    <label class="field">Контакт близкого<input name="contact" maxlength="220" value="${esc(current.contact)}"></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-buttons"><button class="button primary" type="submit">Сохранить</button>${action("Отмена", "close")}</div></form>`);
  $("#profile-form").addEventListener("submit", event => {
    event.preventDefault();
    runForm(event.currentTarget, async form => {
      const data = new FormData(form);
      await change(card => {
        card.profile = { allergies: data.get("allergies").trim(), contact: data.get("contact").trim() };
        return card;
      });
      dialog.close();
      notify("Карточка обновлена.");
    });
  });
}

function detailNote(text) {
  return text ? `<div class="panel detail-note">${esc(text)}</div>` : "";
}

function results(term) {
  if (/запланир|предстоит|ближайш/iu.test(term)) {
    const pending = openFirst(state.reminders.filter(row => row.status === "open"));
    return heading("Ближайшие события", "По твоим записям")
      + list(pending.map(row => reminderRow(row, true)), "Пока ничего не запланировано.")
      + back("home");
  }
  const matches = values => matchesSearch(term, values);
  const matched = [
    ["Врачи", state.doctors.filter(row => matches([doctorRole(row), row.notes])),
      row => listItem({ title: doctorHeading(row), path: "doctors/" + row.id })],
    ["Приёмы", sorted(state.visits.filter(row => matches([row.title, row.date, dateText(row.date), row.notes, doctorName(row.doctor), row.doctorFullName, row.clinic]))), row => visitRow(row, true)],
    ["Документы", sorted(state.documents.filter(row => matches([row.title, row.date, row.notes, row.filename, db.categories[row.category].title, doctorName(row.doctor || itemById("visits", row.visit)?.doctor)]))), documentRow],
    ["Напоминания", openFirst(state.reminders.filter(row => matches([row.title, row.date, row.notes, doctorName(row.doctor)]))), row => reminderRow(row, true)],
  ];
  const groups = matched.filter(([, items]) => items.length);
  return heading("Результаты поиска", "Запрос «" + term + "»")
    + (groups.length ? groups.map(([title, items, row]) => section(title, list(items.map(item => row(item)), ""))).join("") : list([], "По этому запросу ничего не найдено."));
}

function render() {
  if (!state) return;
  const focused = document.activeElement?.id === "section-search";
  const caret = focused ? document.activeElement.selectionStart : null;
  const [page, id = "", extra = ""] = location.hash.slice(1).split("/");
  const resolvedPage = page === "documents" && !["exams", "tests", "vaccines"].includes(id) ? "home" : page;
  route = { page: pagesAvailable.has(resolvedPage) ? resolvedPage : "home", id, extra };
  const doctorRoute = ["doctors", "history", "doctor-docs"].includes(route.page) || (route.page === "summary" && id);
  const docCategory = route.page === "document" ? itemById("documents", id)?.category : id;
  const navPage = doctorRoute ? "doctors" : ["documents", "document"].includes(route.page)
    ? "documents/" + docCategory : route.page === "reminder" || route.page === "reminders" ? "home" : route.page;
  const pinned = state.doctors.filter(doctor => doctor.pinned === true);
  $("#nav").innerHTML = navigation.map(([path, label, icon]) =>
    `<a class="nav-item" href="#${path}" aria-label="${label}" ${path === navPage ? 'aria-current="page"' : ""}><span class="nav-icon icon-${icon}" aria-hidden="true"></span><span class="nav-label">${label}</span></a>
      ${path === "doctors" && pinned.length ? `<ul class="doctor-subnav">${pinned.map(doc => `<li><a href="#doctors/${esc(doc.id)}" ${doc.id === id ? 'aria-current="page"' : ""}>${esc(doctorRole(doc))}</a></li>`).join("")}</ul>` : ""}`).join("");
  document.body.dataset.view = route.page;
  const homePage = route.page === "home";
  $("#home-title").hidden = !homePage;
  $(".topbar").hidden = !homePage;
  const record = (kind, fn) => {
    const value = itemById(kind, route.id);
    return value ? fn(value) : heading("Запись не найдена") + back(kind === "documents" ? "home" : kind);
  };
  const pages = {
    home,
    doctors: () => route.id ? record("doctors", doctorPage) : doctors(),
    visits: () => route.id ? record("visits", visitPage) : heading("История приёмов", "", action("Добавить приём", "new", "visits", "primary"))
      + list(sorted(state.visits).map(visit => visitRow(visit)), "Добавленных приёмов пока нет.") + back("doctors"),
    history: () => record("doctors", doctorHistory),
    "doctor-docs": () => record("doctors", doctorDocuments),
    documents: () => documentList(id),
    document: () => record("documents", documentPage),
    reminders: () => remindersPage(["test", "visit"].includes(id) ? id : ""),
    reminder: () => record("reminders", reminderPage),
    summary: () => id ? record("doctors", summaryPage) : summaryPage(),
    backup: backupPage,
  };
  const term = homeSearch.value.trim();
  view.innerHTML = term && homePage ? results(term) : pages[route.page]();
  if (focused && sectionSearchOpen) {
    const active = $("#section-search");
    active?.focus({ preventScroll: true });
    if (active && caret !== null) active.setSelectionRange(caret, caret);
  }
}

function openModal(title, body) {
  $("#modal-title").textContent = title;
  modalBody.innerHTML = body;
  if (!dialog.open) dialog.showModal();
  modalBody.querySelector("input, select, textarea, button")?.focus();
}

function option(value, label, selected) {
  return `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(label)}</option>`;
}

function fields(record) {
  const values = record ?? {};
  const field = (name, label, type = "text", required = false) => `<label class="field">${label}<input name="${name}" type="${type}" value="${esc(values[name] ?? "")}" ${type === "text" ? 'maxlength="220"' : 'min="1900-01-01" max="9999-12-31"'} ${required ? "required" : ""}></label>`;
  const select = (name, label, entries, blank = "Без привязки") => `<label class="field">${label}<select name="${name}">${blank ? option("", blank, values[name]) : ""}${entries.map(([key, text]) => option(key, text, values[name])).join("")}</select></label>`;
  const textarea = (name, label) => `<label class="field">${label}<textarea name="${name}" maxlength="16000">${esc(values[name] ?? "")}</textarea></label>`;
  const notes = () => textarea("notes", "Заметка");
  const doctor = () => select("doctor", "Врач", state.doctors.map(row => [row.id, doctorHeading(row)]));
  return { field, select, notes, textarea, doctor };
}

function editForm(kind, id, preset = {}) {
  const record = id ? itemById(kind, id) : null;
  if (id && !record) throw new Error("Запись больше недоступна.");
  const values = record
    ? { ...record, ...(kind === "doctors" ? { title: doctorRole(record) } : {}),
      ...(kind === "reminders" ? { type: reminderKind(record) } : {}) }
    : { category: "tests", type: "other", ...preset };
  const { field, select, notes, textarea, doctor } = fields(values);
  const layouts = {
    doctors: () => field("title", "Специальность", "text", true)
      + textarea("diagnosis", "Основной диагноз") + textarea("medicines", "Препараты") + textarea("operations", "Операции") + notes(),
    visits: () => field("title", "Название приёма", "text", true) + field("date", "Дата", "date", true) + doctor()
      + field("doctorFullName", "ФИО врача") + field("clinic", "Место приёма / клиника") + textarea("notes", "Краткая выжимка"),
    documents: () => field("title", "Название документа", "text", true)
      + select("category", "Папка", Object.entries(db.categories).map(([key, category]) => [key, category.title]), "")
      + field("date", "Дата", "date") + doctor()
      + `<div class="form" data-exam-fields>${field("doctorFullName", "ФИО врача")}${field("clinic", "Место исследования / клиника")}</div>
        <div data-document-origin>${field("origin", "Источник")}</div>`
      + select("visit", "Связанный приём", sorted(state.visits).map(row => [row.id, [row.title, dateText(row.date), doctorName(row.doctor)].filter(Boolean).join(" · ")]))
      + `<label class="field">Файл<input name="attachment" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.docx,.csv"><small>${record?.file ? "Текущий файл: " + esc(record.filename) + ". Новый файл заменит его." : "PDF, фото, DOCX или CSV, до 20 МБ."}</small></label>` + notes(),
    reminders: () => field("title", "О чём напомнить", "text", true) + select("type", "Тип", reminderTypes, "") + field("date", "Дата напоминания", "date") + doctor()
      + select("source", "Документ с рекомендацией", sorted(state.documents).map(row => [row.id, [row.title, dateText(row.date)].filter(Boolean).join(" · ")]))
      + notes(),
  };
  const creatingReminder = kind === "reminders" && !record;
  const title = creatingReminder && values.type === "visit" ? "Напоминание о повторном приёме"
    : creatingReminder && values.type === "test" ? "Напоминание о повторном анализе"
      : (record ? "Редактировать · " : "Добавить · ") + config[kind].single;
  openModal(title,
    `<form id="edit-form" class="form">${layouts[kind]()}
      <p class="form-error" role="alert" hidden></p>
      <div class="form-buttons"><button class="button primary" type="submit">${creatingReminder ? "Создать напоминание" : "Сохранить"}</button>${action("Отмена", "close")}
      ${record ? action("Удалить", "delete", kind + "/" + id, "danger") : ""}</div></form>`);
  const formElement = $("#edit-form");
  if (kind === "documents") {
    const category = formElement.elements.category;
    const examFields = formElement.querySelector("[data-exam-fields]");
    const origin = formElement.querySelector("[data-document-origin]");
    const updateFields = () => {
      const exam = category.value === "exams";
      examFields.hidden = !exam;
      origin.hidden = exam;
      for (const input of examFields.querySelectorAll("input")) input.disabled = !exam;
      origin.querySelector("input").disabled = exam;
    };
    category.addEventListener("change", updateFields);
    updateFields();
  }
  formElement.addEventListener("submit", event => {
    event.preventDefault();
    runForm(event.currentTarget, async form => {
      const data = Object.fromEntries(new FormData(form));
      const attachment = data.attachment;
      delete data.attachment;
      const patch = Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value.trim()]));
      if (!patch.title) throw new Error("Введи название записи.");
      if (kind === "doctors") patch.specialty = patch.title;
      if (attachment?.name && (!/\.(pdf|jpe?g|png|webp|heic|heif|docx|csv)$/i.test(attachment.name) || attachment.size > db.maxFile)) {
        throw new Error("Выбери PDF, фото, DOCX или CSV размером до 20 МБ.");
      }
      const newId = id || newRecordId();
      await change(current => {
        const previous = current[kind].find(entry => entry.id === id);
        if (id && !previous) throw new Error("Запись удалена в другой вкладке.");
        for (const [field, target] of [["doctor", "doctors"], ["visit", "visits"], ["source", "documents"]]) {
          if (patch[field] && !current[target].some(entry => entry.id === patch[field])) throw new Error("Связанная запись больше недоступна. Закрой форму и попробуй снова.");
        }
        const updated = { ...previous, ...patch, id: newId };
        if (kind === "doctors") updated.clinic ??= "";
        if (kind === "documents") {
          updated.filename ??= "";
          if (attachment?.name) {
            updated.filename = attachment.name;
            updated.file = new Blob([attachment], { type: "application/octet-stream" });
          }
        }
        if (kind === "reminders") updated.status ??= "open";
        current[kind] = [...current[kind].filter(entry => entry.id !== newId), updated];
        return current;
      });
      let path = ({ documents: "document", reminders: "reminder" }[kind] || kind) + "/" + newId;
      if (kind === "documents") {
        const origin = route.page === "document" && id && record ? documentBack(record)
          : route.page === "doctor-docs" ? "doctor-docs/" + route.id + "/" + route.extra
            : ["documents", "visits"].includes(route.page) && route.id ? route.page + "/" + route.id : "";
        path = documentPath(newId, origin);
      }
      if (kind === "reminders" && route.page === "reminder" && route.extra) path += "/" + route.extra;
      if (kind === "reminders" && route.page === "reminders" && route.id) path += "/" + route.id;
      if (creatingReminder && route.page === "history" && patch.type === "visit") path += "/visit";
      dialog.close();
      resetSearch();
      location.hash = path;
      render();
      notify(creatingReminder ? "Напоминание создано." : "Запись сохранена.");
    });
  });
}

async function runForm(form, fn) {
  const submit = form.querySelector('button[type="submit"]');
  const error = form.querySelector(".form-error");
  submit.disabled = true;
  error.hidden = true;
  try {
    await fn(form);
  } catch (failure) {
    error.textContent = friendly(failure);
    error.hidden = false;
  } finally {
    submit.disabled = false;
  }
}

function download(contents, name, mime) {
  const blob = contents instanceof Blob ? contents : new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function openFile(id) {
  const record = itemById("documents", id);
  if (!record?.file) return;
  const mime = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" }[record.filename?.split(".").pop().toLowerCase()];
  if (!mime) {
    download(record.file, record.filename || "dokument");
    return;
  }
  const address = URL.createObjectURL(new Blob([record.file], { type: mime }));
  window.open(address, "_blank", "noopener,noreferrer");
  setTimeout(() => URL.revokeObjectURL(address), 120000);
}

function monthOffset(date, months) {
  if (!date) return "";
  const [year, month, day] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

function repeatForm(id) {
  const source = itemById("documents", id);
  if (!source || source.category !== "tests") throw new Error("Анализ больше недоступен.");
  openModal("Напоминание о повторном анализе", `<form id="repeat-form" class="form"><p>${esc(source.title)}</p>
    <label class="field">Дата последней сдачи<input name="base" type="date" min="1900-01-01" max="2099-12-31" value="${esc(source.date)}" required></label>
    <label class="field">Интервал<select name="months"><option value="6">6 месяцев</option><option value="12">1 год</option><option value="24">2 года</option><option value="">Выбрать дату</option></select></label>
    <label class="field">Дата повторной сдачи<input name="date" type="date" min="1900-01-01" max="2199-12-31" value="${esc(monthOffset(source.date, 6))}" required></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-buttons"><button class="button primary" type="submit">Создать напоминание</button>${action("Отмена", "close")}</div></form>`);
  const form = $("#repeat-form");
  const { base, months, date } = form.elements;
  const updateDate = () => {
    if (months.value) date.value = monthOffset(base.value, Number(months.value));
  };
  base.addEventListener("change", updateDate);
  months.addEventListener("change", updateDate);
  date.addEventListener("input", () => { months.value = ""; });
  form.addEventListener("submit", event => {
    event.preventDefault();
    runForm(form, async () => {
      if (date.value < base.value) throw new Error("Дата повтора должна быть не раньше последней сдачи.");
      const newId = newRecordId();
      await change(card => {
        const document = card.documents.find(entry => entry.id === id);
        if (document?.category !== "tests") throw new Error("Анализ больше недоступен.");
        const doctor = document.doctor || card.visits.find(visit => visit.id === document.visit)?.doctor || "";
        card.reminders.push({ id: newId, title: document.title, date: date.value, doctor, source: id, notes: "", status: "open", type: "test" });
        return card;
      });
      dialog.close();
      location.hash = "reminder/" + newId + "/test";
      notify("Напоминание создано.");
    });
  });
}

function calendar(record) {
  if (!record?.date || record.status === "done") throw new Error("У напоминания нет действующей даты.");
  const day = record.date.replaceAll("-", "");
  const stamp = new Date().toISOString().replaceAll(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const content = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Health Card//Calendar Export//RU", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:" + record.id + "@health-card", "DTSTAMP:" + stamp, "DTSTART:" + day + "T090000", "DURATION:PT15M",
    "CLASS:PRIVATE", "SUMMARY:Личное напоминание", "BEGIN:VALARM", "TRIGGER:-PT1H",
    "ACTION:DISPLAY", "DESCRIPTION:Личное напоминание", "END:VALARM", "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
  download(content, "napominanie-" + record.date + ".ics", "text/calendar;charset=utf-8");
}

function backupForm(restore) {
  openModal(restore ? "Открыть резервную копию" : "Сохранить резервную копию",
    `<form id="backup-form" class="form">
      ${restore ? '<label class="field">Файл копии<input name="file" type="file" accept=".healthcard" required></label>' : ""}
      <label class="field">Пароль копии<input name="password" type="password" ${restore ? 'autocomplete="current-password"' : 'autocomplete="new-password" minlength="12"'} required></label>
      ${restore ? "" : '<p class="subtle">От 12 символов. Сохрани пароль отдельно от копии.</p>'}
      <p class="form-error" role="alert" hidden></p>
      <div class="form-buttons"><button class="button primary" type="submit">${restore ? "Проверить копию" : "Скачать"}</button>${action("Отмена", "close")}</div>
    </form>`);
  $("#backup-form").addEventListener("submit", event => {
    event.preventDefault();
    runForm(event.currentTarget, async form => {
      const data = new FormData(form);
      if (restore) {
        const restored = await db.unpackBackup(data.get("file"), data.get("password"));
        if (!window.confirm("Копия заменит все записи и вложения карты в рабочей базе. Продолжить?")) return;
        await change(() => restored);
        notify("Карта восстановлена.");
      } else {
        const current = await accessCard();
        const contents = await db.makeBackup(current, data.get("password"));
        download(contents, "karta-zdorovya-" + db.dateOffset() + ".healthcard", "application/octet-stream");
        notify("Резервная копия подготовлена.");
      }
      dialog.close();
    });
  });
}

async function remove(kind, id) {
  if (!window.confirm("Удалить эту запись? Связанные записи останутся в карте.")) return;
  const removed = itemById(kind, id);
  const parent = kind === "documents" && removed ? documentBack(removed)
    : kind === "visits" && removed?.doctor ? "history/" + removed.doctor : kind;
  await change(current => {
    current[kind] = current[kind].filter(record => record.id !== id);
    if (kind === "doctors") {
      for (const type of ["visits", "documents", "reminders"]) {
        for (const row of current[type]) if (row.doctor === id) row.doctor = "";
      }
    }
    if (kind === "visits") for (const row of current.documents) if (row.visit === id) row.visit = "";
    if (kind === "documents") for (const row of current.reminders) if (row.source === id) row.source = "";
    return current;
  });
  const deletedDetail = route.id === id;
  dialog.close();
  if (deletedDetail) location.hash = parent;
  notify("Запись удалена.");
}

const actions = {
  close: () => dialog.close(),
  "add-record": () => {
    const options = [["Врач", "doctors"], ["Приём", "visits"], ["Исследование", "documents/category/exams"],
      ["Анализ", "documents/category/tests"], ["Прививка", "documents/category/vaccines"], ["Напоминание", "reminders"]];
    openModal("Что добавить?", `<div class="pick-grid">${options.map(([label, path]) => action(label, "new", path)).join("")}</div>`);
  },
  new: value => {
    const [kind, field, id, category] = value.split("/");
    const preset = field ? { [field]: id } : {};
    if (category) preset.category = category;
    editForm(kind, "", preset);
  },
  edit: value => editForm(...value.split("/")),
  delete: value => remove(...value.split("/")),
  toggle: id => change(current => {
    const record = current.reminders.find(row => row.id === id);
    if (record) record.status = record.status === "done" ? "open" : "done";
    return current;
  }),
  file: id => {
    const record = itemById("documents", id);
    if (record?.file) download(record.file, record.filename || "dokument");
  },
  "open-file": openFile,
  repeat: repeatForm,
  "plan-visit": id => editForm("reminders", "", { type: "visit", doctor: id, title: doctorName(id) }),
  "pin-doctor": id => change(current => {
    const record = current.doctors.find(doctor => doctor.id === id);
    if (record) record.pinned = !record.pinned;
    return current;
  }),
  profile: profileForm,
  print: () => window.print(),
  "search-toggle": () => {
    sectionSearchOpen = !sectionSearchOpen;
    if (!sectionSearchOpen) sectionQuery = "";
    render();
    $(sectionSearchOpen ? "#section-search" : ".search-toggle")?.focus();
  },
  calendar: id => calendar(itemById("reminders", id)),
  "backup-save": () => backupForm(false),
  "backup-load": () => backupForm(true),
  "lock-card": async () => {
    showUnlock();
    await db.lock();
  },
};

function resetSearch() {
  homeSearch.value = "";
  sectionQuery = "";
  sectionSearchOpen = false;
}

document.addEventListener("click", async event => {
  const internalLink = event.target.closest('a[href^="#"]');
  if (internalLink?.hash === location.hash && (homeSearch.value || sectionSearchOpen)) {
    resetSearch();
    render();
  }
  const target = event.target.closest("[data-action]");
  if (!target || !state) return;
  try {
    await actions[target.dataset.action]?.(target.dataset.value);
  } catch (error) {
    const formError = dialog.open && modalBody.querySelector(".form-error");
    if (formError) {
      formError.textContent = friendly(error);
      formError.hidden = false;
    } else {
      notify(friendly(error));
    }
  }
});

$("#close").addEventListener("click", () => dialog.close());
function resetAmbient() {
  ambient.style.removeProperty("--ambient-x");
  ambient.style.removeProperty("--ambient-y");
}

window.addEventListener("pointermove", event => {
  if (event.pointerType !== "mouse" || motionPreference.matches) return;
  const x = (0.5 - event.clientX / window.innerWidth) * 24;
  const y = (0.5 - event.clientY / window.innerHeight) * 16;
  ambient.style.setProperty("--ambient-x", x.toFixed(2) + "%");
  ambient.style.setProperty("--ambient-y", y.toFixed(2) + "%");
}, { passive: true });
document.documentElement.addEventListener("pointerleave", resetAmbient);
window.addEventListener("blur", resetAmbient);
motionPreference.addEventListener("change", resetAmbient);
homeSearch.addEventListener("input", render);
view.addEventListener("input", event => {
  if (event.target.id !== "section-search" || event.isComposing) return;
  sectionQuery = event.target.value;
  render();
});
view.addEventListener("change", event => {
  const value = event.target.dataset.summaryRow;
  if (value !== undefined) $("#summary-row-" + value).hidden = !event.target.checked;
});
document.addEventListener("keydown", event => {
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !dialog.open && !event.target.matches("input, textarea, select, [contenteditable]")) {
    if (route.page === "home") {
      event.preventDefault();
      homeSearch.focus();
      return;
    }
    if (!$(".search-toggle")) return;
    event.preventDefault();
    if (!sectionSearchOpen) actions["search-toggle"]();
    else $("#section-search")?.focus();
  }
});
window.addEventListener("hashchange", () => {
  if (location.hash === "#content") {
    $("#content").focus();
    return;
  }
  resetSearch();
  render();
  $("#content").focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
channel?.addEventListener("message", async () => {
  if (!state) return;
  try {
    state = await accessCard();
    render();
  } catch (error) {
    notify(friendly(error));
  }
});

function showUnlock(reason = "") {
  state = undefined;
  if (dialog.open) dialog.close();
  resetSearch();
  $("#nav").replaceChildren();
  $("#home-title").hidden = true;
  $(".topbar").hidden = true;
  document.body.dataset.view = "unlock";
  view.innerHTML = heading("Разблокировать карту", "Введи пароль локальной базы SQLCipher.")
    + `<form id="unlock-form" class="form panel">
      <label class="field">Пароль базы<input name="password" type="password" autocomplete="off" required></label>
      <p class="form-error" role="alert" ${reason ? "" : "hidden"}>${esc(reason)}</p>
      <div class="form-buttons"><button class="button primary" type="submit">Разблокировать</button></div>
    </form>`;
  const form = $("#unlock-form");
  form.addEventListener("submit", event => {
    event.preventDefault();
    runForm(form, async () => {
      const input = form.elements.password;
      const password = input.value;
      input.value = "";
      state = await db.unlock(password);
      render();
    });
  });
}

if (location.protocol === "file:") {
  view.innerHTML = heading("Запусти локальный сервер", "Выполни node serve.mjs и открой адрес из терминала.");
} else {
  showUnlock();
  // Retire the older worker so returning visits use the server-backed card.
  navigator.serviceWorker?.getRegistration().then(registration => registration?.update()).catch(() => {});
}
