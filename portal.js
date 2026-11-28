"use strict";

const config = window.ZACHETKA_CONFIG;
const ready = /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(config?.url ?? "")
  && /^sb_publishable_[A-Za-z0-9_-]+$/.test(config?.publishableKey ?? "");
const alias = "@accounts.zachetka.example";
const storageKey = ready ? "zachetka.session:" + new URL(config.url).host : "";
const id = (name) => document.getElementById(name);
const roles = { admin: "Администратор", teacher: "Преподаватель", student: "Студент" };
const validLogin = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
let session = restoreSession();
let refreshRequest;
let profile;
let journalVersion = 0;
let selectedUser;
let selectedMark;

function restoreSession() {
  if (!ready) return null;
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey));
    return stored?.access_token && stored?.refresh_token && Number.isFinite(stored.expires_at) ? stored : null;
  } catch {
    return null;
  }
}

function storeSession(value) {
  session = value;
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Sign-in still works in this page if browser storage is unavailable.
  }
}

function report(message, error = false) {
  const feedback = id("feedback");
  feedback.textContent = message;
  feedback.dataset.error = error;
}

class ApiError extends Error {
  constructor(status, body) {
    super("Запрос не выполнен.");
    this.status = status;
    this.body = body;
  }
}

async function api(path, { method = "GET", body, token, prefer, query } = {}) {
  const url = new URL(path, config.url);
  if (query) url.search = new URLSearchParams(query);
  let response;
  try {
    response = await fetch(url, {
      method,
      cache: "no-store",
      headers: {
        apikey: config.publishableKey,
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Не удалось подключиться к серверу. Проверьте соединение и повторите попытку.");
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, result);
  return result;
}

function useAuthResponse(result) {
  const { access_token, refresh_token, expires_at, expires_in } = result;
  storeSession({ access_token, refresh_token, expires_at: expires_at ?? Date.now() / 1000 + expires_in });
}

async function sessionToken() {
  if (!session) throw new Error("Войдите в аккаунт.");
  if (session.expires_at > Date.now() / 1000 + 30) return session.access_token;
  if (!refreshRequest) {
    const previous = session;
    refreshRequest = api("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: previous.refresh_token },
    }).then((next) => {
      if (session !== previous) throw new Error("Войдите в аккаунт.");
      useAuthResponse(next);
      return session.access_token;
    }).catch((error) => {
      if (session === previous && error instanceof ApiError && error.status < 500) {
        showLogin();
        throw new Error("Сеанс завершён. Войдите снова.");
      }
      throw error;
    }).finally(() => { refreshRequest = null; });
  }
  return refreshRequest;
}

async function request(path, options) {
  const token = await sessionToken();
  try {
    return await api(path, { ...options, token });
  } catch (error) {
    if (error.status === 401 && session?.access_token === token) {
      showLogin();
      throw new Error("Сеанс завершён. Войдите снова.");
    }
    throw error;
  }
}

async function list(table, filters) {
  const rows = [];
  const limit = 200;
  for (let offset = 0; ; offset += limit) {
    const page = await request("/rest/v1/" + table, {
      query: { order: "id.asc", ...filters, limit, offset },
    });
    rows.push(...page);
    if (page.length < limit) return rows;
  }
}

function fields(form) {
  return Object.fromEntries(new FormData(form));
}

function messageFor(error) {
  if (!(error instanceof ApiError)) return error.message;
  if (error.body?.code === "23505") return "Такая запись уже существует.";
  if (error.body?.code === "weak_password" || error.body?.code === "same_password") {
    return "Укажите новый пароль, соответствующий требованиям безопасности.";
  }
  if (error.status === 403) return "У этого аккаунта нет доступа к действию.";
  return "Сервер не принял запрос. Проверьте данные и повторите попытку.";
}

function handleForm(formId, handler) {
  const form = id(formId);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (form.dataset.busy) return;
    const buttons = [...form.querySelectorAll("button[type=submit]")];
    const dialog = form.closest("dialog");
    const errorBox = dialog?.querySelector(".dialog-error");
    const values = fields(form);
    const intent = event.submitter?.value;
    if (errorBox) errorBox.textContent = "";
    form.dataset.busy = "true";
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await handler(values, intent);
    } catch (error) {
      const message = messageFor(error);
      if (dialog?.open && errorBox) errorBox.textContent = message;
      else report(message, true);
    } finally {
      delete form.dataset.busy;
      buttons.forEach((button) => { button.disabled = false; });
    }
  });
}

