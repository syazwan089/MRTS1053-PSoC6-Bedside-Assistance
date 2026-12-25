"""Enroll a freshly flashed board via KitProg. The pairing key never goes to stdout."""
import argparse
import binascii
import os
from pathlib import Path
import re
import secrets
import time
import serial

ROOT = Path.home() / "Library/Application Support/MRTS1053/boards"


def enroll(port):
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(ROOT, 0o700)
    deadline = time.monotonic() + 75
    pending = None
    while time.monotonic() < deadline:
        line = port.readline(512)
        status = re.search(rb"link=(WAIT_USB|SETUP|WCM_ERROR|ONLINE|JOINING)",line)
        if status:
            print(status[1].decode("ascii"),flush=True)
        if pending is None and b"link=WAIT_USB" in line:
            key = secrets.token_hex(16).encode("ascii")
            pending = ROOT / (".pending-" + secrets.token_hex(8))
            with open(os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
                file.write(key)
                file.flush()
                os.fsync(file.fileno())
            frame = b"BDK1" + key
            frame += binascii.crc_hqx(frame, 0xffff).to_bytes(2, "big")
            # Match the KitProg bridge pacing used for USB provisioning.
            for offset in range(0, len(frame), 8):
                port.write(frame[offset:offset+8])
                port.flush()
                time.sleep(.015)
            del frame, key
        match = re.search(rb"enrolled=(P6-[0-9A-F]{16})\b", line)
        if match and pending:
            device = match[1].decode("ascii")
            pending.replace(ROOT / device)
            print("Enrolled", device, flush=True)
            return
    raise SystemExit("No USB enrollment confirmation. Check WAIT_USB and the board firmware.")


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("port")
    args.add_argument("--monitor", action="store_true")
    options = args.parse_args()
    with serial.Serial(options.port, 115200, timeout=1, exclusive=True) as uart:
        enroll(uart)
        if options.monitor:
            from provision import monitor
            monitor(uart.fileno())
