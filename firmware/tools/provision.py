"""Supply volatile WPA2 lab settings over KitProg UART without logging them."""
import argparse
import binascii
import getpass
import ipaddress
import os
import re
import select
import subprocess
import sys
import time

import serial


def prompt(secret, use_mac_dialog):
    label = "Wi-Fi password" if secret else "2.4 GHz lab Wi-Fi network name (SSID)"
    if not use_mac_dialog:
        return getpass.getpass(label + ": ") if secret else input(label + ": ")
    script = (f'text returned of (display dialog "{label}" with title "Bedside · USB setup" '
              'default answer "" buttons {"Cancel", "Continue"} default button "Continue" '
              'cancel button "Cancel"' + (' with hidden answer' if secret else '') + ')')
    result = subprocess.run(["osascript", "-e", script], capture_output=True, check=False)
    if result.returncode:
        raise SystemExit("Local setup cancelled or dialog unavailable.")
    return result.stdout.rstrip(b"\r\n").decode("utf-8")


def monitor(fd):
    """Drain the open bridge, emitting only counters and known state transitions."""
    deadline = time.monotonic() + 75
    pending = b""
    previous = {}
    while True:
        select.select([fd], [], [])
        chunk = os.read(fd, 2048)
        if not chunk:
            return
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()[-1024:]
        for line in lines:
            values = re.findall(
                rb"\b(?:uptimeMs|soundThresholdRms|scans|scanErrors|temperatureSamples|"
                rb"pcmFrames|pcmErrors|sent|polls|results|restStackWords|http|calls|taps|holds|"
                rb"outbox|queuePressure|edgeStackWords|eventHttp|btn1Active|btn1LastMs|ledModeSinceMs)=\d+\b"
                rb"|\bdeviceId=P6-[A-F0-9]{16}\b"
                rb"|\blink=(?:ONLINE|WIFI_DOWN|REST_DOWN|JOINING|SETUP|WAIT_USB)\b"
                rb"|\bstate=(?:NORMAL|WARNING|CRITICAL)\b"
                rb"|\bled=(?:OFF|SLOW|FAST|SILENCED|ACKNOWLEDGED|RECORDING)\b", line)
            changed = False
            for value in values:
                name, field = value.split(b"=")
                if name in (b"link", b"led", b"state", b"calls", b"taps", b"holds",
                            b"soundThresholdRms", b"queuePressure", b"outbox", b"results", b"btn1LastMs", b"btn1Active"):
                    changed |= previous.get(name) != field
                    previous[name] = field
            if values and (changed or time.monotonic() < deadline):
                print(b" ".join(values).decode("ascii"), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("port")
    parser.add_argument("server", type=ipaddress.IPv4Address)
    parser.add_argument("--mac-dialog", action="store_true")
    parser.add_argument("--ssid", help="Use this network name and prompt only for the password")
    parser.add_argument("--keep-open", action="store_true",
                        help="Keep the UART open on adapters that reset the board on close")
    args = parser.parse_args()
    with serial.Serial(args.port, 115200, timeout=0.5, exclusive=True) as uart:
        # A cold Wi-Fi start can exceed eight seconds. Closing the bridge to
        # retry during startup can reset the kit and restart the same delay.
        deadline = time.monotonic() + 60
        previous = None
        while True:
            line = uart.readline()
            status = re.search(rb"\blink=(STARTING|WAIT_USB|WCM_ERROR|ONLINE|WIFI_DOWN|REST_DOWN|JOINING)\b", line)
            if status and status[1] != previous:
                previous = status[1]
                print("USB setup status", previous.decode("ascii"), flush=True)
            if b"link=WAIT_USB" in line:
                break
            if b"link=WCM_ERROR" in line:
                raise SystemExit("Board Wi-Fi initialization failed.")
            if b"link=ONLINE" in line:
                raise SystemExit("Board already online.")
            if time.monotonic() >= deadline:
                raise SystemExit("Board is not waiting for setup. Reset it and try again.")
        ssid = (args.ssid or prompt(False, args.mac_dialog)).encode()
        if not 1 <= len(ssid) <= 32:
            raise SystemExit("Expected 1–32 bytes for the SSID.")
        key = prompt(True, args.mac_dialog).encode()
        if not 8 <= len(key) <= 63:
            raise SystemExit("Expected an 8–63 byte WPA2 passphrase.")
        frame = b"BDS5" + args.server.packed + bytes((len(ssid),len(key))) + ssid + key
        frame += binascii.crc_hqx(frame, 0xffff).to_bytes(2, "big")
        uart.reset_input_buffer()
        for offset in range(0, len(frame), 8):
            uart.write(frame[offset:offset+8])
            uart.flush()
            time.sleep(.015)
        del key, ssid, frame
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            line = uart.readline()
            if b"link=ONLINE" in line:
                print("Board reports Wi-Fi and HTTP online.", flush=True)
                if args.keep_open:
                    # Replace the provisioning process to discard all password buffers.
                    fd = uart.fileno()
                    os.set_inheritable(fd, True)
                    print("Keeping UART open until interrupted or unplugged.", flush=True)
                    os.execv(sys.executable, [sys.executable, __file__, "--monitor-fd", str(fd)])
                return
            if b"link=REST_DOWN" in line:
                raise SystemExit("Wi-Fi joined. Check the LAN address and dashboard port.")
            if b"link=WIFI_DOWN" in line:
                raise SystemExit("Wi-Fi join failed. Check the network and reset to enter settings again.")
        raise SystemExit("No online confirmation. Check board status.")


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "--monitor-fd":
            monitor(int(sys.argv[2]))
        else:
            main()
    except KeyboardInterrupt:
        pass
    except (OSError, serial.SerialException):
        raise SystemExit("Serial connection ended or unavailable.")
