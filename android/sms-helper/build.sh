#!/usr/bin/env bash
set -euo pipefail

: "${ANDROID_JAR:?Set ANDROID_JAR to the Android SDK platform android.jar}"
: "${ANDROID_BUILD_TOOLS:?Set ANDROID_BUILD_TOOLS to the Android SDK build-tools directory}"
: "${SMS_KEYSTORE:?Set SMS_KEYSTORE to the signing keystore}"
: "${SMS_KEY_ALIAS:?Set SMS_KEY_ALIAS to the signing alias}"
: "${SMS_KEYSTORE_PASSWORD:?Set SMS_KEYSTORE_PASSWORD to the signing password}"

source_dir="$(cd "$(dirname "$0")" && pwd)"
output="${1:?Provide an output APK path}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/classes" "$stage/dex"
tools_dir="$ANDROID_BUILD_TOOLS"
"$tools_dir/aapt2" link -I "$ANDROID_JAR" --manifest "$source_dir/AndroidManifest.xml" -o "$stage/unsigned.apk"
javac --release 8 -classpath "$ANDROID_JAR" -d "$stage/classes" "$source_dir"/src/*.java
jar cf "$stage/classes.jar" -C "$stage/classes" .
"$tools_dir/d8" --release --min-api 26 --lib "$ANDROID_JAR" --output "$stage/dex" "$stage/classes.jar"
zip -q -j "$stage/unsigned.apk" "$stage/dex/classes.dex"
"$tools_dir/zipalign" -f 4 "$stage/unsigned.apk" "$stage/aligned.apk"
"$tools_dir/apksigner" sign --ks "$SMS_KEYSTORE" --ks-key-alias "$SMS_KEY_ALIAS" \
  --ks-pass env:SMS_KEYSTORE_PASSWORD --out "$output" "$stage/aligned.apk"
"$tools_dir/apksigner" verify "$output"