function showLogin() {
  storeSession(null);
  profile = null;
  journalVersion++;
  for (const editor of document.querySelectorAll("dialog[open]")) editor.close();
  for (const panel of ["admin-panel", "journal-panel", "password-panel", "sign-out"]) id(panel).hidden = true;
  for (const container of ["account-list", "assignments", "journal-list", "journal-picker"]) id(container).replaceChildren();
  for (const form of document.querySelectorAll(".portal-form")) form.reset();
  id("login-panel").hidden = false;
  id("heading").textContent = "Личный кабинет";
  id("who").textContent = "";
  report("");
}

async function openCabinet() {
  const viewer = await request("/auth/v1/user");
  const [account] = await list("zd_profiles", {
    id: "eq." + viewer.id, select: "id,full_name,role,group_id",
  });
  if (!account) {
    showLogin();
    throw new Error("Для этого аккаунта ещё не настроен доступ к дневнику.");
  }

  profile = account;
  id("heading").textContent = profile.role === "admin" ? "Панель администратора" : "Учебный журнал";
  id("who").textContent = profile.full_name + " · " + roles[profile.role];
  id("login-panel").hidden = true;
  id("sign-out").hidden = false;
  id("password-panel").hidden = false;
  if (profile.role === "admin") {
    id("admin-panel").hidden = false;
    await loadAdmin();
  } else {
    id("journal-panel").hidden = false;
    await loadJournals();
  }
}

function selectOptions(select, items, placeholder, label = (item) => item.name) {
  const previous = select.value;
  select.replaceChildren(new Option(placeholder, ""), ...items.map((item) => new Option(label(item), item.id)));
  if (items.some((item) => item.id === previous)) select.value = previous;
}

function emptyState(message) {
  const text = document.createElement("p");
  text.className = "empty-state";
  text.textContent = message;
  return text;
}

function tableWithHead(headers, cssClass) {
  const table = document.createElement("table");
  table.className = cssClass;
  const header = table.createTHead().insertRow();
  for (const text of headers) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = text;
    header.append(th);
  }
  return { table, body: table.createTBody() };
}

function rowName(row, value) {
  const header = document.createElement("th");
  header.scope = "row";
  header.textContent = value;
  row.append(header);
}

async function loadAdmin() {
  const account = profile;
  const [groups, subjects, users, journals] = await Promise.all([
    list("zd_groups", { order: "name.asc,id.asc" }),
    list("zd_subjects", { order: "name.asc,id.asc" }),
    list("zd_profiles", { order: "full_name.asc,id.asc" }),
    list("zd_journals"),
  ]);
  if (account !== profile) return;
  const names = (rows, field) => new Map(rows.map((row) => [row.id, row[field]]));
  const groupNames = names(groups, "name");
  const subjectNames = names(subjects, "name");
  const userNames = names(users, "full_name");
  const accountForm = id("account-form");
  const assignment = id("assignment-form");
  selectOptions(accountForm.elements.groupId, groups, "Выберите группу");
  selectOptions(assignment.elements.groupId, groups, "Выберите группу");
  selectOptions(assignment.elements.subjectId, subjects, "Выберите дисциплину");
  selectOptions(assignment.elements.teacherId, users.filter((user) => user.role === "teacher"), "Выберите преподавателя", (user) => user.full_name);
  const labels = journals.map((journal) => [groupNames.get(journal.group_id), subjectNames.get(journal.subject_id),
    userNames.get(journal.teacher_id)].join(" · "));
  id("assignments").replaceChildren(...labels.map((label) => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));

  const { table, body } = tableWithHead(["Пользователь", "Роль", "Группа", "Логин", "Действие"], "account-table");
  for (const user of users) {
    const row = body.insertRow();
    rowName(row, user.full_name);
    for (const value of [roles[user.role], groupNames.get(user.group_id) ?? "—", user.username]) row.insertCell().textContent = value;
    const action = row.insertCell();
    if (user.role !== "admin") {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "row-action";
      reset.textContent = "Сменить пароль";
      reset.setAttribute("aria-label", "Сменить пароль: " + user.full_name);
      reset.addEventListener("click", () => {
        selectedUser = user.id;
        id("reset-target").textContent = user.full_name + " · " + user.username;
        id("password-editor").showModal();
      });
      action.append(reset);
    }
  }
  id("account-list").replaceChildren(table);
}

