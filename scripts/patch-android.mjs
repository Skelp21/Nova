// Run after `tauri android init`. Lets the release app talk to its own
// audio proxy on http://127.0.0.1 (Android blocks plain HTTP by default).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const gradle = "src-tauri/gen/android/app/build.gradle.kts";
const manifest = "src-tauri/gen/android/app/src/main/AndroidManifest.xml";

if (!existsSync(gradle)) {
  console.error("Сначала выполните: npx tauri android init");
  process.exit(1);
}

let g = readFileSync(gradle, "utf8");
const before = g;
g = g.replace(/manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"false"/g, 'manifestPlaceholders["usesCleartextTraffic"] = "true"');
if (g !== before) {
  writeFileSync(gradle, g);
  console.log("build.gradle.kts: cleartext для 127.0.0.1 включён");
} else if (existsSync(manifest)) {
  let m = readFileSync(manifest, "utf8");
  if (!m.includes("usesCleartextTraffic")) {
    m = m.replace("<application", '<application android:usesCleartextTraffic="true"');
    writeFileSync(manifest, m);
    console.log("AndroidManifest.xml: cleartext включён");
  } else {
    console.log("Уже настроено");
  }
}

// Keep playing in the background: media playback foreground permission.
if (existsSync(manifest)) {
  let m = readFileSync(manifest, "utf8");
  if (!m.includes("android.permission.WAKE_LOCK")) {
    m = m.replace("<application", '<uses-permission android:name="android.permission.WAKE_LOCK" />\n    <application');
    writeFileSync(manifest, m);
    console.log("AndroidManifest.xml: WAKE_LOCK добавлен");
  }
}

// ---------------------------------------------------------------------------
// YouTube on Android: NewPipeExtractor plugin (Kotlin) + its Gradle deps.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

const androidRoot = "src-tauri/gen/android";

// 1) JitPack repository (NewPipeExtractor is published there).
for (const f of ["build.gradle.kts", "settings.gradle", "settings.gradle.kts"].map((n) => join(androidRoot, n))) {
  if (!existsSync(f)) continue;
  let t = readFileSync(f, "utf8");
  if (!t.includes("jitpack.io") && t.includes("mavenCentral()")) {
    const line = f.endsWith(".kts") ? 'maven { url = uri("https://jitpack.io") }' : "maven { url 'https://jitpack.io' }";
    t = t.replace(/mavenCentral\(\)/g, `mavenCentral()\n        ${line}`);
    writeFileSync(f, t);
    console.log(`${f}: JitPack добавлен`);
  }
}

// 2) Dependencies + core library desugaring (NewPipeExtractor needs Java 11+ APIs).
{
  let t = readFileSync(gradle, "utf8");
  if (!t.includes("NewPipeExtractor")) {
    t = t.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation("com.github.TeamNewPipe:NewPipeExtractor:v0.26.5")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs_nio:2.1.5")`,
    );
    if (/compileOptions\s*\{/.test(t)) {
      t = t.replace(/compileOptions\s*\{/, "compileOptions {\n        isCoreLibraryDesugaringEnabled = true");
    } else {
      t = t.replace(/android\s*\{/, "android {\n    compileOptions {\n        isCoreLibraryDesugaringEnabled = true\n    }");
    }
    writeFileSync(gradle, t);
    console.log("build.gradle.kts: NewPipeExtractor, OkHttp и desugaring добавлены");
  }
}

// 3) Kotlin source next to MainActivity.
{
  const findMain = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        const r = findMain(p);
        if (r) return r;
      } else if (e.name === "MainActivity.kt") return dir;
    }
    return null;
  };
  const javaRoot = join(androidRoot, "app/src/main/java");
  const dir = existsSync(javaRoot) ? findMain(javaRoot) : null;
  const target = dir ?? join(javaRoot, "dev/skelp/nota");
  mkdirSync(target, { recursive: true });
  copyFileSync("src-tauri/android-src/YtResolverPlugin.kt", join(target, "YtResolverPlugin.kt"));
  console.log(`YtResolverPlugin.kt → ${target}`);
}
