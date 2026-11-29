import asyncio, base64, binascii, json, struct
from pymobiledevice3._log import record

SPS = binascii.unhexlify("4201010408000003009e0800000300009690004a10014039a5cb2b349265780b702020004000000300400000030042")

def _hvcc():
    out = bytearray(22)
    out[0] = 1
    out += bytes([1, 0x80 | 33, 0, 1]) + struct.pack(">H", len(SPS)) + SPS
    return bytes(out)

class ScreenStreamServer:
    def __init__(self, rsd, *, bind="127.0.0.1", http_port=8080, password=None, audio_default_on=True, **kwargs):
        self.bind, self.port, self.password = bind, http_port, password

    async def serve(self):
        server = await asyncio.start_server(self._handle, self.bind, self.port)
        async with server:
            await server.serve_forever()

    async def _handle(self, reader, writer):
        try:
            while True:
                line = await reader.readline()
                if not line:
                    return
                method, path, _ = line.decode().split(" ", 2)
                headers = {}
                while True:
                    h = await reader.readline()
                    if h in (b"\r\n", b""):
                        break
                    k, _, v = h.decode().partition(":")
                    headers[k.strip().lower()] = v.strip()
                expected = "Basic " + base64.b64encode(("agenmobi:" + (self.password or "")).encode()).decode()
                body = await reader.readexactly(int(headers.get("content-length", "0"))) if headers.get("content-length") else b""
                if headers.get("authorization") != expected:
                    writer.write(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    await writer.drain(); writer.close(); return
                if path == "/codec":
                    payload = json.dumps({"codec": "hev1.1.6.L153.B0", "description": base64.b64encode(_hvcc()).decode()}).encode()
                    writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + str(len(payload)).encode() + b"\r\nConnection: close\r\n\r\n" + payload)
                    await writer.drain(); writer.close(); return
                if path == "/stream.bin":
                    writer.write(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                    frames = [(1, b"early-delta"), (0, b"key-frame"), (1, b"delta-1"), (1, b"delta-2")]
                    for kind, data in frames:
                        msg = struct.pack(">I", len(data) + 1) + bytes([kind]) + data
                        # Split frames across chunks to exercise the parser.
                        for part in (msg[:3], msg[3:]):
                            writer.write(f"{len(part):x}\r\n".encode() + part + b"\r\n")
                        await writer.drain()
                    await asyncio.sleep(30)
                    return
                record(path, json.loads(body) if body else None)
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok")
                await writer.drain()
        except (ConnectionResetError, asyncio.IncompleteReadError, BrokenPipeError):
            pass
        finally:
            writer.close()
