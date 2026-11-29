import os
from dataclasses import dataclass
@dataclass
class MuxDevice:
    devid: int
    serial: str
    connection_type: str
async def list_devices(usbmux_address=None):
    serials = [s for s in os.environ.get("FAKE_PMD_DEVICES", "FAKE-UDID").split(",") if s]
    return [MuxDevice(i, s, "USB") for i, s in enumerate(serials)]
