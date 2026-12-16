#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SDK_JAR="${ANDROID_JAR:-/data/data/com.termux/files/home/RpfMobile/local-sdk/platforms/android-35/android.jar}"
R8_JAR="${R8_JAR_PATH:-/data/data/com.termux/files/home/RpfMobile/r8-8.7.18.jar}"
OUT="$ROOT/build"
APK="$OUT/Codex-mobile-2.5.8.apk"
KEYSTORE="${CODEX_KEYSTORE:-$ROOT/build/debug.keystore}"
KEYSTORE_ALIAS="${CODEX_KEYSTORE_ALIAS:-androiddebugkey}"
KEYSTORE_PASS="${CODEX_KEYSTORE_PASS:-android}"
KEY_PASS="${CODEX_KEY_PASS:-$KEYSTORE_PASS}"
if [[ ! -f "$SDK_JAR" || ! -f "$R8_JAR" ]]; then
  printf '%s\n' 'Set ANDROID_JAR and R8_JAR_PATH to your Android SDK / R8 locations.' >&2
  exit 1
fi
ls -d "$ROOT" "$ROOT/app/src/main/assets" >/dev/null
rm -rf "$OUT/apk-assets" "$OUT/classes" "$OUT/dex" "$OUT/generated" "$OUT/base.apk" "$OUT/resources.zip"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/generated"
node "$ROOT/tools/runtime/prepare.cjs"
mkdir -p "$OUT/apk-assets"
cp -R "$ROOT/app/src/main/assets/." "$OUT/apk-assets/"
cp "$OUT/embedded/runtime-data.zip" "$OUT/embedded/runtime-manifest.json" "$OUT/apk-assets/"
node --check "$ROOT/app/src/main/assets/bridge.cjs"
node --check "$ROOT/app/src/main/assets/app.js"
aapt2 compile --dir "$ROOT/app/src/main/res" -o "$OUT/resources.zip"
aapt2 link -o "$OUT/base.apk" -I "$SDK_JAR" -R "$OUT/resources.zip" \
  --manifest "$ROOT/app/src/main/AndroidManifest.xml" -A "$OUT/apk-assets" \
  --java "$OUT/generated" --auto-add-overlay --min-sdk-version 26 --target-sdk-version 28 \
  --version-code 26 --version-name 2.5.8
javac -encoding UTF-8 -source 8 -target 8 -classpath "$SDK_JAR" -d "$OUT/classes" \
  "$ROOT/app/src/main/java/app/codex/termux/"*.java "$OUT/generated/app/codex/termux/R.java"
classes=("$OUT/classes/app/codex/termux/"*.class)
java -cp "$R8_JAR" com.android.tools.r8.D8 --min-api 26 --lib "$SDK_JAR" --output "$OUT/dex" "${classes[@]}"
for dex in "$OUT/dex/"*.dex; do jar uf "$OUT/base.apk" -C "$OUT/dex" "$(basename "$dex")"; done
(cd "$OUT/embedded" && zip -9 -q "$OUT/base.apk" lib/arm64-v8a/*.so)
if [[ ! -f "$KEYSTORE" ]]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass android -keypass android \
    -alias androiddebugkey -dname 'CN=Codex Termux Debug,O=Community,C=CN' \
    -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
fi
apksigner sign --ks "$KEYSTORE" --ks-key-alias "$KEYSTORE_ALIAS" \
  --ks-pass "pass:$KEYSTORE_PASS" --key-pass "pass:$KEY_PASS" \
  --out "$APK.partial" "$OUT/base.apk"
apksigner verify --verbose "$APK.partial"
mv "$APK.partial" "$APK"
ls -lh "$APK"
if [[ -d /storage/emulated/0/Download ]]; then
  cp "$APK" /storage/emulated/0/Download/Codex-mobile-2.5.8.apk
fi
