# Run Signal on your PC with a Cloudflare quick tunnel

For testing Phase 02. Cost: ₹0, no card, no account for the tunnel. Not for real users. Production hosting comes later.

## What runs
| Window | Command | Listens on | Reachable from the internet |
|---|---|---|---|
| API | `pnpm local:api` | `127.0.0.1:3001` | Yes, through the tunnel only |
| Worker (detection, alerts, clean-up) | `pnpm local:worker` | nothing | No |
| Monitor (scheduler + address checks) | `pnpm local:monitor` | nothing | No |
| Tunnel | `cloudflared tunnel --url http://127.0.0.1:3001` | nothing (connects outward) | |
| Dashboard | see step 7 | `localhost:5173` | No |

All commands are PowerShell, run in `D:\products\minifrontends\Signal`.

## 1. Install (once)
Node 22.12 or newer and pnpm are needed. Install the tunnel program:
```powershell
winget install --id Cloudflare.cloudflared
```
If `winget` is not available, use the Windows installer from https://developers.cloudflare.com/tunnel/downloads/. Open a new PowerShell window afterwards.
```powershell
pnpm install
```
```powershell
pnpm --filter @signal-sdk/monitor build
```

## 2. Get two things from the Supabase dashboard (read only)
- **Session pooler host:** Connect → Session pooler. It looks like `aws-0-ap-southeast-1.pooler.supabase.com`. Copy yours; do not guess it.
- **Certificate:** Project Settings → Database → SSL Configuration → Download certificate. Save it as `prod-ca-2021.crt` in a folder named `signal` in your user folder.

## 3. Create the settings files (local only)
Replace `PASTE-POOLER-HOST`:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\local-setup.ps1 -ProjectRef vlnyfxrravpipjjdqsou -PoolerHost PASTE-POOLER-HOST -CaCert "$HOME\signal\prod-ca-2021.crt"
```
It creates `.env.api`, `.env.worker`, `.env.monitor`, `.env.migrate` and `.env.roles.sql`. All are ignored by git. It never overwrites a file and never prints a password. `.env.local` is not touched.

## 4. Prepare the database (**this changes Supabase**: do it only when you decide to)
Rehearsed on a local copy with the same structure and permissions as your database, not on your database itself.

**4a. Record four migrations that are already applied.** Migrations 6–9 were applied with a Supabase tool that did not add them to the project's tracking table, so the migrate command would try to create the same tables again and fail. In the Supabase SQL editor, run:
```sql
INSERT INTO public.pgmigrations (name, run_on)
SELECT v.name, now()
FROM (VALUES ('1765360500000_jobs_incidents'), ('1765360600000_alerts'), ('1765360700000_monitors'), ('1765360800000_global_tables_rls')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM public.pgmigrations p WHERE p.name = v.name)
ORDER BY v.name;
```

**4b. Add your database password** (Project Settings → Database) to `.env.migrate`, in place of `PUT-DATABASE-PASSWORD-HERE`. If it contains symbols, write `@` as `%40`, `:` as `%3A`, `/` as `%2F`, `?` as `%3F`, `#` as `%23`, `%` as `%25`.
```powershell
notepad .env.migrate
```

**4c. Apply the 11 waiting migrations:**
```powershell
pnpm local:migrate
```

**4d. Give the three service accounts their passwords.** Copy the statements, paste them into the SQL editor, run them, and do not save that query.
```powershell
Get-Content .env.roles.sql | Set-Clipboard
```

**4e. Remove the two files you no longer need** (one holds your admin password):
```powershell
Remove-Item .env.roles.sql, .env.migrate
```

## 5. Start the three services (one window each)
```powershell
pnpm local:api
```
```powershell
pnpm local:worker
```
```powershell
pnpm local:monitor
```
Check the API can reach the database (`ready` means yes):
```powershell
Invoke-RestMethod http://127.0.0.1:3001/readyz
```

## 6. Start the tunnel (its own window; leave it open)
```powershell
cloudflared tunnel --url http://127.0.0.1:3001
```
It prints an address like `https://words-words.trycloudflare.com`. Check it from another window, with your address:
```powershell
Invoke-RestMethod https://YOUR-TUNNEL.trycloudflare.com/healthz
```
If cloudflared refuses to start a quick tunnel, look for a `config.yaml` in `$HOME\.cloudflared`: quick tunnels do not work while one is there.

## 7. Start the dashboard (its own window)
```powershell
$env:VITE_API_BASE_URL = 'http://127.0.0.1:3001'; $env:VITE_INGEST_URL = 'https://YOUR-TUNNEL.trycloudflare.com'; pnpm exec vite --host localhost --port 5173 --strictPort
```
Open http://localhost:5173 (not `127.0.0.1`) and sign in with email and password. The Supabase values come from your `.env.local`. Google and GitHub sign-in work here only if `http://localhost:5173` is an allowed redirect address in Supabase.

## 8. Point your test function at the tunnel
In the dashboard create a project (Supabase workflow) and a **test** key. The Setup screen shows `http://127.0.0.1:3001` as the ingest address because that is what the dashboard uses. A function in Supabase cannot reach your PC by that address: use the tunnel address.

Deploying a function and setting its secrets changes the Supabase project you deploy to. A separate free project for the test app is cleanest; the example is in `examples/supabase-stripe/README.md`. Secrets to set there: `SIGNAL_INGEST_URL` (the tunnel address) and `SIGNAL_API_KEY`, plus the provider's test-mode keys.

## When the tunnel address changes
Every time `cloudflared` starts, it gets a **new random address**. Restarting the API, worker or monitor does not change it while the tunnel window stays open.

After restarting the tunnel:
1. Set the new address on the test function (no redeploy needed):
```powershell
supabase secrets set SIGNAL_INGEST_URL=https://YOUR-TUNNEL.trycloudflare.com --project-ref YOUR-TEST-PROJECT-REF
```
2. If email alerts are on: change `PUBLIC_API_URL` in `.env.worker` and restart the worker. Links in older emails stop working.

Nothing changes in Stripe or Resend (they call your function, not Signal) or in the local dashboard.

While the tunnel or PC is off, your function keeps working, but reports sent then are very likely lost.

## Email alerts (optional)
In `.env.worker` remove the `#` from every mail line and fill them in (Gmail needs an App Password). Remove the `#` from `ALERT_TOKEN_SECRET` in `.env.api` too; the two values must match. Set `PUBLIC_API_URL` to the tunnel address. Restart API and worker. Test-environment alerts are off by default.

## Stop
Press `Ctrl+C` in each window.

## Know the limits
- Anyone who has the tunnel address can reach the API. Sign-in and keys are still required, but keep the address private and stop the tunnel when you are not testing.
- Address checks ask `1.1.1.1` and `8.8.8.8` for names (`MONITOR_DNS_SERVERS` in `.env.monitor`), because Node often finds no working DNS server on Windows. Those two see the host names you check; your router's address (`ipconfig /all`) works too.
- The monitor fetches addresses from your PC. The app refuses private and home-network addresses; there is no separate firewall until real hosting.
- The API believes a visitor's address only from the tunnel program on this PC (`TRUSTED_PROXIES=127.0.0.1`), so per-address limits apply to each visitor, not to the tunnel.
- Quick tunnels have no uptime promise and allow 200 requests at once.

## Later, on a real host
`pnpm --filter @signal/api start`, `pnpm --filter @signal/worker start` and `pnpm --filter @signal/worker start:monitor` read settings from the environment (no file). Names are in `.env.example`. Set `TRUSTED_PROXIES` to the host's proxy addresses.
