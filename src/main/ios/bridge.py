#!/usr/bin/env python3
"""AgenMobi iOS bridge, built on pymobiledevice3.

Speaks JSON lines with the Electron main process: one object per line on stdout,
logs on stderr. It has three modes.

  probe              Print whether pymobiledevice3 is importable and new enough.
  watch              Print the USB-attached iOS devices whenever the list changes.
  serve --udid UDID  Pair, mount the Developer Disk Image, open the no-root userspace
                     tunnel and run pymobiledevice3's ScreenStreamServer on 127.0.0.1.
                     That server carries the HEVC screen stream (/codec, /stream.bin)
                     and the HID input endpoints (/touch, /button, /key, /clipboard)
                     that Xcode 27's Device Hub uses on iOS 27 and later.
                     Requests on stdin: {"id": 1, "op": "screenshot" | "launch" | "apps" | "info"}.

One serve process drives one phone: pymobiledevice3's userspace TCP stack is a
process-wide singleton, so each device gets its own process and tunnel.
"""

import argparse
import asyncio
import base64
import contextlib
import json
import logging
import os
import sys
from typing import Any, Optional

MIN_IOS_MAJOR = 27
logger = logging.getLogger("agenmobi.ios")


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def fatal(code: str, message: str) -> None:
    emit({"event": "fatal", "code": code, "message": message})


def pmd_version() -> Optional[str]:
    try:
        from importlib.metadata import version

        return version("pymobiledevice3")
    except Exception:
        return None


def capabilities() -> Optional[str]:
    """Return a reason this pymobiledevice3 cannot drive iOS 27 phones, or None when it can."""
    try:
        import pymobiledevice3  # noqa: F401
    except ImportError:
        return "PYMOBILEDEVICE3_MISSING"
    try:
        from pymobiledevice3.remote.core_device.hid_service import UniversalHIDServiceService  # noqa: F401
        from pymobiledevice3.remote.core_device.screen_stream import ScreenStreamServer  # noqa: F401
        from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel  # noqa: F401
    except ImportError:
        return "PYMOBILEDEVICE3_OUTDATED"
    return None


def ios_major(version: Optional[str]) -> int:
    try:
        return int(str(version).split(".")[0])
    except (TypeError, ValueError):
        return 0


# --------------------------------------------------------------------------- probe


def probe() -> int:
    problem = capabilities()
    emit({"event": "probe", "ok": problem is None, "code": problem, "version": pmd_version(),
          "python": sys.executable, "pythonVersion": sys.version.split()[0]})
    return 0 if problem is None else 3


# --------------------------------------------------------------------------- watch


async def read_identity(serial: str) -> dict[str, Any]:
    from pymobiledevice3.lockdown import create_using_usbmux

    lockdown = await create_using_usbmux(serial=serial, autopair=False, connection_type="USB")
    try:
        info = lockdown.short_info
        paired = bool(getattr(lockdown, "paired", False))
        return {
            "name": info.get("DeviceName") or "",
            "productType": info.get("ProductType") or "",
            "version": info.get("ProductVersion") or "",
            "paired": paired,
        }
    finally:
        with contextlib.suppress(Exception):
            await lockdown.close()


async def watch(interval: float) -> int:
    from pymobiledevice3 import usbmux

    identities: dict[str, dict[str, Any]] = {}
    retry_at: dict[str, float] = {}
    last: Optional[str] = None
    loop = asyncio.get_running_loop()
    while True:
        try:
            listed = await asyncio.wait_for(usbmux.list_devices(), timeout=5)
            attached = [device.serial for device in listed if device.connection_type == "USB"]
            error = None
        except asyncio.TimeoutError:
            attached, error = [], "usbmuxd did not answer within 5s"
        except Exception as exc:  # usbmuxd missing or restarting
            attached, error = [], f"{type(exc).__name__}: {exc}"
        for serial in list(identities):
            if serial not in attached:
                identities.pop(serial, None)
                retry_at.pop(serial, None)
        for serial in attached:
            known = identities.get(serial)
            # Unpaired phones report little; read them again until the pairing shows up.
            if known and (known.get("paired") or loop.time() < retry_at.get(serial, 0)):
                continue
            try:
                identities[serial] = await asyncio.wait_for(read_identity(serial), timeout=8)
            except Exception as exc:
                identities[serial] = {"name": "", "productType": "", "version": "", "paired": False,
                                      "error": f"{type(exc).__name__}: {exc}"}
            retry_at[serial] = loop.time() + 4
        devices = [{"udid": serial, "connection": "usb", **identities[serial]} for serial in attached]
        snapshot = json.dumps({"devices": devices, "error": error}, sort_keys=True)
        if snapshot != last:
            last = snapshot
            emit({"event": "devices", "devices": devices, "error": error})
        await asyncio.sleep(interval)


