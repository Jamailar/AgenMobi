class UserspaceRsdTunnel:
    def __init__(self, serial=None, **kwargs):
        self.serial = serial
    async def aopen(self):
        return object()
    async def aclose(self): pass
