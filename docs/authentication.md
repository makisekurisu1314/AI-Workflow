# Authentication API

Base path: `/api/auth`. Requests with bodies use JSON. Access tokens expire after 15 minutes. Refresh sessions have an absolute 30-day lifetime; rotation does not extend it. Cookie Max-Age is limited to the remaining session lifetime.

| Method/path | Body / authentication | Result |
| --- | --- | --- |
| POST /register | name, email, password | 201; account created and verification job queued |
| POST /login | email, password | data.access_token and data.user; refresh cookie |
| POST /refresh | refresh cookie; no body required | data.access_token and rotated cookie |
| POST /logout | optional refresh cookie | idempotent 200; revoke current session and clear cookie |
| POST /logout-all | Bearer access token | revoke all sessions and clear cookie |
| GET /api/users/me | Bearer access token; absolute path | user profile in data |
| POST /resend-verification | email | 202 generic response; verification job queued |
| POST /verify-email | token | verify email and atomically consume token |
| POST /forgot-password | email | 202 generic response; reset job queued |
| POST /reset-password | token, password | consume token, change password, revoke sessions |

All success responses use `{success:true,data:...}`. Message-only responses use `data.message`.
Errors use `{success:false,error:{code,message}}`, including JSON extraction failures (400/413/415/422).
All auth responses, including failures, have Cache-Control: no-store. Rate-limited errors include Retry-After.
Use the routes listed above. The health endpoint
remains `/api/v1/health` with its existing `{status:"ok"}` response. Google login and explicit account linking are implemented.

Refresh tokens are never returned in JSON. Browser clients must include credentials in requests. Cookies use HttpOnly, Secure, SameSite=Strict, Path=/api/auth, and no Domain attribute. Use HTTPS; set COOKIE_SECURE=false only for local HTTP development. Cross-site frontend deployments require a deliberate CORS/CSRF design before changing SameSite.

Verification tokens expire after 24 hours; password reset tokens after 30 minutes. Resending replaces the previous token. Tokens use 32 bytes from the OS CSPRNG; MongoDB stores SHA-256 hashes only. SMTP messages contain links to /verify-email#token=... and /reset-password#token=.... These are external frontend links; this API does not serve HTML or static assets. The external client extracts the fragment token and submits it to the appropriate POST endpoint. Login verifies the password first, then rejects unverified accounts with 403 EMAIL_NOT_VERIFIED without issuing any session or tokens. Refresh and protected profile access also require verified email.

