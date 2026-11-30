# Clinica

Clinica is a responsive clinical-English learning app for doctors. It includes a 147-topic learning path, practice scenarios, vocabulary, scoring, pronunciation assessment, and an optional D-ID patient avatar.

## Accounts and learner data

- Email/password accounts are stored in PostgreSQL. Passwords are derived with Node's `scrypt`; plaintext passwords are never stored.
- Sign-in uses a random 256-bit, `HttpOnly`, `SameSite=Lax` session cookie. In production the cookie is also `Secure`.
- Session tokens are hashed in PostgreSQL and expire after 30 days. Expired sessions are cleared at startup.
- Learner progress is stored in the `learner_data` table as per-user JSONB. The app syncs course scores, vocabulary, placement results, pronunciation scores, and learning goals between devices. Audio and avatar transcripts are not included in that data.
- The first sign-in imports the existing `clinicaLearner` browser-local progress only when the account has no cloud data. Signing out clears that device's local copy.
- Password reset mail is sent through Resend when configured. Account registration works without email verification in this first account release; enable verification before opening registration publicly.

The server runs idempotent PostgreSQL table migrations on startup. No database credentials or email/API secrets belong in frontend files or GitHub.

## Run locally

Requirements: Node.js 22 or later and PostgreSQL 14 or later.

1. Create a local database named `clinica`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` for your local PostgreSQL instance. `DATABASE_SSL=disable` is appropriate for local development.
3. Install dependencies:

   ```sh
   npm install
   npm run serve
   ```

   `npm run serve` builds the static app and starts the server. The server reads `.env` automatically in development. Open `http://localhost:3000/login.html`. Tables are created automatically at startup.

The root URL redirects signed-out visitors to the login screen. The app can still be opened directly as a local file for the old browser-only prototype, but account and cross-device sync features require the HTTP server and PostgreSQL.

## Deploy from GitHub to Railway

1. Create a private or public GitHub repository and push this project. The included GitHub Actions workflow builds each push to `main` and each pull request.
2. In Railway, create a project from the GitHub repository and add a PostgreSQL service.
3. In the web service's Variables, reference the Postgres service's `DATABASE_URL`. Also set `PUBLIC_APP_URL` to the Railway HTTPS domain. Railway should use the private Postgres connection URL; keep `DATABASE_SSL=disable` for that private link unless your database provider requires TLS.
4. Railway uses `railway.toml` and the included Dockerfile. Its health check is `/api/health`; the service reports unhealthy until PostgreSQL connects and migrations complete.
5. Generate the Railway HTTPS domain. The included Dockerfile continues to start the pronunciation scorer on loopback, not as a public service.
6. To enable password reset email, set `RESEND_API_KEY` and a verified `AUTH_FROM_EMAIL`. Without these, account login and registration work but password recovery returns a clear configuration message.
7. Configure optional D-ID variables (`D_ID_AGENT_ID`, `D_ID_CLIENT_KEY`) only after setting allowed domains in D-ID Studio.

Never commit `.env`, database URLs, Resend secrets, or private D-ID keys. The browser-visible D-ID client key is restricted by D-ID's allowed-domain settings.

## Railway variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection URL from Railway |
| `PUBLIC_APP_URL` | For password reset links | The deployed HTTPS app origin |
| `RESEND_API_KEY` | For password reset mail | Server-only Resend API key |
| `AUTH_FROM_EMAIL` | For password reset mail | Verified sender address |
| `DATABASE_SSL` | No | Set to `require` only if the chosen PostgreSQL host requires TLS |
| `D_ID_AGENT_ID` | Optional | D-ID agent identifier |
| `D_ID_CLIENT_KEY` | Optional | Domain-restricted browser client key |
| `PRONUNCIATION_ENABLED` | Optional | Enables the included pronunciation service |

## Before public launch

This creates real accounts and stores learning history, so choose a privacy notice/retention policy and verify email ownership before inviting users publicly. OAuth/Google SSO, instructor/admin controls, email verification, account deletion/export UI, and production monitoring are not configured yet. The login screen intentionally offers only email/password; it does not show fake Google or browser-SSO buttons.

## Mobile web app

The five-item bottom navigation and responsive pages are retained. Serve the app over HTTPS and use the browser's Add to Home Screen / Install action. Authentication and cloud sync require an internet connection. The service worker caches static assets only; it does not cache authenticated HTML or account API responses.

## Pronunciation assessment

The app uses [Pronunciada](https://github.com/moglearn/pronunciada) as a self-hosted scorer. The Node server proxies recordings to its loopback-only HTTP service. Recordings are used for scoring and are not written to browser storage or server disk. Scores are practice feedback, not an official exam result. Review the upstream licensing audit before redistributing the bundled package.