async function adminRequest(fieldValues) {
  try {
    return await request("/functions/v1/manage-accounts", { method: "POST", body: fieldValues });
  } catch (error) {
    if (error instanceof ApiError && typeof error.body?.message === "string") throw new Error(error.body.message);
    throw error;
  }
}

function updateGroupField() {
  const form = id("account-form");
  const forStudent = form.elements.role.value === "student";
  id("account-group-label").hidden = !forStudent;
  form.elements.groupId.required = forStudent;
  form.elements.groupId.disabled = !forStudent;
}

async function loadJournals() {
  const account = profile;
  const journals = await list("zd_journals", {
    select: "id,group_id,zd_groups(name),zd_subjects(name)",
  });
  if (account !== profile) return;
  const picker = id("journal-picker");
  selectOptions(picker, journals, "Выберите журнал", (row) => row.zd_subjects.name + " · " + row.zd_groups.name);
  picker.disabled = journals.length === 0;
  if (!picker.value && journals.length) picker.value = journals[0].id;
  picker.onchange = () => {
    const chosen = journals.find((journal) => journal.id === picker.value);
    loadJournal(chosen).catch((error) => report(messageFor(error), true));
  };
  await loadJournal(journals.find((journal) => journal.id === picker.value));
}

async function loadJournal(journal) {
  const version = ++journalVersion;
  const viewer = profile;
  const teacherMode = viewer?.role === "teacher";
  const lessonForm = id("lesson-form");
  lessonForm.hidden = !journal || !teacherMode;
  const container = id("journal-list");
  if (!journal || !viewer) {
    id("journal-hint").textContent = "У вас пока нет назначенных журналов.";
    container.replaceChildren();
    return;
  }
  id("journal-hint").textContent = "Загрузка журнала…";
  container.replaceChildren();
  const [lessons, students] = await Promise.all([
    list("zd_lessons", { journal_id: "eq." + journal.id, select: "id,held_on,title,zd_marks(student_id,mark)", order: "held_on.asc,title.asc,id.asc" }),
    teacherMode
      ? list("zd_profiles", { group_id: "eq." + journal.group_id, role: "eq.student", select: "id,full_name", order: "full_name.asc,id.asc" })
      : Promise.resolve([viewer]),
  ]);
  if (version !== journalVersion || profile !== viewer) return;
  id("journal-hint").textContent = teacherMode ? "Выберите ячейку, чтобы добавить, изменить или удалить запись." : "Н — пропуск, тире — нет записи.";
  if (!lessons.length || !students.length) {
    container.replaceChildren(emptyState(!lessons.length ? "В этом журнале ещё нет занятий." : "В группе ещё нет студентов."));
    return;
  }

  const columns = lessons.map((lesson) => dateFormat.format(new Date(lesson.held_on + "T00:00:00Z")));
  const { table, body } = tableWithHead(["Студент", ...columns, "Ср. балл", "Пропуски"], "real-journal");
  for (const [index, lesson] of lessons.entries()) {
    const detail = document.createElement("small");
    detail.textContent = lesson.title;
    table.tHead.rows[0].cells[index + 1].append(detail);
  }
  const marksByLesson = lessons.map(({ zd_marks }) => new Map(zd_marks.map(({ student_id, mark }) => [student_id, mark])));
  for (const student of students) {
    const row = body.insertRow();
    rowName(row, student.full_name);
    let sum = 0;
    let count = 0;
    let absences = 0;
    for (const [index, lesson] of lessons.entries()) {
      const mark = marksByLesson[index].get(student.id);
      if (mark === "Н") absences++;
      else if (mark) {
        sum += Number(mark);
        count++;
      }
      const badge = document.createElement(teacherMode ? "button" : "span");
      const scoreClass = mark === "Н" ? "absent" : mark === "5" ? "high" : mark === "4" ? "mid" : mark ? "low" : "empty";
      badge.className = "mark " + scoreClass;
      badge.textContent = mark ?? "—";
      const label = [student.full_name, columns[index], lesson.title, mark === "Н" ? "пропуск" : mark ?? "нет записи"].join(", ");
      badge.title = label;
      if (teacherMode) {
        badge.type = "button";
        badge.setAttribute("aria-label", label + ". Редактировать");
        badge.addEventListener("click", () => {
          selectedMark = { studentId: student.id, lessonId: lesson.id, journal };
          id("portal-mark-form").elements.mark.value = mark ?? "";
          id("mark-target").textContent = label;
          id("remove-mark").hidden = !mark;
          id("mark-editor").showModal();
        });
      }
      row.insertCell().append(badge);
    }
    row.insertCell().textContent = count ? (sum / count).toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "—";
    row.insertCell().textContent = absences;
  }
  container.replaceChildren(table);
}