# --------------------------------------------------------------------------- serve


async def pair(udid: str):
    """Open a paired lockdown session, reporting while the phone waits for "Trust This Computer"."""
    from pymobiledevice3.exceptions import (
        PairingDialogResponsePendingError,
        PasswordRequiredError,
        UserDeniedPairingError,
    )
    from pymobiledevice3.lockdown import create_using_usbmux

    reported = None
    while True:
        try:
            return await create_using_usbmux(serial=udid, autopair=True, connection_type="USB", pair_timeout=10)
        except PasswordRequiredError:
            state = "unlock"
        except (PairingDialogResponsePendingError, asyncio.TimeoutError, TimeoutError):
            state = "trust"
        except UserDeniedPairingError:
            fatal("PAIRING_DENIED", "手机上选择了不信任此电脑。请重新插拔数据线，并在手机上点「信任」。")
            raise SystemExit(4)
        if state != reported:
            reported = state
            emit({"event": "status", "state": state})
        await asyncio.sleep(2)


async def prepare(udid: str):
    from pymobiledevice3.exceptions import AlreadyMountedError, DeveloperModeIsNotEnabledError
    from pymobiledevice3.services.mobile_image_mounter import auto_mount

    emit({"event": "status", "state": "pairing"})
    lockdown = await pair(udid)
    version = lockdown.product_version
    info = {"udid": udid, "version": version, "name": lockdown.short_info.get("DeviceName") or "",
            "productType": lockdown.short_info.get("ProductType") or ""}
    if ios_major(version) < MIN_IOS_MAJOR:
        fatal("IOS_TOO_OLD", f"这台手机是 iOS {version}，原生投屏和触控需要 iOS {MIN_IOS_MAJOR} 或更高版本。")
        raise SystemExit(5)
    try:
        developer_mode = await lockdown.get_developer_mode_status()
    except Exception:
        developer_mode = True  # The mount below reports it precisely when this value is unavailable.
    if not developer_mode:
        fatal("DEVELOPER_MODE_OFF", "请在手机「设置 > 隐私与安全性 > 开发者模式」中打开开发者模式，重启手机后再连接。")
        raise SystemExit(6)
    emit({"event": "status", "state": "mounting"})
    try:
        await auto_mount(lockdown)
    except AlreadyMountedError:
        pass
    except DeveloperModeIsNotEnabledError:
        fatal("DEVELOPER_MODE_OFF", "请在手机「设置 > 隐私与安全性 > 开发者模式」中打开开发者模式，重启手机后再连接。")
        raise SystemExit(6)
    finally:
        with contextlib.suppress(Exception):
            await lockdown.close()
    return info


def app_entry(app: dict[str, Any]) -> Optional[dict[str, Any]]:
    bundle = app.get("bundleIdentifier") or app.get("CFBundleIdentifier")
    if not bundle:
        return None
    name = app.get("name") or app.get("CFBundleDisplayName") or app.get("CFBundleName") or bundle
    first_party = bool(app.get("isFirstParty", str(bundle).startswith("com.apple.")))
    hidden = bool(app.get("isHidden", False)) or bool(app.get("isAppClip", False))
    if hidden:
        return None
    return {"bundleId": bundle, "name": name, "userApp": not first_party}


async def handle(rsd, request: dict[str, Any], info: dict[str, Any]) -> Any:
    from pymobiledevice3.remote.core_device.app_service import AppServiceService
    from pymobiledevice3.remote.core_device.screen_capture_service import ScreenCaptureService

    op = request.get("op")
    if op == "info":
        return info
    if op == "screenshot":
        async with ScreenCaptureService(rsd) as service:
            response = await service.capture_screenshot()
        return {"png": base64.b64encode(response["image"]).decode()}
    if op == "launch":
        bundle_id = str(request.get("bundleId") or "")
        if not bundle_id:
            raise ValueError("bundleId is required")
        async with AppServiceService(rsd) as service:
            await service.launch_application(bundle_id, kill_existing=False)
        return {"bundleId": bundle_id, "requested": True}
    if op == "apps":
        async with AppServiceService(rsd) as service:
            apps = await service.list_apps(include_app_clips=False, include_hidden_apps=False, include_internal_apps=False)
        entries = [entry for entry in map(app_entry, apps) if entry]
        return sorted(entries, key=lambda item: (not item["userApp"], item["name"].lower()))
    raise ValueError(f"unknown op {op!r}")


