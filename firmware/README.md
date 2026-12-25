# PSoC 6 bench firmware

The first firmware checkpoint targets the Cortex-M4 on the **CY8CPROTO-062-4343W**. It scans CapSense every 20 ms, hands button events to the higher-priority Edge task, and prints a bench snapshot over KitProg3 UART once per second. The snapshot reports the slider position as a percentage for the bring-up check.

## Build and program

1. In ModusToolbox Project Creator, select **CY8CPROTO-062-4343W** and create **PSoC 6 MCU CAPSENSE buttons and slider (FreeRTOS)** outside this repository. Use the required ModusToolbox packs for your installation. Build and program the example once to confirm the buttons, slider, and LED on your kit. [Infineon template and setup](https://github.com/Infineon/mtb-example-psoc6-capsense-buttons-slider-freertos/tree/release-v4.2.1)
2. Add **retarget-io** in Library Manager. Keep the generated BSP, including its CapSense `Button0`, `Button1` and `LinearSlider0` widgets. Remove the example's `source/capsense_task.c` and `source/led_task.c`, then copy the files in this repository's `src/` to the ModusToolbox project's `source/`, replacing the example's `main.c`. [Infineon Retarget IO](https://github.com/Infineon/retarget-io)
3. Keep the example's `source/FreeRTOSConfig.h` with its 1 kHz tick and both allocation modes enabled. Retarget I/O brings in an RTOS abstraction library that uses static allocation. Set `configUSE_TICKLESS_IDLE` to `0` for the bench build and set `LDLIBS=-lm` in the generated project's Makefile for the sensor calculations.
4. Run `make build` then `make program` from the generated project or use the ModusToolbox IDE. Open the KitProg3 serial port at **115200 baud, 8 data bits, no parity, 1 stop bit**.

The Session 1 through Session 3 images linked using ModusToolbox Tools 3.9, Multi-Sense Pack 1.8 and Arm GCC 14.3.1. These builds used Retarget I/O 1.11.0 and the CapSense FreeRTOS example release linked above.

## Session 1 bench check

| Action | Expected board and UART behavior |
| --- | --- |
| Reset with both touch buttons released | Banner shows the board and build. LED4 is off. `scans` advances and `capSenseInit` and `scanErrors` stay zero. |
| Touch BTN0 and press it again | LED4 starts fast blinking. The snapshot shows `CRITICAL` and `calls=1` until the call is cleared. |
| Tap BTN1 | LED4 changes to two pulses followed by a pause after release. `taps` increments and state stays `CRITICAL`. |
| In quiet conditions, hold BTN1 for at least one second, continue holding, then release | LED4 goes off, state returns to `NORMAL`, and `holds` increments once. Release leaves `taps` unchanged. |
| Touch both ends of the slider and then release | `sliderPercent` follows the last touched position across the slider range. `sliderTouched` returns to zero on release. |

The hold check clears the local bench alert so trials can be repeated. The UART counters report local actions. The Wi-Fi build also records incidents and sends them to the server.

On the connected kit, Session 1 programmed through DAPLink over SWD at 100 kHz using connect-under-reset. UART showed the expected boot banner and 50 CapSense scans per second with zero scan errors. A hands-on trial with the Session 2 image showed a tap moving the LED mode from FAST to SILENCED while the call stayed CRITICAL. A hold returned it to NORMAL and OFF without incrementing the tap count. Touches near opposite slider ends reported 4% and 100%. The UART trace verifies the firmware modes. V1 still requires an independent physical touch-to-LED measurement.

Run `make -C firmware check` from the repository root to verify debounce, gestures and sensor processing on the host. Flashing, CapSense calibration, and physical input-to-LED timing require the board.

## Session 2 sensor bench check

The SAR samples RT1 on P10_2 at about 5 Hz. The firmware briefly excites the divider from P10_0 with P10_3 as its return. It uses the supply as the ADC reference, averages 16 ADC conversions per sample, and averages the last four valid temperatures. Ground-referenced measurements occupy the positive half of the signed 12-bit ADC range. The PDM/PCM block captures the left microphone in 320-sample frames at a nominal 16 kHz. The firmware removes the frame's DC component and reports relative RMS in PCM counts. [Kit schematic](https://www.infineon.com/assets/row/public/documents/30/60/infineon-cy8cproto-062-4343w-schematic-pcbdesigndata-en.pdf#page=6) · [Murata RT1 specifications](https://www.murata.com/-/media/webrenewal/products/thermistor/ntc/ncp/ncp18.ashx?cvid=20231225010000000000&la=en-sg#page=3)

| Action | Expected UART behavior |
| --- | --- |
| Leave the kit still at room temperature | `adcStatus` and `pdmStatus` are zero. Both validity flags become 1. The counters advance by about 5 temperature samples and 50 PCM frames per second. |
| Warm RT1 slowly, then let it cool | `temperatureRawMc` and `temperatureFilteredMc` track the change in milli-degrees Celsius. The filtered reading changes more gradually. Record the raw `adc` code alongside both temperatures. |
| Alternate quiet and a steady sound while pressing BTN0 | `soundRms` rises during sound and falls during quiet. Check that `pcmErrors` does not climb and that the Session 1 LED and button checks still pass. |

The Session 2 image reported about 5 temperature samples and 50 PCM frames per second on the kit. The corrected ADC conversion placed the idle filtered temperature near 24 °C. In one two-tone speaker trial, median RMS was 39–44 counts during the tones and 16–21 counts during the quiet intervals. A warm-up and cool-down trace against a room reference remains pending.

## Session 3 local WARNING check

The Edge task starts WARNING after two consecutive 20 ms frames exceed the applied RMS threshold. It clears WARNING after five consecutive frames at or below 75% of that threshold. Missing microphone data clears the acoustic WARNING. A bedside call takes LED priority, and a BTN1 hold returns to the current acoustic state.

The trial threshold starts at 40 PCM counts. The slider selects 20–200 counts in steps of 20. While idle, hold steady for one second, move by at least 10% and release. Right increases sensitivity. Hold the middle fifth for three seconds and release for automatic calibration. The recommendation uses 1.5 times the 80th percentile of 500 valid 20 ms levels, with a floor of 20. Missing frames and active calls reset the window. Values above 200 are unavailable. The dashboard offers Quiet (30), Balanced (60) and Busy (120) as lab presets. UART shows `soundThresholdRms`, the number of visible WARNING entries, and `ledModeSinceMs` on the board clock.

| Action | Expected behavior |
| --- | --- |
| Alternate quiet and a sustained sound above the selected level | UART switches between `NORMAL/OFF` and `WARNING/SLOW`. LED4 blinks slowly during WARNING. |
| Select a higher threshold and replay the same sound | UART reports the new threshold. The same sound stays below the threshold if the new setting is high enough. |
| Touch BTN0 while WARNING is active, then hold BTN1 while sound continues | LED4 switches to the fast CRITICAL pattern, then returns to the slow WARNING pattern after the hold. |

For V2, record the sound onset and LED response on the same physical timing reference. The UART timestamps describe when the firmware changed modes.

The programmed kit entered WARNING during both 900 Hz speaker tones at the default threshold. Median RMS was 46–61 counts during the tones and 15–19 counts during the quiet intervals. The board returned to NORMAL in the sampled quiet intervals.

## Sessions 5 and 6 Wi-Fi build

Use a copy of the working Session 3 ModusToolbox project. Copy the contents of `firmware/src` to its `source` folder and `firmware/deps/wifi-core-freertos-lwip-mbedtls.mtb` to its `deps`. Run `make getlibs`. The bench used Wi-Fi core 1.1.1 with the SDIO board configuration and [Infineon TCP example](https://github.com/Infineon/mtb-example-wifi-tcp-client) as the integration reference.

Set these entries in the generated Makefile, keeping the generated target and compiler settings.

```make
COMPONENTS=FREERTOS LWIP MBEDTLS SECURE_SOCKETS
DEFINES=CYBSP_WIFI_CAPABLE CY_RTOS_AWARE BEDSIDE_WIFI MBEDTLS_USER_CONFIG_FILE='"mbedtls_user_config.h"'
LDLIBS=-lm
```

In `source/FreeRTOSConfig.h` set `configMAX_PRIORITIES` to 10, `configTIMER_TASK_STACK_DEPTH` to 512, and `INCLUDE_uxTaskGetStackHighWaterMark` to 1. Keep the 1 kHz tick and disabled tickless idle. Run `make build` and program the image. Without `BEDSIDE_WIFI` the same sources build the local-only bench.

### Wireless provisioning and recording

Follow [the setup wizard](../README.md#set-up-one-or-more-boards-without-a-usb-data-connection) for wall power and multiple kits. The firmware samples SW2 before starting Wi-Fi because it shares the WLAN wake pin. The first two rows of the BSP em_eeprom bank are reserved for the opt-in Wi-Fi profile and the USB-enrolled setup key respectively. Leave both rows free of application data. A new enrolled board automatically starts its protected setup hotspot for five minutes. SW2 reopens setup on a provisioned board. The blink-code mode only applies to unregistered legacy manual setup. Reset loses the RAM event outbox, so drain it before reconfiguration. The USB path below applies when no profile is saved.

The [schematic](https://www.infineon.com/assets/row/public/documents/30/60/infineon-cy8cproto-062-4343w-schematic-pcbdesigndata-en.pdf#page=5) identifies LED4 as the user LED. Recording uses a 920 ms on and 80 ms off pattern. Defining `BEDSIDE_RECORD_LED` as an available GPIO with an active-high external LED and series resistor dedicates that output to recording and leaves LED4 on its usual patterns. Only enable this option with the extra hardware connected.

### Connect after power-up

Start the [lab Compose stack](../README.md#connect-the-wi-fi-board). Use an isolated 2.4 GHz WPA2-Personal network where peers can reach the Mac. Close other serial monitors, install pyserial in a Python virtual environment, and run this from the repository root on macOS, adjusting the port as needed.

```sh
python3 firmware/tools/provision.py /dev/cu.usbmodem1102 "$(ipconfig getifaddr en0)" --mac-dialog --keep-open
```

The helper waits for `WAIT_USB`, prompts locally, then transmits the settings through the USB serial cable. The board keeps them in RAM for retries. Reset the board to change networks or clear the running settings. Repeat setup after a reboot. Never put passwords in command arguments or commit them to a file.

This adapter can reset the PSoC when the serial session closes. Leave the helper running during the demo. The `--keep-open` option replaces the setup process with a serial monitor once the first requests succeed. It shows selected diagnostic counters for 75 seconds and reports changes in the link, alert mode, gesture counts, threshold, outbox and command results thereafter. Press Control-C to stop a foreground monitor. On a Mac with an active `local.mrts1053.bedside-uart` session, stop that session with `launchctl remove local.mrts1053.bedside-uart` before programming or opening another serial monitor.

The UART link goes from `WAIT_USB` to `JOINING` and `ONLINE`. Check `sent` every five seconds, `polls` every three seconds and `results` after a dashboard change. `WIFI_DOWN` indicates a failed association. `REST_DOWN` indicates a failed HTTP exchange. Compare the new threshold with `soundThresholdRms` and verify that the local slider can change it again. An immediate telemetry request on CRITICAL is a snapshot only. The board sends reliable events separately through the outbox.

### Session 6 call check

1. Open **Live Board** and tap BTN0 twice. Expect one CRITICAL call and a fast blink. The second press keeps the same call ID.
2. Select **Acknowledge**. The server records the action immediately. The board polls, applies the command and reports the result. Check for `led=ACKNOWLEDGED` and a triple blink with a long pause. The alert remains CRITICAL.
3. Wait until ten seconds after the first touch to check for one escalation. Hold BTN1 for at least one second, then release. Check the original call for one attendance event and verify that the LED returns to the current acoustic state.
4. Compare the event IDs and timestamps in **Calls** and **Event Ledger**. Upload delay and attendance use device uptime. Caregiver response and command confirmation use server time.

The RAM outbox has 16 slots. Admission reserves three per call and a separate buffer can hold one deferred call. The board retries the oldest event until its ID matches the receipt. If both buffers are exhausted, a further call completed before capacity returns stays local. Check `queuePressure` for capacity warnings. Reset clears unsent events and temporary Wi-Fi settings.
