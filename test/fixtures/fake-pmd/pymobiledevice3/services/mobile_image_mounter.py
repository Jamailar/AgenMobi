from pymobiledevice3.exceptions import AlreadyMountedError
async def auto_mount(lockdown, **kwargs):
    raise AlreadyMountedError()