async def read_requests(rsd, info: dict[str, Any], done: asyncio.Event) -> None:
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=1024 * 1024)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    tasks: set[asyncio.Task[None]] = set()

    async def answer(request: dict[str, Any]) -> None:
        try:
            emit({"id": request.get("id"), "ok": True, "result": await handle(rsd, request, info)})
        except Exception as exc:
            logger.exception("request %s failed", request.get("op"))
            emit({"id": request.get("id"), "ok": False, "error": f"{type(exc).__name__}: {exc}"})

    while True:
        line = await reader.readline()
        if not line:
            break
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue
        task = asyncio.create_task(answer(request))
        tasks.add(task)
        task.add_done_callback(tasks.discard)
    done.set()


async def wait_for_port(port: int, server_task: asyncio.Task[None], timeout: float) -> None:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        if server_task.done():
            server_task.result()  # Re-raises the server's failure.
            raise RuntimeError("screen stream server stopped before it was ready")
        try:
            _reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.close()
            return
        except OSError:
            await asyncio.sleep(0.25)
    raise TimeoutError("screen stream server did not start in time")


async def serve(udid: str, port: int, password: str) -> int:
    from pymobiledevice3.remote.core_device.screen_stream import ScreenStreamServer
    from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel

    info = await prepare(udid)
    emit({"event": "status", "state": "tunnel"})
    tunnel = UserspaceRsdTunnel(serial=udid)
    rsd = await tunnel.aopen()
    try:
        server = ScreenStreamServer(rsd, bind="127.0.0.1", http_port=port, password=password,
                                    audio_default_on=False)
        server_task = asyncio.create_task(server.serve())
        emit({"event": "status", "state": "stream"})
        await wait_for_port(port, server_task, timeout=45)
        emit({"event": "ready", "port": port, "info": info})
        stdin_closed = asyncio.Event()
        requests_task = asyncio.create_task(read_requests(rsd, info, stdin_closed))
        closed_task = asyncio.create_task(stdin_closed.wait())
        await asyncio.wait({server_task, closed_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in (requests_task, closed_task):
            task.cancel()
        if server_task.done():
            server_task.result()
            fatal("STREAM_STOPPED", "投屏服务已停止")
            return 7
        server_task.cancel()
        with contextlib.suppress(BaseException):
            await asyncio.wait_for(server_task, timeout=5)
        return 0
    finally:
        with contextlib.suppress(BaseException):
            await asyncio.wait_for(tunnel.aclose(), timeout=5)


def main() -> int:
    parser = argparse.ArgumentParser(prog="agenmobi-ios-bridge")
    sub = parser.add_subparsers(dest="mode", required=True)
    sub.add_parser("probe")
    watch_parser = sub.add_parser("watch")
    watch_parser.add_argument("--interval", type=float, default=1.5)
    serve_parser = sub.add_parser("serve")
    serve_parser.add_argument("--udid", required=True)
    serve_parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()

    logging.basicConfig(stream=sys.stderr, level=os.environ.get("AGENMOBI_IOS_LOG", "WARNING"),
                        format="%(asctime)s %(name)s %(levelname)s %(message)s")
    if args.mode == "probe":
        return probe()
    problem = capabilities()
    if problem:
        fatal(problem, "未安装可用的 pymobiledevice3（需要支持 iOS 27 投屏的版本）")
        return 3
    try:
        if args.mode == "watch":
            return asyncio.run(watch(args.interval))
        password = os.environ.get("AGENMOBI_IOS_TOKEN") or ""
        if not password:
            fatal("INVALID_ARGUMENT", "missing AGENMOBI_IOS_TOKEN")
            return 2
        return asyncio.run(serve(args.udid, args.port, password))
    except KeyboardInterrupt:
        return 0
    except SystemExit as exc:
        return int(exc.code or 0)
    except Exception as exc:
        logger.exception("bridge failed")
        name = type(exc).__name__
        if name == "CoreDeviceError" and "use" in str(exc).lower():
            fatal("MEDIA_IN_USE", "手机的相机或麦克风正在使用，暂时无法投屏。")
        elif name == "DeviceVersionNotSupportedError":
            fatal("IOS_TOO_OLD", str(exc))
        else:
            fatal("BRIDGE_FAILED", f"{name}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
