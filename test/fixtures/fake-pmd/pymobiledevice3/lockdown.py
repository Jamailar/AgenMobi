import os
class FakeLockdown:
    def __init__(self, serial):
        self.serial = serial
        self.paired = True
        self.product_version = os.environ.get("FAKE_PMD_VERSION", "27.0")
    @property
    def short_info(self):
        return {"DeviceName": "Test iPhone", "ProductType": "iPhone17,1", "ProductVersion": self.product_version}
    async def get_developer_mode_status(self):
        return os.environ.get("FAKE_PMD_DEVMODE", "1") == "1"
    async def close(self): pass
async def create_using_usbmux(serial=None, autopair=True, connection_type=None, pair_timeout=None, **kwargs):
    return FakeLockdown(serial)
