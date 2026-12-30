# Release builds

Use a clean checkout, Node.js 22.12 or later and `npm ci`. Run `npm run typecheck`, `npm test` and `npm run smoke:group` before packaging. Use a new output directory for each version. Set `AGENMOBI_OUTPUT_DIR` to an absolute path outside the checkout to override `releases/`.

## macOS

Build on macOS with Xcode, Meson, Ninja, pkg-config and NASM. An Apple silicon build host also needs Rosetta to check Intel media tools. Each command writes a separate app and DMG. Run them in sequence because the native helper output is shared.

```sh
npm run package:mac -- arm64
npm run package:mac -- x64
```

Local builds use ad hoc signatures. To sign for distribution, export `AGENMOBI_MAC_IDENTITY` with your Developer ID Application identity and `AGENMOBI_NOTARY_PROFILE` with a [notarytool Keychain profile](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) **before** running the commands. The packager signs nested binaries and the app, submits the app to Apple, staples the ticket, then signs, submits and staples the DMG. The certificate identifies the publisher publicly. Keep all signing secrets and service credentials outside the repository.

Check each DMG with `hdiutil verify` and `xcrun stapler validate`. Mount it read-only. Verify the mounted app with `codesign --verify --deep --strict` and `spctl --assess --type execute`. Check the architecture of the executable and the native tools.

## Windows

`npm run package:win` creates a per-user x64 installer and a portable ZIP. Make NSIS 3 (`makensis`) available on PATH for the installer. Use `npm run package:win -- --portable-only` to skip that dependency.

Unsigned local builds require no certificate. For a signed release, set `AGENMOBI_WINDOWS_SIGNER` to the absolute path of a trusted external Node.js script. It receives a single executable path, signs in place, verifies the expected certificate and timestamp, and exits nonzero on failure. The packager uses it for the main executable, NSIS uninstaller and final installer. The portable ZIP contains the same signed program. Signing credentials belong to the external provider or local certificate store. Verify the installed program, setup and uninstaller with `Get-AuthenticodeSignature` on Windows.

## Linux

Build the archives with `npm run package:linux -- x64` and `npm run package:linux -- arm64`. Run `bash scripts/package-deb.sh /path/to/AgenMobi-VERSION-linux-ARCH.tar.gz` once for each trusted archive on Debian. The script stages files without starting services or requiring root. Check the version, architecture and payload with `dpkg-deb --info` and `dpkg-deb --contents`. The ARM64 archive uses the distribution's ADB. The Debian package declares the dependency. See [Linux setup](Linux-Web.md) for service and data locations.

## Codex media helper

Run `npm run package:mcp` to build the cross-platform `mcp-media.zip`. Extract it outside the checkout. Run `npm run mcp:send -- --help` in the extracted folder without installing dependencies. The archive includes the two client scripts, a minimal package manifest, instructions and the license. The client uses the operator's own Codex login at runtime.

## Materials and verification

- macOS includes separate FFmpeg executables and shared libraries. Run `node scripts/package-media-sources.mjs` after building to collect the source bundle. The release's `media-sources.tar.gz` contains the upstream source archives pinned by [the media lockfile](../scripts/media-sources.lock), build script and media guard source. Extract into a fresh directory and run `bash scripts/build-media.sh arm64` or `bash scripts/build-media.sh x64`. The script verifies the archives and writes to `.m0/media/`. Changes to a signed binary require a new signature.
- The distribution includes third-party notices for Electron, Chromium, Node.js, bundled JavaScript, ADB, scrcpy and the media tools where used. The [AgenMobi license](../LICENSE) applies to AgenMobi code. Third-party components retain their own licenses.
- Publish the versioned packages and their `SHA256SUMS.txt` together. Verify downloads with `shasum -a 256` on macOS, `Get-FileHash -Algorithm SHA256` on Windows or `sha256sum` on Linux and compare the entire hash. Check the release version and publisher as well.
