# CC3 · City in a Box — Working Demo

A small, working prototype of a municipal service platform. Residents submit service requests and track them, city staff work a queue and reply, and administrators see dashboards and manage user roles.

All data is **fictional sample data**. Do not enter real resident information into this demo.

## Watch the demo (40 seconds)

![CC3 demo: a resident reports a pothole, staff reply, and the dashboard](docs/demo/cc3-demo.gif)

A resident submits a pothole report with a photo, staff change its status and reply, then the dashboard and notification settings are shown. [Watch the full-quality video](docs/demo/cc3-demo.mp4). The data is fictional sample data.

## What you can do

| Role | Can do |
|---|---|
| **Resident** | Register or sign in, submit a service request (with category, location and description), track status, read city replies, and add comments. |
| **Staff** | See the work queue, search and filter requests, assign requests to themselves, change status and priority, reply to residents, and add internal notes that residents cannot see. Open the dashboard for counts, resolution times and department performance. |
| **Administrator** | Everything staff can do, plus change any person's role and department. |

When a resident replies to a request marked "Waiting on citizen", it automatically moves back to "In progress". Closing a request records a resolution time and stops new resident comments.

## Run it on Windows

1. **Install Node.js 22.13 or newer** (LTS) from https://nodejs.org. Accept the defaults.
2. **Install PostgreSQL 14 or newer** and create an empty database called `cc3`. Note the username, password and port you chose.
3. **Set the database address once.** Open Command Prompt and run (use your own username and password):

   ```
   setx DATABASE_URL "postgres://cc3:change-me@localhost:5432/cc3"
   ```

   Close that window. `setx` only applies to windows opened afterwards.
4. **Download the project** from GitHub (Code > Download ZIP) and unzip it to a folder, for example `C:\Projects\cc3`.
5. **Double-click `start.bat`.** The first run installs the packages CC3 needs (this takes a minute or two and needs internet access). A console window then opens and shows the address.
6. Open **http://localhost:3000** in your browser.

If `start.bat` reports that `DATABASE_URL` is not set, step 3 was not applied in the window you used. Open a new window and run the file again.

To stop the demo, close the console window or press `Ctrl+C`.

Windows support is not yet tested on a clean machine. The launcher has been written to handle the common first-run steps, but please report any step that does not work as described.

### Configuration

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string, for example `postgres://cc3:change-me@localhost:5432/cc3` |
| `PORT` | no | Web port (default 3000) |
| `HOST` | no | Listen address (default 127.0.0.1; use 0.0.0.0 in containers) |
| `STORAGE_BACKEND` | no | `local` (default, a folder) or `s3` (any S3-compatible service) |
| `UPLOAD_DIR` | no | With `local`: the folder for photos (default `data/uploads`) |
| `S3_BUCKET`, `S3_REGION` | with `s3` | Bucket name and region |
| `S3_ENDPOINT` | no | Set for MinIO or another gateway; leave empty for AWS S3 |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | with `s3` | Credentials (empty uses the default AWS credential chain) |

Photos are always served through the API after a permission check, whichever storage is used. Migrations in `migrations/` run automatically at startup. An advisory lock stops two instances from migrating at the same time.

### Command line alternative

```bat
cd C:\Projects\cc3-prox
set DATABASE_URL=postgres://cc3:change-me@localhost:5432/cc3
npm start
```

### Demo accounts

Click any of the buttons on the sign-in page to fill these in.

| Role | Email | Password |
|---|---|---|
| Resident | `citizen@demo.city` | `Citizen123!` |
| Staff | `staff@demo.city` | `Staff123!` |
| Administrator | `admin@demo.city` | `Admin123!` |

Other residents with the same password: `riley@demo.city`, `morgan@demo.city`. You can also create your own resident account from the sign-in page.

These passwords are public because this is a demo. Change them, or remove the demo accounts, before using the app for anything else.

