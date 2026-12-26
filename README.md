# MRTS1053 — Offline-First Bedside Assistance

**Course:** MRTS1053 System Processor and Peripherals · Smart Healthcare & Assisted Living  
**Author:** Mohamad Nur Syazwan  
**Hardware:** Infineon `CY8CPROTO-062-4343W` (PSoC 6 Cortex-M4 + CYW4343W Wi-Fi)  
**Presentation Video:** [Watch on YouTube](https://youtu.be/cr6RTvLWJGY)  
**Repository:** https://github.com/syazwan089/MRTS1053-PSoC6-Bedside-Assistance

An offline-first bedside assistance prototype that guarantees immediate local feedback (`< 200 ms`) during Wi-Fi outages and synchronizes calls, escalations, and bedside attendance idempotently to a local caregiver dashboard when connectivity returns.

```mermaid
flowchart LR
    IN["Thermistor · PDM Mic · CapSense"] --> FW["PSoC 6 + FreeRTOS"]
    FW --> HMI["LED4 & KitProg3 UART"]
    FW <-->|"Wi-Fi HTTP REST (LAN)"| API["ASP.NET Core API & Dashboard"]
    API <--> DB["PostgreSQL Ledger"]
    API <--> STT["Local Whisper Worker (Optional)"]
    API -.->|"User-triggered, Read-only"| AI["Cloud AI Explanation (Optional)"]
```

---

## Repository Structure

| Path | Description |
|---|---|
| `firmware/` | ModusToolbox C + FreeRTOS firmware (`src/`), host C unit tests (`test/`), USB/Wi-Fi provisioning helpers (`tools/`), and [firmware guide](firmware/README.md). |
| `backend/` | ASP.NET Core REST API, PostgreSQL ledger, Cloud AI fact validator, and caregiver web dashboard (`wwwroot/`). |
| `transcription/` | Isolated Docker CPU speech-to-text worker (`faster-whisper`) for optional post-attendance voice notes. |
| `tests/` | Backend PostgreSQL integration tests (`.cs`), dashboard frontend unit tests (`.test.mjs`), V7 AI fixtures (`fixtures/v7/`), and lost-receipt fault-injection relay (`bench/`). |
| `docs/evidence/` | Captured hardware bench verification reports and CSV logs (Sessions 5 & 6, voice setup). |
| `compose.yaml` | Local Docker Compose stack (ASP.NET Core app, PostgreSQL 17, and local Whisper worker). |
| `compose.lab.yaml` | Optional override to publish port `5080` on the host LAN IP for physical PSoC 6 boards. |

---

## Quick Start (Run Without Hardware)

You can run and evaluate the full backend, PostgreSQL ledger, and caregiver dashboard on **macOS**, **Linux**, or **Windows** with **Docker**—no PSoC 6 kit or cloud API key is required.

### Prerequisites

- **macOS / Windows:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (includes Docker Compose v2; on Windows, enable the WSL 2 backend).
- **Linux:** [Docker Engine](https://docs.docker.com/engine/install/) with the `docker compose` plugin (run with `sudo` or add your user to the `docker` group).

### 1. Clone, generate a local `.env`, and start the stack

```sh
git clone https://github.com/syazwan089/MRTS1053-PSoC6-Bedside-Assistance.git
cd MRTS1053-PSoC6-Bedside-Assistance
```

**macOS / Linux (`bash` or `zsh`):**

```sh
if [ ! -f .env ]; then
    (umask 077; { printf 'POSTGRES_PASSWORD='; openssl rand -hex 24; } > .env)
fi
docker compose up -d --build --wait app
```

**Windows (`PowerShell`):**

```powershell
if (-not (Test-Path .env)) {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pw = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
    Set-Content -Path .env -Value "POSTGRES_PASSWORD=$pw" -Encoding Ascii
}
docker compose up -d --build --wait app
```

> **Note:** Keep the same `.env` when restarting an existing PostgreSQL volume. To stop services while keeping data, run `docker compose stop`. The first build also sets up the optional local speech worker (`transcription/`).

### 2. Open the Caregiver Dashboard

Open **[http://localhost:5080](http://localhost:5080)** in your browser:

- **Ward Overview (`#ward`):** Displays live hardware beds alongside four built-in **Simulated Beds (02–05)** so you can test the entire workflow immediately.
- **Try a full call lifecycle:** Open any simulated bed and use the floating simulator dock at the bottom:
  1. Click **Call** (simulates `BTN0`) → state enters `CRITICAL` and the top activity pill expands.
  2. Click **Acknowledge** → records caregiver response on the server clock.
  3. Click **Silence** (simulates `BTN1` tap) → mutes the alert while keeping the call open.
  4. Click **Attend** (simulates `BTN1` 1 s hold / swipe) → closes the call and records bedside attendance on the device clock.
  5. Use **Sound**, **Warm**, and the **Sound Threshold** slider (`20–200 RMS`) to test live charts and `WARNING` transitions.
- **Event Ledger & Separate Clocks:** Device uptime (`eventUptimeMs`) and server wall-clock (`UTC`) are stored and displayed separately—never mixed in a single subtraction.
- **Evidence Inspector (`</>`):** Open any bed and click the floating `</>` button to inspect raw telemetry, events, network gaps, and export **CSV / JSON** evidence.

### 3. Optional: Send a Synthetic Telemetry Sample

**macOS / Linux (`curl`):**

```sh
curl -i http://localhost:5080/api/v1/telemetry \
  -H 'Content-Type: application/json' \
  --data '{"deviceId":"P6-01","bootId":"demo","deviceUptimeMs":5000,"temperatureC":24.2,"soundRms":26,"soundThresholdRms":40,"state":"NORMAL","ledMode":"OFF","wifiConnected":true,"activeCallId":null}'
```

**Windows (`PowerShell`):**

```powershell
Invoke-WebRequest -Uri http://localhost:5080/api/v1/telemetry -Method Post -ContentType 'application/json' -Body '{"deviceId":"P6-01","bootId":"demo","deviceUptimeMs":5000,"temperatureC":24.2,"soundRms":26,"soundThresholdRms":40,"state":"NORMAL","ledMode":"OFF","wifiConnected":true,"activeCallId":null}'
```

The API returns `204 No Content`. After 15 seconds without a fresh sample, the dashboard marks the device **Stale** while preserving its last readings and active calls.

---

## Running the Test Suites

All automated tests can be run locally from the repository root:

```sh
# 1. Backend & PostgreSQL integration tests (runs in Docker against isolated schemas)
docker compose run --rm --build tests

# 2. Firmware C host unit tests (requires gcc/clang & make)
make -C firmware check

# 3. Dashboard frontend unit tests (requires Node.js 20+)
node --test tests/*.test.mjs
```

---

## Hardware & Firmware (`CY8CPROTO-062-4343W`)

The firmware runs under **FreeRTOS** with strict task priority separation so network stalls never delay local alerting:

1. **Edge Controller (highest)** — Owns `NORMAL`, `WARNING`, `CRITICAL` states and `LED4` output.
2. **CapSense (`~20 ms`)** — Scans `BTN0`, `BTN1`, and the 5-segment slider.
3. **Sensor Acquisition** — 20 ms PDM microphone frames (DC-removed RMS) and ~5 Hz SAR ADC thermistor (4-sample moving average).
4. **Wi-Fi REST & Bounded Outbox** — `POST /api/v1/telemetry` (every 5 s + immediate on `CRITICAL`), `GET /api/v1/commands` (every 3 s), idempotent `POST /api/v1/events` retries using stable `{deviceId}/{bootId}/{seq}` IDs.
5. **UART Diagnostics (`~1 Hz`)** — KitProg3 serial status and timing telemetry.

### Physical Controls & LED4 Patterns

| Input | Behavior |
|---|---|
| **`BTN0` touch** | Latches `CRITICAL` call, starts fast blink, queues `CALL_CREATED`, starts 10 s escalation timer. Repeat touches keep the same call active. |
| **`BTN1` short tap** (on release) | Silences fast blink locally (double blink + pause). Call remains `CRITICAL`. |
| **Slider swipe (left → right)** or **`BTN1` 1 s hold** | Logs `ATTENDANCE_RECORDED` under the active `callId`, cancels escalation, closes local call (works offline). |
| **Slider hold** | Adjusts local sound `WARNING` threshold (`20–200 RMS`). |
| **Remote Acknowledge** | Dashboard command applied on next 3 s poll → LED4 switches to triple blink + pause. |

### Connecting a Physical Board on a Lab LAN

> **Security notice:** This is an unauthenticated HTTP laboratory prototype. Only expose port `5080` on an isolated 2.4 GHz lab LAN with synthetic data. PostgreSQL remains private to the Docker network.

```sh
# macOS (replace en0 with your Wi-Fi interface if different)
BEDSIDE_LAB_IP="$(ipconfig getifaddr en0)" docker compose -f compose.yaml -f compose.lab.yaml up -d --build --wait app

# Linux
BEDSIDE_LAB_IP="$(hostname -I | awk '{print $1}')" docker compose -f compose.yaml -f compose.lab.yaml up -d --build --wait app
```

```powershell
# Windows (PowerShell — or set $env:BEDSIDE_LAB_IP = "<YOUR_LAN_IP>" manually)
$env:BEDSIDE_LAB_IP = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch 'Loopback|vEthernet' -and $_.IPAddress -notmatch '^169\.254\.' } | Select-Object -First 1 -ExpandProperty IPAddress)
docker compose -f compose.yaml -f compose.lab.yaml up -d --build --wait app
```

- For ModusToolbox build settings, KitProg3 flashing, USB provisioning (`firmware/tools/provision.py`), and wireless enrollment (`firmware/tools/enroll.py`), see **[firmware/README.md](firmware/README.md)**.
- To return to localhost-only mode: `docker compose up -d --wait app`.

---

## Optional Features

### Cloud AI Incident Explanation & Intelligence Workspace

Works **offline by default** using deterministic fact cards and local handover summaries. To enable optional OpenAI-backed fact ranking:

1. Add `OPENAI_API_KEY=<your-key>` to the local `.env` file (never commit `.env` to Git).
2. Restart or recreate the `app` container if needed.
3. Check **System Health** on the dashboard, then click **Generate summary** on any incident or use the **Intelligence** workspace with **Use OpenAI** checked.

The backend builds canonical fact IDs (`F1`, `F2`, …) and validates the model's strict JSON response against the PostgreSQL ledger; invalid or unsupported output falls back automatically to the deterministic fact card.

### Optional Scripted Voice Notes

After an online left-to-right attendance swipe, tapping `BTN1` within two minutes records a short scripted note (1–5 min max, default 3 min) and transcribes it locally inside the isolated `transcription` Docker container (`faster-whisper`). Recordings expire automatically after 24 hours and are never sent to the Cloud AI explanation endpoint.

---

## Documentation & Verification Evidence

- [Firmware Build & Bench Checklist](firmware/README.md)
- [Session 5 Evidence — Live Wi-Fi Telemetry & Remote Threshold](docs/evidence/session5.md)
- [Session 6 Evidence — Call Intake, Acknowledgment & Lost-Receipt Retry](docs/evidence/session6.md)
- [Voice Note Setup Notes](docs/evidence/voice-setup.md)
- [Lost-Receipt Fault-Injection Relay](tests/bench/README.md)
