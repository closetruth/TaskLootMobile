#!/data/data/com.termux/files/usr/bin/bash
# TaskLoot Mobile 纯 Termux 打包脚本：
#   aapt2 -> javac -> d8 -> zipalign.py -> apksigner
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
ANDROID_JAR="${ANDROID_JAR:-$HOME/android-sdk/android.jar}"
OUT="$ROOT/build"
KS="$ROOT/taskloot.keystore"
APK="$ROOT/TaskLoot.apk"

if [ ! -f "$ANDROID_JAR" ]; then
  echo "找不到 android.jar: $ANDROID_JAR" >&2
  echo "请先下载 Android platform 并解压出 android.jar，或设置 ANDROID_JAR=..." >&2
  exit 1
fi

rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex" "$OUT/res"

echo "[1/7] aapt2 compile"
aapt2 compile --dir "$ROOT/res" -o "$OUT/res.zip"

echo "[2/7] aapt2 link"
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$ROOT/AndroidManifest.xml" \
  -A "$ROOT/assets" \
  --java "$OUT/gen" \
  -o "$OUT/base.apk" \
  --min-sdk-version 26 \
  --target-sdk-version 34 \
  --version-code 1 \
  --version-name 0.1.0 \
  --auto-add-overlay \
  "$OUT/res.zip"

echo "[3/7] javac"
find "$ROOT/java" "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -classpath "$ANDROID_JAR" \
  -d "$OUT/classes" \
  @"$OUT/sources.txt"

echo "[4/7] d8"
find "$OUT/classes" -name '*.class' > "$OUT/classes.txt"
d8 --lib "$ANDROID_JAR" --min-api 26 --output "$OUT/dex" @"$OUT/classes.txt"

echo "[5/7] 组装 APK + zipalign"
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q -u "$OUT/unsigned.apk" classes.dex)
python "$ROOT/tools/zipalign.py" "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "[6/7] 签名"
# 口令不写进仓库：优先环境变量，其次本地 keystore.properties（已 gitignore）
KS_PROPS="$ROOT/keystore.properties"
if [ -f "$KS_PROPS" ]; then
  . "$KS_PROPS"
fi
: "${TASKLOOT_KS_PASS:=$(cat "$ROOT/.ks_pass" 2>/dev/null)}"
if [ -z "$TASKLOOT_KS_PASS" ]; then
  echo "缺少签名口令：请在 keystore.properties 或环境变量 TASKLOOT_KS_PASS 中设置" >&2
  exit 1
fi
if [ ! -f "$KS" ]; then
  keytool -genkeypair \
    -keystore "$KS" -alias taskloot \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$TASKLOOT_KS_PASS" -keypass "$TASKLOOT_KS_PASS" \
    -dname "CN=TaskLoot, O=TaskLoot, C=CN" >/dev/null 2>&1
fi
apksigner sign \
  --ks "$KS" --ks-key-alias taskloot \
  --ks-pass "pass:$TASKLOOT_KS_PASS" --key-pass "pass:$TASKLOOT_KS_PASS" \
  --out "$APK" "$OUT/aligned.apk"

echo "[7/7] 校验"
apksigner verify --verbose "$APK" | head -4
echo "APK 已生成: $APK"
ls -lh "$APK"
