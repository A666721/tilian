# 题炼：在本地 Windows 电脑一键构建 Release APK（不依赖 GitHub Actions 流水线）
# 用法：右键「使用 PowerShell 运行」，或在本目录执行  pwsh -File .\build-local.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

# 构建依赖全部放在 E 盘（C 盘空间紧张）：JDK / Android SDK / Gradle / Gradle 缓存 / AVD
# 可按本机情况修改下面几个路径（也可提前用同名环境变量指定）
if (-not $env:JAVA_HOME)    { $env:JAVA_HOME    = 'E:\Java\jdk-21' }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = 'E:\android-build\sdk' }
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
if (-not $env:GRADLE_USER_HOME)  { $env:GRADLE_USER_HOME  = 'E:\gradle-home' }
if (-not $env:ANDROID_USER_HOME) { $env:ANDROID_USER_HOME = 'E:\android-home' }
$gradle = 'E:\android-build\gradle-8.13\bin\gradle.bat'

# 1. 拉取最新代码（有冲突时先手动处理）
Write-Host '== 拉取最新代码' -ForegroundColor Cyan
git pull --ff-only

# 2. 临时切到阿里云镜像仓库（本机直连 Maven Central / Gradle 插件仓库会超时）
$settings = Join-Path $root 'android\settings.gradle.kts'
$backup = "$settings.bak"
Copy-Item $settings $backup -Force
$mirrorSettings = @(
  'pluginManagement {'
  '    repositories {'
  '        maven { url = uri("https://maven.aliyun.com/repository/google") }'
  '        maven { url = uri("https://maven.aliyun.com/repository/public") }'
  '        maven { url = uri("https://maven.aliyun.com/repository/gradle-plugin") }'
  '    }'
  '}'
  ''
  'dependencyResolutionManagement {'
  '    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)'
  '    repositories {'
  '        maven { url = uri("https://maven.aliyun.com/repository/google") }'
  '        maven { url = uri("https://maven.aliyun.com/repository/public") }'
  '    }'
  '}'
  ''
  'rootProject.name = "tilian"'
  'include(":app")'
) -join "`n"

try {
  Set-Content -Path $settings -Value $mirrorSettings -Encoding UTF8
  Write-Host '== Gradle 构建 Release APK' -ForegroundColor Cyan
  & $gradle -p android assembleRelease --no-daemon --console=plain
  if ($LASTEXITCODE -ne 0) { throw "Gradle 构建失败（退出码 $LASTEXITCODE）" }
} finally {
  # 还原仓库里的原版 settings，保持工作区干净
  Move-Item $backup $settings -Force
}

# 3. 收集产物到 dist\tilian-<版本号>.apk
$ver = (Select-String -Path (Join-Path $root 'android\app\build.gradle.kts') -Pattern 'versionName\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value
$src = Join-Path $root 'android\app\build\outputs\apk\release\app-release.apk'
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$out = Join-Path $dist "tilian-$ver.apk"
Copy-Item $src $out -Force
Write-Host "== 完成：$out" -ForegroundColor Green
Get-FileHash $out -Algorithm SHA256 | Format-List
