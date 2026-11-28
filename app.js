"use strict";

const students = [
  { id: "s1", name: "Алина Абрамова", initials: "АА" },
  { id: "s2", name: "Тимур Ахметов" },
  { id: "s3", name: "Мария Белова" },
  { id: "s4", name: "Даниил Воронов" },
  { id: "s5", name: "София Галкина" },
  { id: "s6", name: "Илья Орлов" },
  { id: "s7", name: "Анна Смирнова" },
  { id: "s8", name: "Артём Фёдоров" },
];

const subjects = {
  programming: {
    name: "Основы программирования",
    lessons: [
      ["29.10", "Лекция"], ["02.11", "Практика"], ["05.11", "Лекция"],
      ["09.11", "Практика"], ["12.11", "Лабораторная"], ["16.11", "Практика"],
      ["19.11", "Лабораторная"],
    ],
    sample: [
      "545Н454", "4Н5345-", "5555545", "343Н44-", "4554455", "Н344Н43", "54555-5", "4345Н4-",
    ],
  },
  math: {
    name: "Дискретная математика",
    lessons: [
      ["30.10", "Лекция"], ["03.11", "Семинар"], ["06.11", "Лекция"],
      ["10.11", "Семинар"], ["13.11", "Контрольная"], ["17.11", "Семинар"],
      ["20.11", "Лекция"],
    ],
    sample: [
      "45Н5445", "34354--", "5455555", "3Н4334-", "5545454", "44Н3434", "54554-5", "Н443Н45",
    ],
  },
  english: {
    name: "Английский язык",
    lessons: [
      ["28.10", "Практика"], ["02.11", "Практика"], ["06.11", "Практика"],
      ["11.11", "Практика"], ["16.11", "Практика"], ["18.11", "Практика"],
      ["23.11", "Контрольная"],
    ],
    sample: [
      "45454Н5", "44345-4", "5554545", "Н34434-", "5455455", "3334Н43", "5555454", "4344Н3-",
    ],
  },
};

const absence = "Н";
const grades = ["5", "4", "3", "2", "1"];
const validMarks = [...grades, absence];
const storagePrefix = "zachetka.records.v1.";
const teacher = { name: "Ирина Волкова", initials: "ИВ" };
const demoStudent = students[0];
const find = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "subject", "subject-title", "journal-meta", "marks", "page-title", "page-description",
  "count-label", "student-count", "average", "absence-count", "add-mark", "journal-tab",
  "attendance-tab", "mode-hint", "legend", "profile-name", "profile-initials", "profile-role",
  "editor", "editor-title", "mark-form", "edit-student", "edit-lesson", "choices", "notice",
  "close-editor", "delete-mark", "save-mark",
].map((id) => [id, find(id)]));

let role = "teacher";
let view = "journal";
let subjectId = "programming";
let records = readRecords();
let noticeTimer;
let editorOpenedFromCell = false;

function recordKey(subject, student, lesson) {
  return `${storagePrefix}${subject}.${student}.${lesson}`;
}

function readRecords() {
  const initial = Object.fromEntries(Object.entries(subjects).map(([id, subject]) => [
    id,
    Object.fromEntries(students.map((student, index) => [
      student.id, [...subject.sample[index]].map((mark) => validMarks.includes(mark) ? mark : null),
    ])),
  ]));
  try {
    for (const [id, rows] of Object.entries(initial)) {
      for (const [student, row] of Object.entries(rows)) {
        for (const [lesson, mark] of row.entries()) {
          const saved = localStorage.getItem(recordKey(id, student, lesson));
          row[lesson] = saved === "-" ? null : validMarks.includes(saved) ? saved : mark;
        }
      }
    }
  } catch {
    // The sample remains usable if storage is unavailable or its data is invalid.
  }
  return initial;
}

