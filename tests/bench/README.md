# V5 · Lose one committed response

Use the isolated lab LAN and a single provisioned test kit. The temporary Python 3 relay binds only to the specified lab address. It forwards the board's four REST routes to the Docker app on localhost. Keep the dashboard open on [localhost](http://localhost:5080/#overview).

1. Check the latest boot ID in the live ledger. Use the next sequence number from the UART `calls` count plus one. Start with no active call or queued event.
2. Return Docker to loopback, then start the relay with the exact next call ID. Replace the example ID below. The LAN dashboard is unavailable until the standard lab binding is restored.

```sh
docker compose up -d --wait app
python3 -u tests/bench/lost_receipt.py "$(ipconfig getifaddr en0)" P6-01/0123456789abcdef/2
```

3. Wait for fresh telemetry. Tap BTN0 once. The relay discards the first successful creation receipt after the server commits it. Check the two CSV rows for the same event ID, event uptime and server receipt, with a later send attempt. Confirm one call in **Live Board → Calls**. Hold BTN1 for one second to close it.
4. Stop the relay with Control-C. Restore the direct lab binding and verify fresh readings.

```sh
BEDSIDE_LAB_IP="$(ipconfig getifaddr en0)" docker compose -f compose.yaml -f compose.lab.yaml up -d --wait app
```

This test leaves the radio associated. V4 requires separate evidence of Wi-Fi loss.
