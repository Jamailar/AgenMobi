from pymobiledevice3._log import record
class AppServiceService:
    def __init__(self, rsd): pass
    async def __aenter__(self): return self
    async def __aexit__(self, *args): pass
    async def launch_application(self, bundle_id, kill_existing=True, **kwargs):
        record("launch", {"bundleId": bundle_id, "killExisting": kill_existing})
        return {}
    async def list_apps(self, **kwargs):
        return [
            {"bundleIdentifier": "com.apple.mobilesafari", "name": "Safari", "isFirstParty": True},
            {"bundleIdentifier": "com.example.my-app", "name": "My App", "isFirstParty": False},
            {"bundleIdentifier": "com.example.clip", "name": "Clip", "isAppClip": True},
        ]
