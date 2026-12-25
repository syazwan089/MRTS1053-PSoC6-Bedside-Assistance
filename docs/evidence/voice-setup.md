# Wireless setup and caregiver note bench checks

## Hardware

ModusToolbox 3.9, Multi-Sense Pack 1.8 and Arm GCC 14.3.1 built the CY8CPROTO-062-4343W Wi-Fi image. It used 778,188 of 2,097,152 available flash bytes. The vendor linker layout produced an RWX warning. The ELF has two RWE load segments spanning startup tables and RAM code/data. The application has no configured Wi-Fi password in the image.

The KitProg3 programming log reported 772,096 bytes programmed and 6,656 bytes identical. The HEX file SHA-256 was `06325705d55b61b0d4deca4c706e0fef87abf41db3bffc99990695cab68ba68b`. The UART monitor observed the following after startup.

| Uptime (ms) | Touch scans | Scan errors | Temperature samples | PCM frames | PCM errors | Pending events | Link |
|---:|---:|---:|---:|---:|---:|---:|---|
| 8052 | 401 | 0 | 40 | 398 | 0 | 0 | WAIT_USB |
| 28052 | 1401 | 0 | 140 | 1396 | 0 | 0 | WAIT_USB |

## Software checks

- Seven host C tests passed, including the maximum hardware-based call ID, replay, PCM ordering, short final chunk, preemption, overflow, cancellation, timeout, form decoding and setup pulse groups.
- 49 Docker tests passed against isolated PostgreSQL schemas. They cover assigned bed conflicts, stale boot rejection, transfer validation, audio deletion, approved-only summaries and the local fact baseline.
- Eleven Node tests passed. In a separate temporary schema, the browser wizard assigned two distinct synthetic device IDs to beds 1 and 2.
- A synthesized spoken request for water and nurse notification went through the real local transcription container. The editable draft matched the script. The browser approved corrected wording, the local summary displayed the corrected report and a PostgreSQL count showed zero remaining audio chunks. No live AI provider was configured.

Physical hotspot commissioning, reboot retention, end-to-end board audio, simultaneous physical boards and measured trigger latency need separate hardware observations. Synthetic tests do not establish these results.

## Mac discovery update

The subsequent USB enrollment image revealed a formatting issue on the physical kit. The nano C library did not render a 64-bit hexadecimal ID. The corrected build renders two 32-bit halves, uses 778,764 bytes of flash and retains the vendor RWX linker warning. The updated HEX SHA-256 is `bb172cc77d3721362874080faa6f82bb58db75505b5ff20443e8344e3552d350`.

After flashing, the enrolled kit entered SETUP with zero scan and PCM errors at 8,052 ms. Its 16-character chip identifier matched the WPA2 hotspot discovered by the CoreWLAN helper. The local scan returned one enrolled board. This verifies physical discovery separately from network association, ward credential submission and power-cycle reconnect.

## Swipe attendance and separate recording taps

The revised Wi-Fi build uses 780,804 bytes of flash. After sector programming, the enrolled kit rejoined Wi-Fi and reported a 40 RMS threshold with an 86 RMS recommendation at 16,798 ms. For the first test call the device logged creation at 40,501 ms and attendance at 43,881 ms on the same boot, a 3,380 ms interval. The following telemetry showed NORMAL and LED off.

Seven host C executables, 15 Node tests and 53 Docker integration tests passed. A synthetic stream reached the firmware limit of 9,000 frames. Separate PostgreSQL API tests finalized 900 and 300 chunks for the default and one-minute settings and rejected excess chunks. The transcription container accepted 5,760,000 bytes of synthetic silence in a separate direct test. These checks do not measure physical Wi-Fi audio throughput or speech quality.
