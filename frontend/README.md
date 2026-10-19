# React frontend

This React app provides sign-in and registration, workspace selection and creation, and a workflow list with workflow creation.

## Run locally

Start the Rust API from the repository root:

```powershell
cargo run
```

In a second terminal, start the frontend:

```powershell
Set-Location frontend
pnpm install
pnpm dev
```

Open <http://127.0.0.1:5173/>. Vite proxies `/api` requests to the API at `http://127.0.0.1:8080`, so browser requests stay on the frontend origin during local development.

The API requires a verified email for sign-in. SMTP must be configured in the repository root `.env` to deliver verification emails.