function getAverage(marks) {
  const numbers = marks.filter((mark) => grades.includes(mark)).map(Number);
  if (!numbers.length) return "—";
  const mean = numbers.reduce((sum, number) => sum + number, 0) / numbers.length;
  return mean.toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function markClass(mark) {
  if (mark === absence) return "absent";
  if (mark === "5" || mark === "✓") return "high";
  if (mark === "4") return "mid";
  return mark ? "low" : "empty";
}

function markLabel(mark) {
  if (mark === absence) return "Пропуск";
  if (mark === "✓") return "Есть оценка за занятие";
  return mark ? `Оценка ${mark}` : "Нет записи";
}

function markElement(mark, editable = false) {
  const element = document.createElement(editable ? "button" : "span");
  if (editable) element.type = "button";
  element.className = `mark ${markClass(mark)}`;
  element.textContent = mark ?? "—";
  element.title = markLabel(mark);
  return element;
}

function renderTable(subject, visibleStudents) {
  const table = ui.marks;
  table.replaceChildren();
  const headers = table.createTHead().insertRow();
  const attendance = view === "attendance";
  const columns = ["Студент", ...subject.lessons, attendance ? "Пропуски" : "Ср. балл"];

  for (const column of columns) {
    const header = document.createElement("th");
    header.scope = "col";
    if (Array.isArray(column)) {
      const [date, type] = column;
      const detail = document.createElement("small");
      header.textContent = date;
      detail.textContent = type;
      header.append(detail);
    } else {
      header.textContent = column;
    }
    headers.append(header);
  }

  const body = table.createTBody();
  for (const [index, student] of visibleStudents.entries()) {
    const row = body.insertRow();
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = student.name;
    row.append(name);
    const marks = records[subjectId][student.id];

    for (const [lessonIndex, mark] of marks.entries()) {
      const displayMark = attendance && grades.includes(mark) ? "✓" : mark;
      const editable = role === "teacher" && displayMark !== "✓";
      const element = markElement(displayMark, editable);
      if (editable) {
        element.dataset.student = student.id;
        element.dataset.lesson = lessonIndex;
        element.setAttribute(
          "aria-label",
          `${student.name}, ${subject.lessons[lessonIndex][0]}. ${markLabel(mark)}. Редактировать`,
        );
      } else {
        element.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.className = "sr-only";
        label.textContent = markLabel(displayMark);
        const cell = row.insertCell();
        cell.append(element, label);
        continue;
      }
      row.insertCell().append(element);
    }

    row.insertCell().textContent = attendance
      ? marks.filter((mark) => mark === absence).length
      : getAverage(marks);
  }
}

function render() {
  const subject = subjects[subjectId];
  const teacherMode = role === "teacher";
  const attendance = view === "attendance";
  const visibleStudents = teacherMode ? students : [demoStudent];
  const person = teacherMode ? teacher : demoStudent;
  const visibleMarks = visibleStudents.flatMap((student) => records[subjectId][student.id]);
  ui["profile-name"].textContent = person.name;
  ui["profile-initials"].textContent = person.initials;
  ui["profile-role"].textContent = teacherMode ? "Преподаватель" : "Студент";
  ui["page-title"].textContent = attendance ? "Посещаемость" : teacherMode ? "Электронный журнал" : "Мои оценки";
  ui["page-description"].textContent = attendance
    ? "Пропуски по датам занятий"
    : teacherMode ? "Оценки и пропуски по занятиям" : `${demoStudent.name} · Группа ИТ-21`;
  ui["count-label"].textContent = teacherMode ? "Студентов" : "Оценок";
  ui["student-count"].textContent = teacherMode ? students.length : visibleMarks.filter((mark) => grades.includes(mark)).length;
  ui.average.textContent = getAverage(visibleMarks);
  ui["absence-count"].textContent = visibleMarks.filter((mark) => mark === absence).length;
  ui["subject-title"].textContent = subject.name;
  ui["journal-meta"].textContent = `Группа ИТ-21 · ${subject.lessons.length} занятий`;
  ui["add-mark"].hidden = !teacherMode;
  ui["add-mark"].textContent = attendance ? "+ Отметить пропуск" : "+ Добавить запись";
  ui["mode-hint"].textContent = teacherMode ? "Выберите ячейку для редактирования" : "Режим просмотра";
  ui["journal-tab"].toggleAttribute("aria-current", !attendance);
  ui["attendance-tab"].toggleAttribute("aria-current", attendance);
  ui[attendance ? "attendance-tab" : "journal-tab"].setAttribute("aria-current", "page");

  ui.legend.replaceChildren();
  const legend = attendance
    ? [[absence, "Пропуск"], ["✓", "Есть оценка"], [null, "Нет записи"]]
    : [[absence, "Пропуск"], [null, "Нет записи"]];
  for (const [mark, label] of legend) {
    const item = document.createElement("span");
    const icon = markElement(mark);
    icon.setAttribute("aria-hidden", "true");
    item.append(icon, label);
    ui.legend.append(item);
  }
  renderTable(subject, visibleStudents);
}

function selectedSlot() {
  const student = ui["edit-student"].value;
  const lesson = Number(ui["edit-lesson"].value);
  return { student, lesson, mark: records[subjectId][student][lesson] };
}

function refreshEditor() {
  const { mark } = selectedSlot();
  const attendance = view === "attendance";
  const blocked = attendance && grades.includes(mark);
  const options = attendance ? [absence] : validMarks;
  ui.choices.replaceChildren();
  for (const value of options) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "mark";
    input.value = value;
    input.checked = value === mark || (attendance && !mark);
    input.disabled = blocked;
    const badge = markElement(value);
    badge.setAttribute("aria-hidden", "true");
    input.setAttribute("aria-label", markLabel(value));
    label.append(input, badge);
    ui.choices.append(label);
  }
  ui["delete-mark"].hidden = !mark || blocked;
  ui["save-mark"].disabled = !ui.choices.querySelector("input:checked") || blocked;
  ui["editor-title"].textContent = blocked ? "За занятие уже есть оценка" : mark ? "Редактировать запись" : "Новая запись";
}

