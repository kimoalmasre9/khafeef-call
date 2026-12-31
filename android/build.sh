#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-35/android.jar"

WORK="$SCRIPT_DIR/build"
rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/dex" "$WORK/assets/www"

# 1. نسخ ملفات الويب (بدون اعتماديات) إلى assets/www
cp -r "$APP_DIR/public/." "$WORK/assets/www/"

# 2. تجميع الموارد (Resources) باستخدام aapt2
"$BUILD_TOOLS/aapt2" compile --dir "$SCRIPT_DIR/res" -o "$WORK/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -I "$PLATFORM_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  -A "$WORK/assets" \
  --java "$WORK/gen" \
  -o "$WORK/unsigned.apk" \
  "$WORK/res.zip"

# 3. تجميع كود Java
find "$SCRIPT_DIR/src" "$WORK/gen" -name "*.java" > "$WORK/sources.txt"
javac --release 11 -classpath "$PLATFORM_JAR" -d "$WORK/classes" @"$WORK/sources.txt"

# 4. تحويل classes إلى DEX
CLASS_FILES="$(find "$WORK/classes" -name "*.class")"
"$BUILD_TOOLS/d8" --lib "$PLATFORM_JAR" --min-api 24 --output "$WORK/dex" $CLASS_FILES

# 5. إضافة classes.dex داخل APK
python3 -c "import zipfile, sys; z = zipfile.ZipFile(sys.argv[1], 'a', zipfile.ZIP_DEFLATED); z.write(sys.argv[2], 'classes.dex'); z.close()" "$WORK/unsigned.apk" "$WORK/dex/classes.dex"

# 6. محاذاة APK (zipalign)
"$BUILD_TOOLS/zipalign" -f 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"

# 7. توقيع APK بمفتاح تطوير محلي
KEYSTORE="$SCRIPT_DIR/khafeef-debug.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair \
    -v -keystore "$KEYSTORE" \
    -storepass khafeef123 \
    -keypass khafeef123 \
    -alias khafeef \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Khafeef Call,O=Khafeef,C=KW" >/dev/null 2>&1
fi

OUT_APK="$SCRIPT_DIR/khafeef-call.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:khafeef123 \
  --key-pass pass:khafeef123 \
  --ks-key-alias khafeef \
  --out "$OUT_APK" \
  "$WORK/aligned.apk"

# 8. التحقق من صحة التوقيع
"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK" | head -n 5
ls -lh "$OUT_APK"
