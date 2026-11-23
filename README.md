<div align="center">
  <img src="frontend/public/gb-logo.jpg" alt="GeniusBees Logo" width="220"/>
  <h1>🐝 GeniusBees Worksheet Generator</h1>
  <p><strong>Create branded worksheets from HTML, edit them visually and export print-ready PDFs.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
    <img src="https://img.shields.io/badge/Vite-B73BFE?style=for-the-badge&logo=vite&logoColor=FFD62E" alt="Vite" />
    <img src="https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express" />
  </p>
</div>

## What is in this repository

| Folder | What it is | Built with |
| --- | --- | --- |
| `frontend/` | **Worksheet editor**: upload English or Sinhala worksheet HTML, edit it visually, export PDFs | React, Vite, Tailwind, Zustand |
| `backend/` | **Editor API**: staff login, PDF export with Puppeteer, AWS S3 save/load, MySQL | Node.js, Express |

## Before you start

| You need | For | Check |
| --- | --- | --- |
| [Git](https://git-scm.com/) | getting the code | `git --version` |
| [Node.js](https://nodejs.org/) **22.12 or newer** (includes npm) | editor frontend and backend (Puppeteer 25 needs it) | `node --version` |
| [MySQL](https://dev.mysql.com/downloads/) 8 server | editor backend accounts and worksheet records | `mysql --version` |
| An AWS account and S3 bucket | *optional*: the editor's cloud save/library | — |

## 1. Get the code

```bash
git clone https://github.com/RaagulGananathan13/Worksheet-generator.git
cd Worksheet-generator
```

Things that are deliberately **not** in Git, so every computer creates its own:

- `.env` files with passwords and keys. Copy them from the `.env.example` files.
- `node_modules/` folders. The install steps create them.

## 2. Run the worksheet editor

### Backend (API on port 3001)

```bash
cd backend
npm ci
```

`npm ci` installs the versions recorded in `package-lock.json` and also downloads the Chrome build that Puppeteer uses for PDF export.

Create `backend/.env` from the example (Windows: `copy .env.example .env`; macOS/Linux: `cp .env.example .env`), then edit it:

- `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`: your MySQL server. The database and tables are created automatically on first start.
- `JWT_SECRET`: a long random value.
- `AWS_REGION`, `AWS_S3_BUCKET`, `AWS_S3_KEY_PREFIX`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`: only needed for saving worksheets to S3.

```bash
npm run dev
```

It should print `Connected to MySQL database` and `Worksheet backend listening on http://localhost:3001`.

### Frontend (editor on port 5173)

In a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

Open `http://localhost:5173`. The frontend forwards `/api` calls to the backend on port 3001, so keep both running.

**Creating an account:** sign-up only accepts emails of the form `geniusbees.devNN@gmail.com` (1–3 digits, for example `geniusbees.dev01@gmail.com`) and passwords of at least 6 characters. Password reset shows the reset token on screen in this development setup.

## Tests

Run `npm test` in `backend` to check that the worksheet header and footer stay standard for long or unusual pasted HTML, in the editor preview and in PDF/print output. It uses the Chrome build that `npm ci` installs.

## Keeping data private

- Never commit `.env` files. The root `.gitignore` already excludes them.

## Working with another developer

**First time:** clone the repository, then follow the setup steps above. Install the frontend and backend dependencies and configure your own backend `.env` and MySQL server. Running `npm ci` in the repository root only installs the optional `convert.js` utility's dependencies; it does not install the frontend or backend.

**Later updates:** commit or stash your local work, then run this from the repository root:

```bash
git pull --ff-only
```

Pulling updates versioned files. It does not install packages, start services, or transfer another developer's `.env` or accounts.

If the frontend or backend dependency manifests changed, reinstall the affected application's dependencies:

```bash
npm ci --prefix frontend
npm ci --prefix backend
```

Restart affected servers after updating. If `git pull --ff-only` reports diverged commits, merge or rebase with your teammate instead of overwriting local work.

When sharing changes, commit source code, lockfiles, `.env.example` templates and tests. The root `.gitignore` excludes local environments, generated output and private runtime data. Ignore rules do not remove files already committed to Git.

## 🛠️ Tech stack

- **Editor frontend:** React 19, Vite 5, Tailwind CSS, Zustand
- **Editor backend:** Express 5, MySQL (mysql2), AWS SDK for S3, Puppeteer

## 🎨 Theme & design

The editor uses the **GeniusBees** identity and logo:

- **Primary:** Orange (`#F57C00`)
- **Secondary:** Green (`#4CAF50`) & Purple (`#7B1FA2`)
- **Background:** Clean White (`#FFFFFF`) with subtle surface layers.

## 🤝 Contributing

Contributions, issues and feature requests are welcome through this repository's Issues and Pull requests on GitHub.

---

<div align="center">
  <i>Built with ❤️ by GeniusBees</i>
</div>
