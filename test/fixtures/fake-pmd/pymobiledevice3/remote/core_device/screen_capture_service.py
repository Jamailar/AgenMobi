import struct, zlib
def _png(width, height):
    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
class ScreenCaptureService:
    def __init__(self, rsd): pass
    async def __aenter__(self): return self
    async def __aexit__(self, *args): pass
    async def capture_screenshot(self, display_unique_id=None):
        return {"image": _png(1179, 2556)}
