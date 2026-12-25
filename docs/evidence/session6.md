# Session 6 · Real calls and lost receipts

The CY8CPROTO-062-4343W sent physical calls to the Docker API and PostgreSQL using boot `a227a5938bf9e504`. The [event ledger](session6-events.csv) and [call summaries](session6-calls.csv) preserve the server's UTC timestamps. Device times are milliseconds since boot. Empty intervals have no matching observation.

## Dashboard commands · V3 passed

The live dashboard changed the threshold from 40 to 66 RMS. The board reported the applied command, and the chart metadata and [UART transitions](session6-uart.csv) agreed. The first BTN0 test produced one open call. LED4 blinked fast. An escalation followed 10,005 ms after creation on the device clock.

| Observation for call 1 | Interval | Clock |
| --- | ---: | --- |
| Creation to first committed send attempt | 0 ms | Device |
| First server receipt to caregiver acknowledgment | 26,953 ms | Server |
| Acknowledgment to observed board result | 1,828 ms | Server |
| Creation to bedside attendance | 52,440 ms | Device |

The [next poll](session6-polls.csv) returned the command. The board reported `applied` and remained CRITICAL. The operator observed the triple blink. Holding BTN1 produced one attendance event and cleared the alert. Reposting the original creation payload from the Mac after attendance returned the first receipt and left the incident closed.

## Lost response · V5 passed

For call 2 the [lab relay](../../tests/bench/README.md) received the committed creation receipt and closed the board connection without returning it. The [two attempts](session6-retry.csv) are 1,120 ms apart on the board clock. They have the same event ID, event uptime and first receipt timestamp. PostgreSQL retained the first attempt and one incident. The UART outbox depth rose to one and drained to zero. Attendance came 7,140 ms after creation, before the escalation deadline. The operator reported a double blink, but UART counted no short tap for this call.

The relay was removed after the test. Wi-Fi remained associated. A zero upload wait means creation and the first send attempt shared a tick. Physical touch-to-LED latency requires an independent measurement.