Passwords use Argon2id v19 with m=19456 KiB, t=2, p=1 and fresh salts, following the [OWASP baseline](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Passwords must be 8–1024 bytes. Password hashing runs on Tokio's blocking pool with a process-wide maximum of four concurrent hashes. The existing 8-1024-byte password rule is retained pending the OpenAPI password-policy decision. Authentication checks active sessions and password credential tags, so revoked sessions and pre-reset access tokens fail immediately. Old access tokens within an active session remain valid until their 15-minute expiry. Refresh rotation uses one conditional MongoDB update; concurrent use of the same token has at most one winner. Replayed old tokens are rejected, without revoking the entire session family.

Login permits 5 attempts per normalized email per 15 minutes, including successful attempts. Verification/reset requests have separate limits with generic responses. The in-process limiter has a bounded 10,000-key map and resets on restart; multi-instance production deployments need shared rate limiting and edge/IP limits. It does not trust forwarded IP headers. Auth request bodies are limited to 16 KiB.

Audit events persist in auth_audit with event, optional user_id, and timestamp. Passwords, email token values, cookies, and JWTs are never logged. Restrict audit collection access and configure retention operationally. SMTP delivery failures are recorded as email_delivery_failed and retain the same public response. User actions and audit writes are not a cross-collection transaction; storage failures can return 500 after a state change. Resend verification or log in again as appropriate.

## Configuration

Copy .env.example to .env and supply JWT_SECRET (at least 32 random bytes), MongoDB settings, SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD and SMTP_FROM. SMTP_SECURITY accepts tls (default, implicit TLS) or starttls (required STARTTLS), both with certificate validation. When SMTP_PORT is omitted, tls uses 465 and starttls uses 587. SMTP_PORT can override the port with any integer from 1 to 65535. For a typical STARTTLS server, set SMTP_SECURITY=starttls and SMTP_PORT=587 together. Do not commit .env. Production should expose HTTPS through its reverse proxy.

Startup creates the unique users.email index and refresh token/session indexes. Existing duplicate email records must be resolved before startup; existing emails should be normalized to trimmed lowercase before rollout. Session storage moves to refresh_sessions because the old records serialized dates differently and lack session IDs. Existing sessions/JWTs require re-login. Old refresh_sessions data can be removed separately according to retention policy.

## Tests

`cargo test` runs API integration tests using in-memory repository and mail implementations.

To additionally exercise real MongoDB atomic updates, unique indexes, date predicates and reset behavior:

```powershell
$env:TEST_MONGODB_URI = 'mongodb://127.0.0.1:27017'
cargo test --test auth_api -- --include-ignored
```

The MongoDB test creates a uniquely named auth_integration_* database and drops that database on success. SMTP delivery requires deployment credentials and is not exercised by these tests.

All environment settings are loaded by AppConfig::from_env in src/app/config.rs. SMTP settings are grouped in AppConfig.smtp (SmtpConfig); SmtpMailer receives these settings through its constructor. COOKIE_SECURE defaults to true and accepts only true or false. Missing or empty SMTP settings, an invalid sender mailbox, and JWT secrets shorter than 32 bytes fail at configuration loading. Configuration structs omit Debug to avoid accidental credential logging.

MongoDB repositories and audit logging share the single client created in src/app/bootstrap.rs. Startup ensures a user_id index on refresh_sessions and a zero-second TTL index on the BSON date purge_at. Existing numeric expires_at values are backfilled into purge_at when absent. New sessions set both fields; revoked sessions are retained until their original expiration. MongoDB TTL deletion is asynchronous; authentication still checks expires_at and revoked_at immediately. The public UserResponse DTO lives only in src/modules/identity/api/dto/user_response.rs.


## Asynchronous mail delivery

A bounded process-local queue (256 pending jobs, one worker) handles account lookup, token storage and SMTP delivery.
Requests for existing and absent accounts enqueue the same job shape; public responses do not wait for SMTP.
Jobs have a 30-second SMTP timeout. Queue overflow returns the generic 500 error. This queue is not durable:
restart can lose pending jobs, and failed SMTP deliveries are audited without automatic retry. Users can resend.
Production guaranteed delivery requires a durable outbox and retry policy. Registration success means queued,
not delivered. No real SMTP messages are sent by the integration tests.

Refresh validates the user and creates the access token before its atomic rotation; post-rotation audit failure
is best-effort so it does not prevent returning the new cookie. Other auth writes and audits are still not a
cross-collection transaction. Password-reset token consumption has a per-token limit; shared/IP rate limiting
and a durable email outbox remain separate production improvements.

## External frontend links (API-only server)

PUBLIC_APP_URL is required and identifies the external frontend origin, for example https://app.example.com.
This server only exposes APIs: it does not provide /verify-email, /reset-password, /login or static assets.
Verification emails point to PUBLIC_APP_URL/verify-email#token=...; reset emails point to
PUBLIC_APP_URL/reset-password#token=.... Configure an actual frontend origin before testing email links.
The external frontend is responsible for reading the fragment, clearing it from browser history,
showing confirmation and submitting JSON to POST /api/auth/verify-email or POST /api/auth/reset-password.
The API does not consume tokens on GET and does not return HTML or redirect to a login page.
For shell/API testing, extract the token from the link and send it in the JSON request body.

Only HTTPS or loopback HTTP origins are accepted. Credentials, queries, fragments and path prefixes
are rejected in PUBLIC_APP_URL. API and frontend routing/CORS must be configured by the deployment;
no permissive CORS is enabled here. Password reset does not mark an unverified email as verified.
SMTP delivery remains asynchronous and has not been live-tested with production credentials.

PUT /api/users/me requires a verified, authenticated user and JSON {"name":"New name"}. The name is trimmed and must contain 1-100 Unicode characters. Other fields are rejected. The response is {success:true,data:User}; only name and updated_at are changed, and profile_updated is audited.