## Try this walkthrough (about 5 minutes)

1. Sign in as **Resident**. Open **New request**, choose "Pothole", and submit a request.
2. Sign out. Sign in as **Staff**. Open **Work queue** and select your request.
3. Click **Assign to me**, change the status to **In progress**, and post a reply.
4. Tick **Internal note**, post a note, and see it appear for staff only.
5. Sign out and sign in as **Resident** again. The reply is visible, the internal note is not.
6. As **Staff**, open **Dashboard** to see the counts and department performance.
7. As **Administrator**, open **Users** and change a role. The change saves immediately.

## Run the automated tests

```bat
npm test
```

The tests reset a separate test database (set `TEST_DATABASE_URL`, default `postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test`) and check the main workflows: sign-in, permissions, request lifecycle, internal-note privacy, filters, dashboard data, admin safeguards, input validation, photo checks (type, size, access) and notification rules. The notification tests use the outbox, so they never contact a mail or SMS service.

## Reset the sample data

The sample data loads only into an empty database. To start over, drop and recreate the database, then start the app again.

## Project layout

```
cc3-prox/
├── migrations/            Versioned SQL migrations
├── start.bat              Windows launcher (double-click)
├── server.js              Starts the web server
├── package.json           npm scripts (no external dependencies)
├── src/
│   ├── api.js             REST API routes, permissions and validation
│   ├── app.js             Request routing and static file serving
│   ├── auth.js            Password hashing, sessions, role checks
│   ├── db.js              PostgreSQL pool, migrations, transactions
│   ├── seed.js            Loads sample data into an empty database
│   ├── notify.js          Email and text notifications (outbox, webhook, Twilio)
│   ├── uploads.js         Photo type checks, size limits and file names
│   ├── seed-data.js       Fictional departments, categories, users and tickets
│   ├── constants.js       Statuses, priorities, roles
│   └── http.js            JSON helpers and error type
├── public/
│   ├── index.html         Single page app shell
│   ├── app.js             Browser UI (plain JavaScript, no build step)
│   └── styles.css         Styles
└── test/
    └── app.test.js        Automated tests
```

## API overview

All endpoints are under `/api`. Signed-in requests send `Authorization: Bearer <token>`.

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/auth/register` | anyone | Create a resident account |
| POST | `/auth/login` | anyone | Sign in and receive a token |
| POST | `/auth/logout` | signed in | End the session |
| GET | `/me` | signed in | Current user |
| GET | `/meta` | signed in | Departments, categories, statuses, priorities |
| GET | `/tickets` | signed in | List requests (residents see their own). Filters: `status` (`active` or a status), `q`, `mine=1` |
| POST | `/tickets` | signed in | Submit a request |
| GET | `/tickets/:id` | owner or staff | Request with comments and history |
| PATCH | `/tickets/:id` | staff | Change `status`, `priority`, or `assignToMe` |
| POST | `/tickets/:id/comments` | owner or staff | Add a comment (`text`, and `internal` for staff) |
| GET | `/dashboard` | staff | Counts, resolution time, department and category breakdowns |
| GET | `/users` | administrator | List people and roles |
| PATCH | `/users/:id` | administrator | Change `role` and `departmentId` |
| POST | `/tickets/:id/attachments` | owner or staff | Upload a photo as `{ filename, data }` (base64). Closed requests take no new photos for residents |
| GET | `/attachments/:id` | owner or staff | Show a photo (sent with the sign-in token) |
| GET / PATCH | `/me/notifications` | signed in | Read or change `notifyEmail`, `notifySms` and `phone` |
| GET | `/notifications` | administrator | The 100 most recent notifications |
| GET | `/categories` | administrator | All categories, including inactive ones, with their response target |
| POST | `/categories` | administrator | Add a category: `name`, `departmentId`, `slaHours` (optional) |
| PATCH | `/categories/:id` | administrator | Change `name`, `departmentId`, `slaHours` (empty for none) or `active` |
| GET | `/s/:code` | anyone with the short link | Redirects to the request's status page |
| GET | `/public/requests/:token` | anyone with the link | Status of one request: category, status, dates and target. No descriptions, locations or names |
| GET | `/reports/requests.csv` | staff | The request list as CSV, with the same `status`, `q` and `mine` filters |
| GET | `/audit` | administrator | The 200 most recent changes to requests, roles, categories and exports |

## City sign-in (OpenID Connect)

Set these variables to let staff and residents sign in with the city's identity provider (Entra ID, Okta, Keycloak, and others) instead of CC3 passwords:

| Variable | Purpose |
|---|---|
| `OIDC_ISSUER` | The provider's issuer URL. CC3 reads its `/.well-known/openid-configuration` |
| `OIDC_CLIENT_ID` | The application (client) id registered with the provider |
| `OIDC_CLIENT_SECRET` | Client secret, if the application uses one |
| `OIDC_REDIRECT_URI` | Must match the registration exactly, for example `https://cc3.city.example/api/auth/oidc/callback` |
| `OIDC_GROUPS_CLAIM` | Token claim that lists groups (default `groups`) |
| `OIDC_ADMIN_GROUP`, `OIDC_STAFF_GROUP` | Group names that give the administrator or staff role. Everyone else is a resident |
| `LOCAL_LOGIN` | Set to `false` to turn off CC3 passwords once city sign-in works |

