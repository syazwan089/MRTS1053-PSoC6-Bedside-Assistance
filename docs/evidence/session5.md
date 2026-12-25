# Session 5 · P6-01 Wi-Fi bench check

The CY8CPROTO-062-4343W passed the Session 5 exit check on 15 December 2026. The dashboard displayed temperature and microphone RMS from the kit and confirmed a threshold of 66 RMS. The USB serial helper stayed open throughout the check. Closing the serial port had previously reset this kit and cleared its temporary network settings.

## Evidence from one boot

The capture covers 22:04:52 through 22:08:20 in Malaysia (UTC+8). The CSV files keep server timestamps in UTC. UART times are milliseconds since board startup.

| Source | Observation |
| --- | --- |
| [Telemetry](session5-telemetry.csv) | All 44 samples in this window contained both sensor readings. The median interval between server receipts was 4.996 seconds. The longest was 5.247 seconds. The sample set includes CRITICAL updates between periodic uploads. |
| [Command polls](session5-polls.csv) | The server completed 70 command polls. The median interval between completions was 3.018 seconds. |
| [Threshold result](session5-command.csv) | The server queued 66 RMS at 14:06:00.837405 UTC. The next poll returned the command. The server observed the applied result at 14:06:01.416929 UTC, 580 ms later. The next telemetry sample reported 66 RMS. |
| [USB diagnostics](session5-uart.csv) | From 18,052 to 92,052 ms of uptime, scan and PCM error counters stayed at zero. At 86,052 ms the threshold changed from 60 to 66 RMS and the result counter increased to one. |

The state samples include CRITICAL with FAST, CRITICAL with SILENCED, NORMAL with OFF and WARNING with SLOW. They establish the modes reported by the device. Physical LED timing needs an independent reference. The 580 ms interval measures one threshold request on the server clock.

Session 6 must verify that repeated delivery of a real call creates just one incident and that the dashboard distinguishes caregiver acknowledgment from the board applying it. No incident or attendance record is inferred from telemetry.
