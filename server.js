const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (process.env.RAILWAY_ENVIRONMENT ? "0.0.0.0" : "127.0.0.1");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const DATABASE_PATH = process.env.DATABASE_PATH || path.join(__dirname, "data", "app.db");
const PUBLIC_DIR = path.join(__dirname, "public");

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new DatabaseSync(DATABASE_PATH);
db.exec("PRAGMA foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'done')) DEFAULT 'todo',
  due_date TEXT,
  project_id INTEGER NOT NULL,
  assignee_id INTEGER,
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);
`);

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const input = hashPassword(password, salt).split(":")[1];
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(input, "hex"));
}

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(payload) {
  const header = base64url({ alg: "HS256", typ: "JWT" });
  const body = base64url({ ...payload, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 });
  const signature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function verifyToken(token) {
  if (!token) return null;
  const [header, body, signature] = token.split(".");
  if (!header || !body || !signature) return null;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function getUser(req) {
  const auth = req.headers.authorization || "";
  const payload = verifyToken(auth.replace("Bearer ", ""));
  if (!payload) return null;
  return db.prepare("SELECT id, name, email, role, created_at FROM users WHERE id = ?").get(payload.id);
}

function requireAuth(req, res) {
  const user = getUser(req);
  if (!user) json(res, 401, { error: "Please log in to continue." });
  return user;
}

function requireAdmin(user, res) {
  if (user.role !== "admin") {
    json(res, 403, { error: "Only admins can perform this action." });
    return false;
  }
  return true;
}

function isProjectMember(projectId, userId) {
  return Boolean(
    db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId)
  );
}

function validateRequired(fields, body) {
  const missing = fields.filter((field) => !String(body[field] || "").trim());
  return missing.length ? `${missing.join(", ")} required.` : null;
}

function listProjects(user) {
  const query = user.role === "admin"
    ? `SELECT p.*, u.name AS owner_name,
         COUNT(DISTINCT pm.user_id) AS member_count,
         GROUP_CONCAT(DISTINCT pm.user_id) AS member_ids,
         COUNT(DISTINCT t.id) AS task_count
       FROM projects p
       JOIN users u ON u.id = p.owner_id
       LEFT JOIN project_members pm ON pm.project_id = p.id
       LEFT JOIN tasks t ON t.project_id = p.id
       GROUP BY p.id
       ORDER BY p.created_at DESC`
    : `SELECT p.*, u.name AS owner_name,
         COUNT(DISTINCT pm2.user_id) AS member_count,
         GROUP_CONCAT(DISTINCT pm2.user_id) AS member_ids,
         COUNT(DISTINCT t.id) AS task_count
       FROM projects p
       JOIN users u ON u.id = p.owner_id
       JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
       LEFT JOIN project_members pm2 ON pm2.project_id = p.id
       LEFT JOIN tasks t ON t.project_id = p.id
       GROUP BY p.id
       ORDER BY p.created_at DESC`;
  return user.role === "admin" ? db.prepare(query).all() : db.prepare(query).all(user.id);
}

function listTasks(user) {
  const query = user.role === "admin"
    ? `SELECT t.*, p.name AS project_name, u.name AS assignee_name, c.name AS creator_name
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = t.assignee_id
       JOIN users c ON c.id = t.created_by
       ORDER BY CASE t.status WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END, t.due_date IS NULL, t.due_date`
    : `SELECT t.*, p.name AS project_name, u.name AS assignee_name, c.name AS creator_name
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
       LEFT JOIN users u ON u.id = t.assignee_id
       JOIN users c ON c.id = t.created_by
       ORDER BY CASE t.status WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END, t.due_date IS NULL, t.due_date`;
  return user.role === "admin" ? db.prepare(query).all() : db.prepare(query).all(user.id);
}

function dashboard(user) {
  const tasks = listTasks(user);
  const today = new Date().toISOString().slice(0, 10);
  return {
    totalProjects: listProjects(user).length,
    totalTasks: tasks.length,
    todo: tasks.filter((task) => task.status === "todo").length,
    inProgress: tasks.filter((task) => task.status === "in_progress").length,
    done: tasks.filter((task) => task.status === "done").length,
    overdue: tasks.filter((task) => task.status !== "done" && task.due_date && task.due_date < today).length
  };
}

function serveStatic(req, res) {
  const requestedPath = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requestedPath));
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "Forbidden" });
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return json(res, 404, { error: "Not found" });
  const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
  res.writeHead(200, { "content-type": types[path.extname(filePath)] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method;

  try {
    if (method === "POST" && url.pathname === "/api/auth/signup") {
      const body = await parseBody(req);
      const error = validateRequired(["name", "email", "password", "role"], body);
      if (error) return json(res, 400, { error });
      if (!["admin", "member"].includes(body.role)) return json(res, 400, { error: "Role must be admin or member." });
      if (String(body.password).length < 6) return json(res, 400, { error: "Password must be at least 6 characters." });
      const result = db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)").run(
        body.name.trim(),
        body.email.trim().toLowerCase(),
        hashPassword(body.password),
        body.role
      );
      const user = db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(result.lastInsertRowid);
      return json(res, 201, { user, token: signToken({ id: user.id }) });
    }

    if (method === "POST" && url.pathname === "/api/auth/login") {
      const body = await parseBody(req);
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(String(body.email || "").trim().toLowerCase());
      if (!user || !verifyPassword(body.password || "", user.password_hash)) {
        return json(res, 401, { error: "Invalid email or password." });
      }
      return json(res, 200, {
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
        token: signToken({ id: user.id })
      });
    }

    const user = requireAuth(req, res);
    if (!user) return;

    if (method === "GET" && url.pathname === "/api/me") return json(res, 200, { user });
    if (method === "GET" && url.pathname === "/api/dashboard") return json(res, 200, dashboard(user));
    if (method === "GET" && url.pathname === "/api/users") {
      return json(res, 200, db.prepare("SELECT id, name, email, role FROM users ORDER BY name").all());
    }
    if (method === "GET" && url.pathname === "/api/projects") return json(res, 200, listProjects(user));
    if (method === "GET" && url.pathname === "/api/tasks") return json(res, 200, listTasks(user));

    if (method === "POST" && url.pathname === "/api/projects") {
      if (!requireAdmin(user, res)) return;
      const body = await parseBody(req);
      const error = validateRequired(["name"], body);
      if (error) return json(res, 400, { error });
      const result = db.prepare("INSERT INTO projects (name, description, owner_id) VALUES (?, ?, ?)").run(
        body.name.trim(),
        String(body.description || "").trim(),
        user.id
      );
      db.prepare("INSERT INTO project_members (project_id, user_id) VALUES (?, ?)").run(result.lastInsertRowid, user.id);
      for (const memberId of body.memberIds || []) {
        db.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id) VALUES (?, ?)").run(result.lastInsertRowid, memberId);
      }
      return json(res, 201, { ok: true });
    }

    if (method === "POST" && url.pathname === "/api/tasks") {
      const body = await parseBody(req);
      const error = validateRequired(["title", "projectId"], body);
      if (error) return json(res, 400, { error });
      if (user.role !== "admin" && !isProjectMember(body.projectId, user.id)) {
        return json(res, 403, { error: "You can only create tasks inside your projects." });
      }
      const assigneeId = body.assigneeId || null;
      if (assigneeId && !isProjectMember(body.projectId, assigneeId)) {
        return json(res, 400, { error: "Assignee must be a project member." });
      }
      db.prepare(`
        INSERT INTO tasks (title, description, status, due_date, project_id, assignee_id, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        body.title.trim(),
        String(body.description || "").trim(),
        body.status || "todo",
        body.dueDate || null,
        body.projectId,
        assigneeId,
        user.id
      );
      return json(res, 201, { ok: true });
    }

    const taskMatch = url.pathname.match(/^\/api\/tasks\/(\d+)$/);
    if (taskMatch && method === "PATCH") {
      const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskMatch[1]);
      if (!task) return json(res, 404, { error: "Task not found." });
      if (user.role !== "admin" && task.assignee_id !== user.id && !isProjectMember(task.project_id, user.id)) {
        return json(res, 403, { error: "You do not have access to this task." });
      }
      const body = await parseBody(req);
      const status = body.status || task.status;
      if (!["todo", "in_progress", "done"].includes(status)) return json(res, 400, { error: "Invalid status." });
      db.prepare("UPDATE tasks SET status = ?, assignee_id = ?, due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
        status,
        body.assigneeId === undefined ? task.assignee_id : body.assigneeId || null,
        body.dueDate === undefined ? task.due_date : body.dueDate || null,
        task.id
      );
      return json(res, 200, { ok: true });
    }

    if (taskMatch && method === "DELETE") {
      if (!requireAdmin(user, res)) return;
      db.prepare("DELETE FROM tasks WHERE id = ?").run(taskMatch[1]);
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: "API route not found." });
  } catch (error) {
    const message = error.message.includes("UNIQUE") ? "Email already exists." : error.message;
    return json(res, 500, { error: message });
  }
}

http.createServer((req, res) => {
  if (req.url.startsWith("/api/")) return handleApi(req, res);
  return serveStatic(req, res);
}).listen(PORT, HOST, () => {
  console.log(`Team Task Manager running on http://${HOST}:${PORT}`);
});
