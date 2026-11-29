"use strict";

const config = window.ZACHETKA_CONFIG;
const ready = /^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(config?.url ?? "")
  && /^sb_publishable_[A-Za-z0-9_-]+$/.test(config?.publishableKey ?? "");
const alias = "@accounts.zachetka.example";
const storageKey = ready ? "zachetka.session:" + new URL(config.url).host : "";
const rememberKey = storageKey + ":remember";
const id = (name) => document.getElementById(name);
const roles = { admin: "Администратор", teacher: "Преподаватель", student: "Студент" };
const existingLogin = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const newLogin = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const lessonTypes = {
  lecture: { title: "Лекция", choices: ["+", "Н"], hint: "+ — присутствовал, Н — пропуск." },
  seminar: { title: "Семинар", choices: ["6", "7", "8", "9", "10"], hint: "От 6 до 10 баллов." },
  exam: { title: "Экзамен", min: 0, max: 100, hint: "От 0 до 100 баллов." },
  module: { title: "Модуль", min: 0, max: 100, hint: "От 0 до 100 баллов." },
  legacy: { choices: ["1", "2", "3", "4", "5", "Н"], hint: "Шкала ранее созданного занятия." },
};
let session = restoreSession("sessionStorage", storageKey) ?? restoreSession("localStorage", rememberKey);
let rememberSession = Boolean(session?.persistence_id);
let refreshRequest;
let profile;
let journalVersion = 0;
let adminVersion = 0;
let directoryKind = "teacher";
let adminDirectory;
let selectedUser;
let selectedMark;
let editingLesson = null;

function restoreSession(storage, key) {
  if (!ready) return null;
  try {
    const stored = JSON.parse(window[storage].getItem(key));
    return stored?.access_token && stored?.refresh_token && Number.isFinite(stored.expires_at) ? stored : null;
  } catch {
    return null;
  }
}

function storeSession(value) {
  const previous = session;
  session = value;
  let saved = false;
  if (rememberSession) {
    try {
      if (value) {
        localStorage.setItem(rememberKey, JSON.stringify(value));
        saved = true;
      } else if (restoreSession("localStorage", rememberKey)?.persistence_id === previous?.persistence_id) {
        localStorage.removeItem(rememberKey);
      }
    } catch {
      // Fall back to a tab session when persistent storage is blocked.
    }
  }
  if (value && rememberSession && !saved) {
    rememberSession = false;
    delete value.persistence_id;
  }
  try {
    if (value && !saved) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Sign-in still works in this page if browser storage is unavailable.
  }
}

window.addEventListener("storage", (event) => {
  if (!rememberSession || event.key !== rememberKey) return;
  const latest = restoreSession("localStorage", rememberKey);
  if (latest?.persistence_id === session?.persistence_id && latest) session = latest;
  else showLogin();
});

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

function useAuthResponse(result, persistenceId) {
  const { access_token, refresh_token, expires_at, expires_in } = result;
  storeSession({
    access_token, refresh_token, persistence_id: persistenceId,
    expires_at: expires_at ?? Date.now() / 1000 + expires_in,
  });
}

async function refreshSession() {
  if (!session) throw new Error("Войдите в аккаунт.");
  if (rememberSession) {
    const current = restoreSession("localStorage", rememberKey);
    if (!current || current.persistence_id !== session.persistence_id) {
      showLogin();
      throw new Error("Сеанс завершён. Войдите снова.");
    }
    session = current;
  }
  if (session.expires_at > Date.now() / 1000 + 30) return session.access_token;
  const previous = session;
  try {
    const next = await api("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: previous.refresh_token },
    });
    if (session !== previous) throw new Error("Войдите в аккаунт.");
    useAuthResponse(next, previous.persistence_id);
    return session.access_token;
  } catch (error) {
    if (session === previous && error instanceof ApiError && error.status < 500) {
      showLogin();
      throw new Error("Сеанс завершён. Войдите снова.");
    }
    throw error;
  }
}

