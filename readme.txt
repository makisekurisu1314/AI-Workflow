AI WORKFLOW AUTOMATION SYSTEM
Simple Startup Guide

============================================================
BEFORE YOU START
============================================================

Install these programs:

    - Rust
    - Node.js 20.19 or newer
    - pnpm
    - MongoDB Server and mongosh
    - MongoDB Database Tools, to import the provided database

MongoDB must use a single-node replica set named rs0 because the application
uses MongoDB transactions. If MongoDB is already configured as rs0, skip the
setup note below.

MongoDB setup note for Windows:

    1. Open the MongoDB configuration file as an administrator.
       For MongoDB 8.3 in its default location, it is usually:

           C:\Program Files\MongoDB\Server\8.3\bin\mongod.cfg

    2. Add this top-level section. If a replication section already exists,
       update it instead of adding a second one:

           replication:
             replSetName: rs0

    3. Save the file and restart the MongoDB service.
       The configuration file location may differ on your computer.

============================================================
STEP 1 - Start and prepare MongoDB
============================================================

    1. Check the MongoDB service:

           Get-Service MongoDB

    2. If its status is Stopped, open PowerShell as Administrator and run:

           Start-Service MongoDB

    3. Initialise the replica set once:

           mongosh "mongodb://127.0.0.1:27017/admin" --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"

    4. If MongoDB says it is already initialised, continue to Step 2.

============================================================
STEP 2 - Create the backend settings file
============================================================

    1. Open PowerShell in the project folder. In File Explorer, open the
       project folder, click the address bar, type powershell, and press Enter.

    2. Copy the example settings file:

           Copy-Item .env.example .env

    3. Open .env in a text editor. Set or check these local values:

           MONGODB_URI=mongodb://127.0.0.1:27017/?replicaSet=rs0
           MONGODB_DATABASE=ai_workflow
           PUBLIC_APP_URL=http://127.0.0.1:5173
           COOKIE_SECURE=false

    4. Add working SMTP email settings. Replace the example values for
       SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD, and SMTP_FROM.

       Use SMTP_SECURITY=tls with port 465, or SMTP_SECURITY=starttls with
       port 587. Email settings are required to start the application and
       send account verification links.

    5. Create two different random values for JWT_SECRET and
       CREDENTIAL_ENCRYPTION_KEY. Run this command twice in PowerShell:

           node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

       Put the first result in JWT_SECRET and the second in
       CREDENTIAL_ENCRYPTION_KEY. Keep both values private. Do not change
       CREDENTIAL_ENCRYPTION_KEY after saving service credentials.

    6. Save .env. Never put this file in a public repository.

============================================================
STEP 3 - Import the provided database
============================================================

The database backup is in database-export\ai_workflow. Import it after
MongoDB is ready and before starting the backend. Make sure the backend is
not running yet.

Open PowerShell in the project folder and run:

    mongorestore --uri="mongodb://127.0.0.1:27017/?replicaSet=rs0" --drop "database-export\ai_workflow"

The --drop option replaces matching collections in the local ai_workflow
database. Use it only when it is safe to replace that database's data.

============================================================
STEP 4 - Start the backend
============================================================

In the first PowerShell window, run this command from the project folder:

    cargo run --package ai_workflow --bin ai_workflow

Keep this window open. Wait until the API reports that it is listening on
http://127.0.0.1:8080.

============================================================
STEP 5 - Start the website
============================================================

Open a second PowerShell window in the project folder. Run:

    Set-Location frontend
    pnpm.cmd install --frozen-lockfile
    pnpm.cmd dev

Keep this window open too. The install command is needed the first time or
after frontend dependencies change. Later, run only pnpm.cmd dev.

============================================================
STEP 6 - Open and use the application
============================================================

Open this address in your browser:

    http://127.0.0.1:5173

The backend creates MongoDB indexes and system node definitions automatically.
If you imported the database above, sign in with the assessment account below.
If you start with an empty database, create an account and verify its email
before signing in.

============================================================
OPTIONAL SERVICES AND ASSESSMENT ACCESS
============================================================

AI, Google, Microsoft, GitHub, Discord, and other connected services need
their own keys or accounts. Configure these only if you need those features.

Assessment login account:

    Email: swensenl-wm23@student.tarc.edu.my
    Password: 123456Aa@

    Local MongoDB address: mongodb://127.0.0.1:27017/?replicaSet=rs0
    Local database name: ai_workflow

This login is for the application. The example local MongoDB setup does not
use a MongoDB username or password. Do not use this application account as a
MongoDB database account.

============================================================
COMMON PROBLEMS
============================================================

The backend cannot load .env
    Create .env from .env.example and start the backend from the project
    folder.

The backend cannot connect to MongoDB
    Make sure MongoDB is running and the MONGODB_URI value in .env is correct.

The application says MongoDB transactions are required
    Make sure MongoDB uses the rs0 replica set described above.

The verification email does not arrive
    Check the SMTP settings and the spam folder. Valid SMTP settings are
    required to register and verify an account.

The browser cannot sign in
    For local HTTP, make sure COOKIE_SECURE=false is set in .env. Restart the
    backend after changing .env.

============================================================
FILES TO INCLUDE IN THE SUBMISSION ZIP
============================================================

Include this readme.txt, database-export\ai_workflow, .env.example,
frontend/.env.example, source files, resources, Cargo.lock, and
frontend/pnpm-lock.yaml in the submission ZIP.