for (const dialog of document.querySelectorAll("dialog")) {
  const form = dialog.querySelector("form");
  const error = document.createElement("p");
  error.className = "dialog-error";
  error.setAttribute("role", "status");
  form.append(error);
  dialog.querySelector("[data-close]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    form.reset();
    error.textContent = "";
  });
}

handleForm("login-form", async ({ username, password }) => {
  const login = username.trim().toLowerCase();
  if (!validLogin.test(login)) throw new Error("Проверьте логин.");
  try {
    const result = await api("/auth/v1/token?grant_type=password", {
      method: "POST", body: { email: login + alias, password },
    });
    useAuthResponse(result);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      throw new Error(error.status === 429 ? "Слишком много попыток. Повторите позднее." : "Неверный логин или пароль.");
    }
    throw error;
  }
  id("login-form").reset();
  report("");
  await openCabinet();
});

id("sign-out").onclick = async () => {
  const token = session?.access_token;
  showLogin();
  if (token) await api("/auth/v1/logout?scope=local", { method: "POST", token }).catch(() => {});
};

for (const [formId, table, message] of [
  ["group-form", "zd_groups", "Группа добавлена."],
  ["subject-form", "zd_subjects", "Дисциплина добавлена."],
]) {
  handleForm(formId, async ({ name }) => {
    if (!name.trim()) throw new Error("Введите название.");
    await request("/rest/v1/" + table, { method: "POST", body: { name: name.trim() } });
    id(formId).reset();
    report(message);
    await loadAdmin();
  });
}

handleForm("account-form", async (values) => {
  const result = await adminRequest({ action: "create", ...values });
  id("account-form").reset();
  updateGroupField();
  report(result.message);
  await loadAdmin();
});

handleForm("reset-form", async ({ password }) => {
  const result = await adminRequest({ action: "reset", userId: selectedUser, password });
  id("password-editor").close();
  report(result.message);
});

handleForm("own-password-form", async ({ password }) => {
  if (new TextEncoder().encode(password).length > 72) throw new Error("Пароль должен занимать не более 72 байт.");
  await request("/auth/v1/user", { method: "PUT", body: { password } });
  id("own-password-form").reset();
  id("password-panel").open = false;
  report("Пароль обновлён.");
});

handleForm("assignment-form", async ({ groupId, subjectId, teacherId }) => {
  await request("/rest/v1/rpc/zd_assign_teacher", {
    method: "POST",
    body: { target_group: groupId, target_subject: subjectId, target_teacher: teacherId },
  });
  report("Назначение сохранено.");
  await loadAdmin();
});

handleForm("lesson-form", async ({ title, heldOn }) => {
  if (!title.trim()) throw new Error("Введите название занятия.");
  await request("/rest/v1/zd_lessons", {
    method: "POST",
    body: { journal_id: id("journal-picker").value, held_on: heldOn, title: title.trim() },
  });
  id("lesson-form").reset();
  report("Занятие добавлено.");
  await loadJournals();
});

handleForm("portal-mark-form", async ({ mark }, intent) => {
  const { lessonId, studentId, journal } = selectedMark;
  if (intent === "delete") {
    await request("/rest/v1/zd_marks", { method: "DELETE", query: { lesson_id: "eq." + lessonId, student_id: "eq." + studentId } });
  } else {
    await request("/rest/v1/zd_marks", {
      method: "POST", query: { on_conflict: "lesson_id,student_id" }, prefer: "resolution=merge-duplicates",
      body: { lesson_id: lessonId, student_id: studentId, mark },
    });
  }
  id("mark-editor").close();
  if (!profile) return;
  report(intent === "delete" ? "Запись удалена." : "Запись сохранена.");
  if (id("journal-picker").value === journal.id) await loadJournal(journal);
});

id("account-form").elements.role.onchange = updateGroupField;

if (!ready) {
  id("login-form").querySelectorAll("input,button").forEach((field) => { field.disabled = true; });
  report("Вход в аккаунт станет доступен после подключения сервера дневника.");
} else if (session) {
  openCabinet().catch((error) => report(messageFor(error), true));
}