Roles are read from the groups at every sign-in, so removing someone from a group takes effect the next time they sign in. Only verified email addresses are accepted. A city account never takes over an existing CC3 account that has a password.

The sign-in flow uses PKCE and a one-time state value stored in the database, so it works across several app instances. The test suite runs the flow against a test identity provider that issues real signed tokens. It has not been tested against Entra ID, Okta or Keycloak. Check the redirect URI, groups and claims against your provider before go-live.

## Running in containers

The `docker-compose.yml` file starts the whole stack: nginx, two app instances, a worker, PostgreSQL, and MinIO for photo storage.

```bash
cp .env.example .env        # then change every password in .env
docker compose up --build -d
# open http://localhost:8080
docker compose up -d --scale app=3   # add web instances
```

Each app instance is stateless. Sessions, requests, photos and notifications live in PostgreSQL or the object store, so any instance can serve any request. Health checks are at `/healthz` (process up) and `/readyz` (database reachable). On shutdown, an instance finishes its current requests before closing the database.

## Background worker

Email and text messages are sent by a background worker, not by the web process. `npm start` runs a worker in the same process for convenience. In a scaled deployment, set `RUN_WORKER=false` on the web containers and run `npm run worker` (or `node worker.js`) in separate containers. Any number of workers can run at once. They coordinate through the `jobs` table, and each message is sent once even if a job is retried.

## Photos and notifications

**Photos.** Residents can attach a photo when they submit a request or later on the request page. Staff can add photos to any request. Accepted formats are JPEG, PNG and WebP, up to 5 MB each and 10 per request. The file type is checked from the file's contents, not its name. Photos are stored in `data\uploads` under random names, and they are only served to people who can see the request.

**Notifications.** Residents are told when a request changes status or staff reply. Staff are told when a resident replies to a request assigned to them. Internal notes never send anything. Messages are short and point people back to CC3, so reply text is not copied into an email or text.

Each person can turn email and text on or off under **Notifications** in the menu. Text messages need a mobile number in international format, for example `+15035551234`.

By default nothing leaves the computer. Each message is recorded in the database by the worker, and administrators can see the log on the **Users** page. To send for real, set these environment variables before starting the demo:

