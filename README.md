# Team Task Manager

A full-stack web app for creating projects, assigning team tasks, and tracking progress with role-based access control.

## Features

- Signup and login with hashed passwords
- Admin and member roles
- Project creation and team member assignment
- Task creation, assignment, status updates, due dates, and deletion
- Dashboard metrics for projects, tasks, status counts, and overdue tasks
- REST API backed by SQLite
- Responsive frontend served by the Node backend

## Tech Stack

- Node.js HTTP server
- Built-in SQLite database through `node:sqlite`
- HTML, CSS, and vanilla JavaScript frontend
- Token-based authentication

## Run Locally

```bash
npm start
```

Open `http://localhost:3000`.

The app creates the SQLite database automatically at `./data/app.db`.

## Environment Variables

Create a `.env` file for local overrides:

```bash
PORT=3000
HOST=127.0.0.1
JWT_SECRET=use-a-long-random-secret
DATABASE_PATH=./data/app.db
```

On Railway, set `JWT_SECRET` and `DATABASE_PATH`. The server automatically binds publicly when Railway environment variables are present.

## Roles

### Admin

- Can create projects
- Can assign members to projects
- Can create tasks for any visible project
- Can delete tasks
- Can view all projects and tasks

### Member

- Can view projects they belong to
- Can create tasks inside their projects
- Can update task status
- Cannot create projects or delete tasks

## REST API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/auth/signup` | Create a user account |
| `POST` | `/api/auth/login` | Login and receive token |
| `GET` | `/api/me` | Current user |
| `GET` | `/api/users` | List users |
| `GET` | `/api/dashboard` | Dashboard counts |
| `GET` | `/api/projects` | List projects |
| `POST` | `/api/projects` | Create project, admin only |
| `GET` | `/api/tasks` | List visible tasks |
| `POST` | `/api/tasks` | Create task |
| `PATCH` | `/api/tasks/:id` | Update task status, assignee, or due date |
| `DELETE` | `/api/tasks/:id` | Delete task, admin only |

## Railway Deployment

1. Push this project to GitHub.
2. Create a new Railway project from the GitHub repository.
3. Add environment variable `JWT_SECRET` with a strong random value.
4. Add environment variable `DATABASE_PATH` as `./data/app.db`.
5. Railway will run `npm start` automatically.
6. Open the generated Railway URL and create the first admin account from the signup screen.

## Demo Video Flow

1. Signup as an admin.
2. Signup as a member in another browser or after logout.
3. Login as admin and create a project.
4. Add the member to the project.
5. Create tasks, assign due dates, and change statuses.
6. Show the dashboard counts and overdue filter.
7. Login as member and show restricted access.
