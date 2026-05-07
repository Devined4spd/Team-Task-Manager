const state = {
  token: localStorage.getItem("ttm_token"),
  user: null,
  users: [],
  projects: [],
  tasks: [],
  authMode: "login"
};

const $ = (selector) => document.querySelector(selector);
const authView = $("#auth-view");
const appView = $("#app-view");

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  })[char]);
}

function statusLabel(status) {
  return { todo: "To do", in_progress: "In progress", done: "Done" }[status] || status;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(state.token ? { authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function formData(form) {
  const data = Object.fromEntries(new FormData(form));
  const multi = form.querySelector("select[multiple]");
  if (multi) {
    data[multi.name] = Array.from(multi.selectedOptions).map((option) => Number(option.value));
  }
  return data;
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.mode === mode));
  document.querySelectorAll(".signup-only").forEach((field) => field.classList.toggle("hidden", mode !== "signup"));
  $("#auth-form button[type='submit']").textContent = mode === "login" ? "Login" : "Create account";
  $("#auth-message").textContent = "";
}

async function bootstrap() {
  if (!state.token) return showAuth();
  try {
    const { user } = await api("/api/me");
    state.user = user;
    showApp();
    await refresh();
  } catch {
    localStorage.removeItem("ttm_token");
    state.token = null;
    showAuth();
  }
}

function showAuth() {
  authView.classList.remove("hidden");
  appView.classList.add("hidden");
}

function showApp() {
  authView.classList.add("hidden");
  appView.classList.remove("hidden");
  $("#user-name").textContent = state.user.name;
  $("#user-role").textContent = state.user.role;
  $("#project-form").classList.toggle("hidden", state.user.role !== "admin");
}

async function refresh() {
  const [dashboard, users, projects, tasks] = await Promise.all([
    api("/api/dashboard"),
    api("/api/users"),
    api("/api/projects"),
    api("/api/tasks")
  ]);
  state.users = users;
  state.projects = projects;
  state.tasks = tasks;
  renderMetrics(dashboard);
  renderForms();
  renderProjects();
  renderTasks();
}

function renderMetrics(data) {
  const metrics = [
    ["Projects", data.totalProjects],
    ["Tasks", data.totalTasks],
    ["To do", data.todo],
    ["In progress", data.inProgress],
    ["Done", data.done],
    ["Overdue", data.overdue]
  ];
  $("#metrics").innerHTML = metrics.map(([label, value]) => `
    <article class="metric">
      <span>${label}</span>
      <strong>${value}</strong>
    </article>
  `).join("");
}

function renderForms() {
  const memberOptions = state.users
    .filter((user) => user.id !== state.user.id)
    .map((user) => `<option value="${user.id}">${escapeHtml(user.name)} (${user.role})</option>`)
    .join("");
  $("#project-form select[name='memberIds']").innerHTML = memberOptions;

  $("#task-form select[name='projectId']").innerHTML = state.projects
    .map((project) => `<option value="${project.id}">${escapeHtml(project.name)}</option>`)
    .join("");

  renderAssignees();
}

function renderAssignees() {
  const projectId = Number($("#task-form select[name='projectId']").value);
  const project = state.projects.find((item) => item.id === projectId);
  const memberIds = String(project?.member_ids || "")
    .split(",")
    .filter(Boolean)
    .map(Number);
  const users = memberIds.length ? state.users.filter((user) => memberIds.includes(user.id)) : state.users;
  $("#task-form select[name='assigneeId']").innerHTML = `<option value="">Unassigned</option>` + users
    .map((user) => `<option value="${user.id}">${escapeHtml(user.name)}</option>`)
    .join("");
}

function renderProjects() {
  $("#project-count").textContent = `${state.projects.length} total`;
  $("#projects").innerHTML = state.projects.length ? state.projects.map((project) => `
    <article class="item">
      <h3>${escapeHtml(project.name)}</h3>
      <p>${escapeHtml(project.description || "No description added.")}</p>
      <div class="meta">
        <span>Owner: ${escapeHtml(project.owner_name)}</span>
        <span>${project.member_count} members</span>
        <span>${project.task_count} tasks</span>
      </div>
    </article>
  `).join("") : `<p class="hint">No projects yet.</p>`;
}

function renderTasks() {
  const filter = $("#status-filter").value;
  const today = new Date().toISOString().slice(0, 10);
  const tasks = state.tasks.filter((task) => {
    if (filter === "all") return true;
    if (filter === "overdue") return task.status !== "done" && task.due_date && task.due_date < today;
    return task.status === filter;
  });

  $("#tasks").innerHTML = tasks.length ? tasks.map((task) => {
    const overdue = task.status !== "done" && task.due_date && task.due_date < today;
    return `
      <article class="item">
        <div class="task-row">
          <div>
            <h3>${escapeHtml(task.title)}</h3>
            <p>${escapeHtml(task.description || "No description added.")}</p>
            <div class="meta">
              <span>${escapeHtml(task.project_name)}</span>
              <span>Assigned: ${escapeHtml(task.assignee_name || "Unassigned")}</span>
              <span class="${overdue ? "danger" : ""}">${task.due_date ? `Due ${task.due_date}` : "No due date"}</span>
            </div>
          </div>
          <select data-task-status="${task.id}" aria-label="Task status">
            ${["todo", "in_progress", "done"].map((status) => `
              <option value="${status}" ${task.status === status ? "selected" : ""}>${statusLabel(status)}</option>
            `).join("")}
          </select>
          ${state.user.role === "admin" ? `<button class="delete-btn" data-delete-task="${task.id}" title="Delete task">x</button>` : ""}
        </div>
      </article>
    `;
  }).join("") : `<p class="hint">No tasks match this view.</p>`;
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => setAuthMode(tab.dataset.mode));
});

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formData(event.currentTarget);
  try {
    const result = await api(`/api/auth/${state.authMode}`, {
      method: "POST",
      body: JSON.stringify(data)
    });
    state.token = result.token;
    state.user = result.user;
    localStorage.setItem("ttm_token", state.token);
    showApp();
    await refresh();
  } catch (error) {
    $("#auth-message").textContent = error.message;
  }
});

$("#logout").addEventListener("click", () => {
  state.token = null;
  state.user = null;
  localStorage.removeItem("ttm_token");
  showAuth();
});

$("#project-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  await api("/api/projects", {
    method: "POST",
    body: JSON.stringify(formData(event.currentTarget))
  });
  event.currentTarget.reset();
  await refresh();
});

$("#task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formData(event.currentTarget);
  data.projectId = Number(data.projectId);
  data.assigneeId = data.assigneeId ? Number(data.assigneeId) : null;
  await api("/api/tasks", {
    method: "POST",
    body: JSON.stringify(data)
  });
  event.currentTarget.reset();
  await refresh();
});

$("#status-filter").addEventListener("change", renderTasks);
$("#task-form select[name='projectId']").addEventListener("change", renderAssignees);

$("#tasks").addEventListener("change", async (event) => {
  const id = event.target.dataset.taskStatus;
  if (!id) return;
  await api(`/api/tasks/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status: event.target.value })
  });
  await refresh();
});

$("#tasks").addEventListener("click", async (event) => {
  const id = event.target.dataset.deleteTask;
  if (!id) return;
  await api(`/api/tasks/${id}`, { method: "DELETE" });
  await refresh();
});

setAuthMode("login");
bootstrap();