| Variable | Purpose |
|---|---|
| `CC3_EMAIL_PROVIDER` | `outbox` (default, record only) or `webhook` |
| `CC3_EMAIL_WEBHOOK_URL` | With `webhook`: the URL that receives a JSON POST with `from`, `to`, `subject` and `text` (for example, a small relay that sends through your mail server) |
| `CC3_EMAIL_FROM` | Sender shown on emails |
| `CC3_SMS_PROVIDER` | `outbox` (default) or `twilio` |
| `CC3_TWILIO_SID`, `CC3_TWILIO_TOKEN`, `CC3_TWILIO_FROM` | Twilio account details, used with `twilio` |
| `CC3_SMS_API_BASE_URL` | Base URL of the SMS API (Twilio-compatible). Leave empty for Twilio's public API; set it to an internal gateway for air-gapped sites |

Direct SMTP is not built in, to keep the demo free of dependencies. Using a relay or webhook is the intended route for now.

## Response targets, status links, exports and the audit log

- **Response targets.** Each category can have a target in hours (**Categories** page, administrators only). A new request gets a due date from its category's target. Changing a target does not move the due date of requests already submitted. The dashboard shows how many open requests are **overdue** and the share of resolved requests that met their target. A category with no target gives requests no due date.
- **Inactive categories** stay on old requests but cannot be chosen for new ones.
- **Status link.** Every request has a private short link, shown on the request page, for example `https://cc3.city.example/s/3f9a0c12bd4e`. It redirects to the request's status page, `/#/status/<token>`. The short code is random, like the token, so other requests cannot be guessed. It shows the request's progress without sign-in. The token is random, not the request number, so other requests cannot be guessed. Anyone with the link can see the status, so share it only with the resident.
- **CSV export.** The dashboard's **Download requests (CSV)** button saves the request list as a spreadsheet. The export leaves out descriptions and resident names. Values that a spreadsheet could run as formulas are prefixed so they stay as text.
- **Audit log.** Administrators see the **Audit log** page: who changed a request's status, priority or assignment, who changed a person's role, who changed a category, and who exported requests. Entries are written in the same transaction as the change they record. The log keeps everything; set a retention policy at the database level if the city requires one.

Not yet built: a map of request locations. Locations are still free text.

## Accessibility and languages

**Automated accessibility checks.** `test/a11y.test.js` loads every screen in headless Chrome and runs axe-core against WCAG 2.1 A and AA rules. Any serious or critical violation fails the test. The check needs Chrome; set `CC3_BROWSER` to its path if it is not in a standard location, and the test is skipped when no browser is found.

Automated checks find only part of accessibility. Before go-live, test with a keyboard only and with a screen reader (NVDA on Windows, VoiceOver on macOS) on the resident, staff and administrator screens, and check the colours against the city's own standard.

**Languages.** The interface uses English and Spanish. Every sentence the screens show is in `public/locales/en.json` and `public/locales/es.json`. Residents choose the language from the picker at the bottom of each screen; the choice is remembered in the browser and starts from the browser's language. Dates and times use the chosen language.

To add a language: copy `en.json` to a new file such as `fr.json`, translate the values (keep the `{name}` placeholders), then add the code and name to `LOCALES` in `public/app.js`. `test/i18n.test.js` checks that the files have the same keys and placeholders.

Not yet translated: messages from the server (validation errors, the `error` text that the screens display), notification emails and texts, the audit log's detail text, and category, department and resident names, which come from the data. Right-to-left languages are not supported yet.

## Known limits (read before you show this to anyone)

This is a **demo, not a production system**. Before real use, it would need at least:

- **Security review and hardening.** Session tokens are stored in the browser's local storage, there is no rate limiting on sign-in, and there is no HTTPS configuration. Passwords need a stronger policy and account recovery.
- **Identity integration.** Real deployments would use the city's single sign-on or directory service rather than local accounts.
- **Accessibility.** Automated checks run in the test suite (see Accessibility and languages above). Keyboard and screen-reader testing by people who use those tools has not been done.
- **Notifications are recorded, not sent, by default.** Set a provider (see below) before expecting real emails or texts.
- **Photos are stored on the local disk.** There is no virus scanning, image resizing or cloud storage.
- **Multi-city support, backups, audit retention and reporting exports.**
- **Public-facing deployment.** Hosting, monitoring and data retention rules depend on the city's policies.