function openEditor(studentId, lessonIndex) {
  if (role !== "teacher") return;
  const subject = subjects[subjectId];
  const firstStudentWithEmptySlot = students.find(({ id }) => records[subjectId][id].includes(null));
  const student = studentId ?? firstStudentWithEmptySlot?.id ?? students[0].id;
  const firstEmpty = records[subjectId][student].findIndex((mark) => mark === null);
  ui["edit-student"].replaceChildren(...students.map(({ name, id }) => new Option(name, id)));
  ui["edit-lesson"].replaceChildren(...subject.lessons.map(([date, type], index) => new Option(`${date} — ${type}`, index)));
  ui["edit-student"].value = student;
  const firstAbsence = records[subjectId][student].indexOf(absence);
  const fallback = view === "attendance" && firstAbsence !== -1 ? firstAbsence : subject.lessons.length - 1;
  ui["edit-lesson"].value = lessonIndex ?? (firstEmpty === -1 ? fallback : firstEmpty);
  refreshEditor();
  ui.editor.showModal();
}

function notify(message) {
  clearTimeout(noticeTimer);
  ui.notice.textContent = message;
  noticeTimer = setTimeout(() => { ui.notice.textContent = ""; }, 4500);
}

function updateMark(value) {
  if (role !== "teacher" || !ui.editor.open) return;
  const { student, lesson, mark } = selectedSlot();
  if (view === "attendance" && grades.includes(mark)) return;
  records[subjectId][student][lesson] = value;
  let persisted = true;
  try {
    localStorage.setItem(recordKey(subjectId, student, lesson), value ?? "-");
  } catch {
    persisted = false;
  }
  ui.editor.close();
  render();
  if (editorOpenedFromCell) {
    ui.marks.querySelector(`button[data-student="${student}"][data-lesson="${lesson}"]`)?.focus();
  }
  notify(persisted ? value === null ? "Запись удалена" : "Запись сохранена" : "Изменение действует до закрытия страницы");
}

ui.subject.replaceChildren(...Object.entries(subjects).map(([id, { name }]) => new Option(name, id)));
ui.subject.addEventListener("change", () => {
  subjectId = ui.subject.value;
  render();
});
for (const tab of ["journal", "attendance"]) {
  ui[`${tab}-tab`].addEventListener("click", () => {
    view = tab;
    render();
  });
}
document.querySelector(".role-switch").addEventListener("change", (event) => {
  role = event.target.value;
  render();
});
ui["add-mark"].addEventListener("click", () => {
  editorOpenedFromCell = false;
  openEditor();
});
ui.marks.addEventListener("click", (event) => {
  const cellButton = event.target.closest("button[data-student]");
  if (cellButton) {
    editorOpenedFromCell = true;
    openEditor(cellButton.dataset.student, Number(cellButton.dataset.lesson));
  }
});
ui["edit-student"].addEventListener("change", refreshEditor);
ui["edit-lesson"].addEventListener("change", refreshEditor);
ui.choices.addEventListener("change", () => { ui["save-mark"].disabled = false; });
ui["close-editor"].addEventListener("click", () => ui.editor.close());
ui["delete-mark"].addEventListener("click", () => updateMark(null));
ui["mark-form"].addEventListener("submit", (event) => {
  event.preventDefault();
  const value = new FormData(event.currentTarget).get("mark");
  if (validMarks.includes(value)) updateMark(value);
});
window.addEventListener("storage", (event) => {
  if (event.key !== null && !event.key.startsWith(storagePrefix)) return;
  records = readRecords();
  if (ui.editor.open) ui.editor.close();
  render();
});
render();