async function sessionToken() {
  if (!session) throw new Error("Войдите в аккаунт.");
  if (session.expires_at > Date.now() / 1000 + 30) return session.access_token;
  if (!refreshRequest) {
    const refresh = rememberSession && navigator.locks
      ? navigator.locks.request(rememberKey, refreshSession)
      : refreshSession();
    refreshRequest = refresh.finally(() => { refreshRequest = null; });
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
  if (error.body?.message === "zd_mark_out_of_scale") return "Эта отметка не входит в шкалу занятия.";
  if (error.body?.message === "zd_existing_marks_out_of_scale") return "Новая шкала исключает уже выставленные отметки. Сначала измените эти отметки.";
  if (error.body?.message === "zd_invalid_custom_scale") return "Проверьте настройки шкалы.";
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
  rememberSession = false;
  profile = null;
  journalVersion++;
  adminVersion++;
  adminDirectory = null;
  id("directory-search").value = "";
  for (const editor of document.querySelectorAll("dialog[open]")) editor.close();
  for (const panel of ["admin-panel", "journal-panel", "password-panel", "sign-out"]) id(panel).hidden = true;
  for (const container of ["account-list", "assignments", "journal-list", "journal-picker"]) id(container).replaceChildren();
  for (const form of document.querySelectorAll(".portal-form")) form.reset();
  resetLessonForm();
  id("login-panel").hidden = false;
  id("heading").textContent = "Личный кабинет";
  id("who").textContent = "";
  report("");
}

async function openCabinet() {
  const viewer = await request("/auth/v1/user");
  const [account] = await list("zd_profiles", {
    id: "eq." + viewer.id, select: "id,full_name,role,group_id,student_subgroup",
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
  const version = ++adminVersion;
  const [groups, subjects, users, journals, timetableTeachers] = await Promise.all([
    list("zd_groups", { order: "name.asc,id.asc" }),
    list("zd_subjects", { order: "name.asc,id.asc" }),
    list("zd_profiles", { order: "full_name.asc,id.asc" }),
    list("zd_journals"),
    list("zd_timetable_teachers", { order: "journal_id.asc,teacher_id.asc" }),
  ]);
  if (account !== profile || version !== adminVersion) return;
  const names = (rows, field) => new Map(rows.map((row) => [row.id, row[field]]));
  const groupNames = names(groups, "name");
  const subjectNames = names(subjects, "name");
  const userNames = names(users, "full_name");
  const accountForm = id("account-form");
  const assignment = id("assignment-form");
  const teachers = users.filter((user) => user.role === "teacher");
  const students = users.filter((user) => user.role === "student");
  selectOptions(accountForm.elements.groupId, groups, groups.length ? "Выберите группу" : "Сначала добавьте группу");
  selectOptions(assignment.elements.groupId, groups, groups.length ? "Выберите группу" : "Групп пока нет");
  selectOptions(assignment.elements.subjectId, subjects, subjects.length ? "Выберите дисциплину" : "Дисциплин пока нет");
  selectOptions(assignment.elements.teacherId, teachers, teachers.length ? "Выберите преподавателя" : "Преподавателей пока нет",
    (user) => user.full_name + " · " + user.username);
  assignment.elements.teacherId.disabled = teachers.length === 0;
  id("assignment-hint").textContent = teachers.length ? "" : "Создайте аккаунт с ролью «Преподаватель», чтобы сделать назначение.";
  const teachersByJournal = new Map(journals.map((journal) => [
    journal.id, new Set(journal.teacher_id ? [journal.teacher_id] : []),
  ]));
  for (const { journal_id, teacher_id } of timetableTeachers) teachersByJournal.get(journal_id)?.add(teacher_id);
  const labels = journals.map((journal) => {
    const instructors = [...teachersByJournal.get(journal.id)].map((teacherId) => userNames.get(teacherId)).join(", ");
    return [groupNames.get(journal.group_id), subjectNames.get(journal.subject_id), instructors || "Преподаватель не назначен"].join(" · ");
  });
  id("assignments").replaceChildren(...labels.map((label) => {
    const item = document.createElement("li");
    item.textContent = label;
    return item;
  }));

  const members = new Map();
  for (const student of students) {
    if (!members.has(student.group_id)) members.set(student.group_id, []);
    members.get(student.group_id).push(student.full_name);
  }
  const teacherAssignments = new Map();
  const groupAssignments = new Map();
  for (const journal of journals) {
    if (!groupAssignments.has(journal.group_id)) groupAssignments.set(journal.group_id, []);
    const instructors = teachersByJournal.get(journal.id);
    for (const teacherId of instructors) {
      if (!teacherAssignments.has(teacherId)) teacherAssignments.set(teacherId, []);
      teacherAssignments.get(teacherId).push(groupNames.get(journal.group_id) + " · " + subjectNames.get(journal.subject_id));
    }
    const instructorNames = [...instructors].map((teacherId) => userNames.get(teacherId)).join(", ");
    groupAssignments.get(journal.group_id).push(subjectNames.get(journal.subject_id) + " · " + (instructorNames || "Преподаватель не назначен"));
  }

  adminDirectory = {
    teacher: teachers.map((user) => ({
      name: user.full_name, user, cells: [user.username, teacherAssignments.get(user.id)?.join("\n") ?? "Без назначений"],
    })),
    student: students.map((user) => ({
      name: user.full_name, user, cells: [user.username, groupNames.get(user.group_id) ?? "—"],
    })),
    group: groups.map((group) => ({
      name: group.name,
      cells: [String(members.get(group.id)?.length ?? 0), members.get(group.id)?.join("\n") ?? "—",
        groupAssignments.get(group.id)?.join("\n") ?? "—"],
    })),
  };
  renderDirectory();
}

function renderDirectory() {
  if (!adminDirectory) return;
  const settings = {
    teacher: { label: "Список преподавателей", empty: "Преподавателей пока нет.", headers: ["Преподаватель", "Логин", "Группы и дисциплины", "Действие"] },
    student: { label: "Список студентов", empty: "Студентов пока нет.", headers: ["Студент", "Логин", "Группа", "Подгруппа", "Действие"] },
    group: { label: "Список групп", empty: "Групп пока нет.", headers: ["Группа", "Студентов", "Состав группы", "Дисциплины и преподаватели"] },
  };
  for (const [type, rows] of Object.entries(adminDirectory)) id(type + "-total").textContent = rows.length;
  const container = id("account-list");
  const section = settings[directoryKind];
  const search = id("directory-search").value.trim().toLocaleLowerCase("ru");
  const records = adminDirectory[directoryKind].filter(({ name, cells }) =>
    [name, ...cells].some((text) => text.toLocaleLowerCase("ru").includes(search)),
  );
  container.setAttribute("aria-label", section.label);
  if (!records.length) {
    container.replaceChildren(emptyState(search ? "По этому запросу ничего не найдено." : section.empty));
    return;
  }
  const { table, body } = tableWithHead(section.headers, "account-table " + directoryKind + "-directory");
  for (const { name, cells, user } of records) {
    const row = body.insertRow();
    rowName(row, name);
    for (const value of cells) row.insertCell().textContent = value;
    if (!user) continue;
    if (directoryKind === "student") {
      const picker = document.createElement("select");
      picker.className = "subgroup-picker";
      picker.setAttribute("aria-label", "Подгруппа: " + name);
      picker.append(new Option("Не назначена", ""), new Option("1", "1"), new Option("2", "2"));
      picker.value = user.student_subgroup ?? "";
      picker.addEventListener("change", async () => {
        picker.disabled = true;
        const subgroup = picker.value ? Number(picker.value) : null;
        try {
          const saved = await request("/rest/v1/zd_profiles", {
            method: "PATCH", query: { id: "eq." + user.id }, prefer: "return=representation",
            body: { student_subgroup: subgroup },
          });
          if (!saved?.length) throw new Error("Не удалось назначить подгруппу.");
          user.student_subgroup = subgroup;
          if (profile) report(subgroup == null ? "Подгруппа снята." : "Подгруппа сохранена.");
        } catch (error) {
          picker.value = user.student_subgroup ?? "";
          report(messageFor(error), true);
        } finally {
          picker.disabled = false;
        }
      });
      row.insertCell().append(picker);
    }
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "row-action";
    reset.textContent = "Сменить пароль";
    reset.setAttribute("aria-label", "Сменить пароль: " + name);
    reset.addEventListener("click", () => {
      selectedUser = user.id;
      id("reset-target").textContent = name + " · " + user.username;
      id("password-editor").showModal();
    });
    row.insertCell().append(reset);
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

function lessonScale(lesson) {
  if (lesson.kind !== "custom") return lessonTypes[lesson.kind ?? "legacy"];
  const grading = lesson.grading;
  return grading.type === "range"
    ? { min: grading.min, max: grading.max, hint: `От ${grading.min} до ${grading.max} баллов.` }
    : { choices: grading.values, hint: "Выберите отметку из списка." };
}

function updateLessonFields() {
  const form = id("lesson-form");
  const kind = form.elements.kind.value;
  const custom = kind === "custom";
  const choices = form.elements.scaleType.value === "choices";
  const fieldset = id("custom-grading");
  fieldset.hidden = fieldset.disabled = !custom;
  id("grade-range").hidden = choices;
  form.elements.gradeMin.disabled = form.elements.gradeMax.disabled = choices;
  id("grade-choices").hidden = form.elements.gradeChoices.disabled = !choices;
  id("lesson-scale-hint").textContent = lessonTypes[kind]?.hint ?? "";
}

function resetLessonForm() {
  editingLesson = null;
  const form = id("lesson-form");
  form.reset();
  form.elements.kind.disabled = false;
  id("save-lesson").textContent = "Добавить занятие";
  id("cancel-lesson-edit").hidden = true;
  updateLessonFields();
}

function editCustomLesson(lesson) {
  editingLesson = lesson;
  const fields = id("lesson-form").elements;
  fields.heldOn.value = lesson.held_on;
  fields.kind.value = "custom";
  fields.kind.disabled = true;
  fields.title.value = lesson.title;
  fields.scaleType.value = lesson.grading.type;
  fields.gradeMin.value = lesson.grading.min ?? 0;
  fields.gradeMax.value = lesson.grading.max ?? 10;
  fields.gradeChoices.value = lesson.grading.values?.join("\n") ?? "";
  id("save-lesson").textContent = "Сохранить изменения";
  id("cancel-lesson-edit").hidden = false;
  updateLessonFields();
  fields.title.focus();
}

function customGrading(values) {
  if (values.scaleType === "choices") {
    const choices = values.gradeChoices.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    if (!choices.length || choices.length > 30 || new Set(choices).size !== choices.length
      || choices.some((choice) => choice.length > 32 || /[\u0000-\u001f\u007f]/.test(choice))) {
      throw new Error("Укажите от 1 до 30 разных отметок, до 32 символов каждая.");
    }
    return { type: "choices", values: choices };
  }
  const min = Number(values.gradeMin);
  const max = Number(values.gradeMax);
  if (!values.gradeMin || !values.gradeMax || !Number.isInteger(min) || !Number.isInteger(max)
    || min < -9999 || max > 9999 || min > max) {
    throw new Error("Введите целые числа от −9999 до 9999. Минимум должен быть не больше максимума.");
  }
  return { type: "range", min, max };
}

function openMarkEditor(lesson, studentId, journal, mark, label) {
  const scale = lessonScale(lesson);
  selectedMark = { studentId, lessonId: lesson.id, journal, scale };
  let control;
  if (scale.choices) {
    control = document.createElement("select");
    control.append(new Option("Выберите отметку", ""), ...scale.choices.map((value) =>
      new Option(value === "Н" ? "Н — пропуск" : value, value),
    ));
  } else {
    control = document.createElement("input");
    control.type = "number";
    control.min = scale.min;
    control.max = scale.max;
    control.step = 1;
  }
  control.id = "mark-value";
  control.name = "mark";
  control.required = true;
  control.value = mark ?? "";
  control.setAttribute("aria-describedby", "mark-scale-hint");
  id("mark-input").replaceChildren(control);
  id("mark-scale-hint").textContent = scale.hint;
  id("mark-target").textContent = label;
  id("remove-mark").hidden = mark == null;
  id("mark-editor").showModal();
  control.focus();
}

async function loadJournals() {
  const account = profile;
  const journals = await list("zd_journals", {
    select: "id,group_id,teacher_id,zd_groups(name),zd_subjects(name)",
  });
  if (account !== profile) return;
  const picker = id("journal-picker");
  selectOptions(picker, journals, "Выберите журнал", (row) => row.zd_subjects.name + " · " + row.zd_groups.name);
  picker.disabled = journals.length === 0;
  if (!picker.value && journals.length) picker.value = journals[0].id;
  picker.journals = journals;
  picker.onchange = () => {
    resetLessonForm();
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
    list("zd_lessons", { journal_id: "eq." + journal.id, select: "id,held_on,title,kind,grading,subgroup,starts_at,ends_at,room,instructor_name,zd_marks(student_id,mark)", order: "held_on.asc,starts_at.asc.nullslast,title.asc,subgroup.asc.nullslast,id.asc" }),
    teacherMode
      ? list("zd_profiles", { group_id: "eq." + journal.group_id, role: "eq.student", select: "id,full_name,student_subgroup", order: "full_name.asc,id.asc" })
      : Promise.resolve([viewer]),
  ]);
  if (version !== journalVersion || profile !== viewer) return;
  id("journal-hint").textContent = teacherMode ? "Выберите ячейку, чтобы добавить, изменить или удалить запись." : "Н — пропуск, тире — нет записи.";
  if (!lessons.length) {
    container.replaceChildren(emptyState("В этом журнале ещё нет занятий."));
    return;
  }

  const columns = lessons.map((lesson) => dateFormat.format(new Date(lesson.held_on + "T00:00:00Z")));
  const { table, body } = tableWithHead(["Студент", ...columns, "Записей", "Пропуски"], "real-journal");
  for (const [index, lesson] of lessons.entries()) {
    const detail = document.createElement("small");
    detail.className = "lesson-details";
    const period = lesson.starts_at && lesson.ends_at
      ? lesson.starts_at.slice(0, 5) + "–" + lesson.ends_at.slice(0, 5) : null;
    detail.textContent = [
      period, lesson.title, lesson.subgroup ? "Подгруппа " + lesson.subgroup : null,
      lesson.instructor_name ?? (period ? "Преподаватель не назначен" : null), lesson.room,
    ].filter(Boolean).join("\n");
    const header = table.tHead.rows[0].cells[index + 1];
    header.append(detail);
    if (teacherMode && lesson.kind === "custom") {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "row-action edit-lesson";
      edit.textContent = "Изменить";
      edit.setAttribute("aria-label", "Изменить занятие «" + lesson.title + "», " + columns[index]);
      edit.addEventListener("click", () => editCustomLesson(lesson));
      header.append(edit);
    }
  }
  const marksByLesson = lessons.map(({ zd_marks }) => new Map(zd_marks.map(({ student_id, mark }) => [student_id, mark])));
  for (const student of students) {
    const row = body.insertRow();
    rowName(row, student.full_name);
    if (student.student_subgroup) {
      const group = document.createElement("small");
      group.className = "student-subgroup";
      group.textContent = "Подгруппа " + student.student_subgroup;
      row.cells[0].append(group);
    }
    let count = 0;
    let absences = 0;
    for (const [index, lesson] of lessons.entries()) {
      const mark = marksByLesson[index].get(student.id);
      if (mark === "Н") absences++;
      if (mark != null) count++;
      const editable = teacherMode && (!lesson.subgroup || lesson.subgroup === student.student_subgroup);
      const badge = document.createElement(editable ? "button" : "span");
      const scoreClass = mark === "Н" ? "absent" : mark === "+" ? "high" : mark != null ? "mid" : "empty";
      badge.className = "mark " + scoreClass;
      badge.textContent = mark ?? "—";
      const label = [student.full_name, columns[index], lesson.title, mark === "Н" ? "пропуск" : mark ?? "нет записи"].join(", ");
      badge.title = teacherMode && !editable
        ? student.student_subgroup ? "Студент в другой подгруппе" : "Студенту ещё не назначена подгруппа"
        : label;
      if (editable) {
        badge.type = "button";
        badge.setAttribute("aria-label", label + ". Редактировать");
        badge.addEventListener("click", () => openMarkEditor(lesson, student.id, journal, mark, label));
      }
      row.insertCell().append(badge);
    }
    row.insertCell().textContent = count;
    row.insertCell().textContent = absences;
  }
  container.replaceChildren(table);
  if (!students.length) container.prepend(emptyState("В группе ещё нет студентов."));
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

handleForm("login-form", async ({ username, password, remember }) => {
  const login = username.trim().toLowerCase();
  if (!existingLogin.test(login)) throw new Error("Проверьте логин.");
  try {
    const result = await api("/auth/v1/token?grant_type=password", {
      method: "POST", body: { email: login + alias, password },
    });
    rememberSession = remember === "yes";
    useAuthResponse(result, rememberSession ? crypto.randomUUID() : undefined);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) {
      throw new Error(error.status === 429 ? "Слишком много попыток. Повторите позднее." : "Неверный логин или пароль.");
    }
    throw error;
  }
  id("login-form").reset();
  report("");
  await openCabinet();
  if (remember === "yes" && profile && typeof PasswordCredential === "function" && navigator.credentials?.store) {
    navigator.credentials.store(new PasswordCredential({ id: login, password, name: "Зачётка" })).catch(() => {});
  }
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
  const username = values.username.trim().toLowerCase();
  if (!newLogin.test(username)) throw new Error("Используйте логин из 3–32 символов без точек.");
  const result = await adminRequest({ action: "create", ...values, username });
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
  if (!teacherId) throw new Error("Сначала создайте аккаунт преподавателя.");
  await request("/rest/v1/rpc/zd_assign_teacher", {
    method: "POST",
    body: { target_group: groupId, target_subject: subjectId, target_teacher: teacherId },
  });
  report("Назначение сохранено.");
  await loadAdmin();
});

handleForm("lesson-form", async (values) => {
  const editing = editingLesson;
  const kind = editing ? "custom" : values.kind;
  const title = kind === "custom" ? values.title?.trim() : lessonTypes[kind]?.title;
  if (!title) throw new Error(kind === "custom" ? "Введите название занятия." : "Выберите вид занятия.");
  const fields = { held_on: values.heldOn, title, grading: kind === "custom" ? customGrading(values) : null };
  if (editing) {
    const updated = await request("/rest/v1/zd_lessons", {
      method: "PATCH", query: { id: "eq." + editing.id }, prefer: "return=representation", body: fields,
    });
    if (!updated?.length) throw new Error("Занятие недоступно для редактирования.");
  } else {
    const picker = id("journal-picker");
    const journal = picker.journals?.find((entry) => entry.id === picker.value);
    if (!journal) throw new Error("Выберите журнал.");
    await request("/rest/v1/zd_lessons", {
      method: "POST", body: {
        ...fields, kind, journal_id: journal.id,
        ...(profile.id === journal.teacher_id ? {} : { teacher_id: profile.id }),
      },
    });
  }
  resetLessonForm();
  report(editing ? "Изменения занятия сохранены." : "Занятие добавлено.");
  await loadJournals();
});

handleForm("portal-mark-form", async ({ mark }, intent) => {
  const { lessonId, studentId, journal, scale } = selectedMark;
  if (intent === "delete") {
    await request("/rest/v1/zd_marks", { method: "DELETE", query: { lesson_id: "eq." + lessonId, student_id: "eq." + studentId } });
  } else {
    const number = Number(mark);
    const allowed = scale.choices ? scale.choices.includes(mark)
      : Boolean(mark) && Number.isInteger(number) && number >= scale.min && number <= scale.max;
    if (!allowed) throw new Error("Эта отметка не входит в шкалу занятия.");
    await request("/rest/v1/zd_marks", {
      method: "POST", query: { on_conflict: "lesson_id,student_id" }, prefer: "resolution=merge-duplicates",
      body: { lesson_id: lessonId, student_id: studentId, mark: scale.choices ? mark : String(number) },
    });
  }
  id("mark-editor").close();
  if (!profile) return;
  report(intent === "delete" ? "Запись удалена." : "Запись сохранена.");
  if (id("journal-picker").value === journal.id) await loadJournal(journal);
});

id("account-form").elements.role.onchange = updateGroupField;
id("lesson-form").elements.kind.onchange = updateLessonFields;
id("lesson-form").elements.scaleType.onchange = updateLessonFields;
id("cancel-lesson-edit").onclick = resetLessonForm;
id("directory-search").addEventListener("input", renderDirectory);
const directoryButtons = document.querySelectorAll("[data-directory]");
for (const button of directoryButtons) {
  button.addEventListener("click", () => {
    directoryKind = button.dataset.directory;
    for (const control of directoryButtons) control.setAttribute("aria-pressed", control === button);
    id("directory-search").value = "";
    renderDirectory();
  });
}
id("refresh-directory").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await loadAdmin();
    if (profile) report("Списки обновлены.");
  } catch (error) {
    report(messageFor(error), true);
  } finally {
    button.disabled = false;
  }
});

if (!ready) {
  report("Вход в аккаунт станет доступен после подключения сервера дневника.");
} else {
  id("login-controls").disabled = false;
  if (session) openCabinet().catch((error) => report(messageFor(error), true));
}