## Next steps

1. Confirm the workflow matches how your city actually handles requests.
2. Replace the sample categories and departments with the real ones.
3. Connect a real email relay and SMS account, then test them with a few staff members.
4. Connect to the city's identity provider.
5. Plan a pilot with a single department.

## License

MIT


## Operations

**Logs.** Every request writes one JSON line to standard output with a `requestId`, method, path, status and duration. Send an `X-Request-Id` header to set your own ID, which the response echoes back. Query strings, passwords and session tokens are never logged. Set `LOG_LEVEL=warn` to quiet the request log.

**Metrics.** `GET /metrics` returns Prometheus text: request counts by method and status, request duration, and job counts by status (the queue depth). Set `METRICS_TOKEN` to require `Authorization: Bearer <token>`. Turn it on in production so the endpoint is not public.

**Sign-in limits.** Password sign-in and registration allow `SIGNIN_RATE_LIMIT` attempts (default 10) per client address every 15 minutes. The counter lives in PostgreSQL, so every instance shares the same limit. Behind a load balancer, set `TRUST_PROXY=true` so the client address comes from `X-Forwarded-For`. Only do that when the proxy sets that header itself.

**Backup.** Run `DATABASE_URL=postgres://... UPLOAD_DIR=/path/to/uploads scripts/backup.sh [folder]`. It writes `database.dump` (PostgreSQL custom format), `uploads.tar.gz` for the local photo folder, and `checksums.sha256`. Photos in S3 are not copied by this script: turn on bucket versioning or cross-region replication, or run `aws s3 sync` on a schedule.

**Restore.** Run `DATABASE_URL=postgres://... UPLOAD_DIR=/path/to/uploads scripts/restore.sh <backup folder>`. It checks the checksums first and refuses a damaged backup. The database restore drops and replaces existing CC3 tables, so restore into a new database unless you mean to replace the current one. The test suite runs a backup, restores it into an empty database, and checks that the tickets and dashboard numbers match (`test/ops.test.js`).

**Schedule.** Take a backup at least daily and keep copies off the server. Restore a copy into a separate database once a month to confirm the backup works.

## Read replica

Reports (the staff dashboard today) can read from a PostgreSQL streaming replica, which takes that load off the primary. Writes always go to the primary.

- Set `DATABASE_REPLICA_URL` to a connection string for a replica of the same database. The app opens it as a read-only session, so reporting code cannot change data by mistake.
- If the replica cannot be reached, the report is answered from the primary and the response header `X-Data-Source` says `primary-fallback`. Normal answers say `replica` or `primary`.
- Replication is asynchronous. A request submitted a moment ago can take a second or two to appear in reports. `/metrics` shows `cc3_replica_lag_seconds`, the replay delay, so you can alert when it grows.

To build a streaming replica on a server you control, run `pg_basebackup -h <primary> -U <replication user> -D <data dir> -X stream -R`, then start the new server with `hot_standby = on`. The `-R` flag writes the connection settings for you. Create the replication user with `CREATE ROLE ... WITH LOGIN REPLICATION`. Managed PostgreSQL services (Azure Database for PostgreSQL, RDS, Cloud SQL) offer read replicas as a setting, and you point `DATABASE_REPLICA_URL` at it.

The replica tests in `test/replica.test.js` run when `DATABASE_REPLICA_URL` is set and are skipped otherwise. With a replica configured, the suite checks that the dashboard returns identical numbers from the replica and the primary after replication catches up, that reports fall back to the primary when the replica is stopped, and that the lag metric is reported.

## Offline install (air-gapped or internet-connected)

Every release can ship as an offline bundle that runs with no internet access.

**Build the bundle** (on a machine with internet access, from a clean checkout):

```
scripts/build-bundle.sh
```

This writes `dist/cc3-<version>.tar.gz` and a `.sha256` checksum file. The bundle contains only committed files and the production dependencies pinned in `package-lock.json`.

**Install on the target machine.** You need Node 22.13 or newer and a PostgreSQL 16 database.

```
sha256sum -c cc3-<version>.tar.gz.sha256
tar -xzf cc3-<version>.tar.gz && cd cc3-<version>
DATABASE_URL=postgres://cc3:...@db-host:5432/cc3 PORT=3000 scripts/install-bundle.sh
```

Then check the install with `scripts/smoke.sh http://127.0.0.1:3000`. It signs in, lists requests, and reads the dashboard.

**Test the no-internet claim.** `unshare -n scripts/airgap-check.sh <command>` runs a command in a network namespace with only loopback and a fresh PostgreSQL. The install check runs the same way, so a passing run means the app works with no route out. Run it as root on Linux.

Text messages need an SMS gateway reachable from the network you install in. Set `CC3_SMS_API_BASE_URL` to its base URL. Email needs a relay set with `CC3_EMAIL_WEBHOOK_URL`.

Windows: the namespace check is Linux only, and the bundle has not been tested on Windows yet.

## City directory sign-in (LDAP or Active Directory)

Set `LDAP_URL` and staff can sign in with their directory username or email and password. CC3 never stores those passwords.

| Setting | Meaning |
|---|---|
| `LDAP_URL` | `ldap://host:389` or `ldaps://host:636`. Leave empty to turn directory sign-in off |
| `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` | Read-only service account used to find people and groups |
| `LDAP_USER_BASE` | Where people live, for example `ou=people,dc=city,dc=gov` |
| `LDAP_USER_FILTER` | Matches the typed name. Default matches `mail`, `uid` or `sAMAccountName` |
| `LDAP_ADMIN_GROUP_DN`, `LDAP_STAFF_GROUP_DN` | Groups that give the admin or staff role. Everyone else is a resident |
| `LDAP_GROUP_BASE` | Where the groups are. Defaults to the parent of the group DN above |
| `LDAP_CA_FILE` | The city's internal CA certificate, for `ldaps://` |

How it works: CC3 finds the person's entry with the service account, checks the password by binding as that person, then reads which groups list them as a member. Roles are refreshed at each sign-in, so removing someone from a group lowers their access the next time they sign in. Empty passwords are refused, and a name that matches more than one entry is refused.

Local accounts still work while directory sign-in is on, so there is always a way in if the directory is down. For a city that uses only the directory, set `LOCAL_LOGIN=false`. A directory outage then shows a clear message, and residents who registered locally cannot sign in until local sign-in is turned back on.

Verified: against a real OpenLDAP server (staff, admin, resident, wrong and empty passwords, and role changes after group edits), and by the automated tests in `test/ldap.test.js`, which use an in-process directory. Not yet verified: `ldaps://` with a city CA certificate, and Active Directory itself.

## Release signing

Release bundles are signed with the release key, which the city's release owner holds. The signing key never goes in the repository.

- **Sign a release:** `CC3_SIGNING_KEY=<key id> scripts/build-bundle.sh`. This writes `cc3-<version>.tar.gz.asc` next to the bundle. Without the setting, the build still runs but prints a warning that the bundle is unsigned, and release builds must set it.
- **Verify before installing:** `scripts/verify-bundle.sh cc3-<version>.tar.gz release-public-key.asc`. It checks the checksum and the signature with a temporary keyring, so it never changes your own keyring. Only install a bundle that reports "Signature OK".

Verified with a throwaway test key: a good bundle passes, a modified bundle fails the checksum, a bundle whose checksum was rewritten fails the signature, and a bundle signed by a different key fails. The test key was deleted afterward.
