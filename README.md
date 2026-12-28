# 🌊 MediaFlow

**中文** · [한국어](README.ko.md)

**MediaFlow** 是一个现代化的本地视频字幕生成与处理工作站。基于 Electron + React + Python (FastAPI) 构建，旨在提供从视频下载、转录、翻译到合成的一站式解决方案。

## ✨ 核心特性

- **📽️ 媒体下载**: 支持多平台视频、音频和小宇宙公开播客单集解析与下载（内置 yt-dlp 集成）。
- **📝 智能转录**: 集成 Whisper 模型，支持本地 GPU 加速转录。
- **🌍 翻译工作流**:
  - 支持多服务商（DeepSeek、OpenAI、Google Gemini、Anthropic Claude、GLM、MiniMax、SiliconFlow 和自定义接口）。
  - **术语表支持**: 保证专业词汇翻译准确性。
  - **人机协同**: 提供可视化字幕编辑器，支持波形图、实时预览和快捷键操作。
- **🎬 视频合成**:
  - **真·分辨率适配**: 自动探测视频分辨率，确保字幕和水印在 4K/1080p/720p 下均完美显示。
  - **水印系统**: 支持位置预设、透明度调整和智能缩放。
- **可靠的桌面任务**: 后台任务支持持久化、暂停和断点恢复；桌面关闭先确认工作区落盘，再通过专用控制管道请求后端排空任务并退出。超时强制停止会记录为关闭失败。
- **显式运行合同**: 后端健康状态、任务协议和 Electron 桥能力都由版本化合同约束，前端类型由后端模型生成。

## 🏗️ 项目结构

```
Mediaflow/
├── backend/              # Python 后端 (FastAPI)
│   ├── api/v1/           # HTTP / WebSocket 接口
│   ├── application/      # 工作流编排与用例层
│   ├── core/             # 容器、任务系统、步骤注册
│   ├── services/         # 业务服务 (下载、转录、翻译、合成等)
│   └── utils/            # 底层工具
├── frontend/             # Electron + React 前端
│   ├── electron/         # Electron 主进程 / preload
│   ├── src/
│   │   ├── components/   # UI 组件
│   │   ├── hooks/        # 前端业务逻辑
│   │   ├── pages/        # 页面入口
│   │   ├── services/     # 前端服务层
│   │   └── stores/       # 状态管理
├── scripts/
│   ├── debug/            # 手工排障 / 复现脚本
│   ├── setup/            # 环境与模型安装脚本
│   └── verify/           # 手工验证 / 冒烟脚本
├── tests/
│   ├── api/              # 后端接口测试
│   ├── application/      # 应用层测试
│   ├── core/             # 核心调度与流水线测试
│   ├── services/         # 服务层测试
│   └── fixtures/         # 测试样本与夹具
├── docs/                 # 文档与问题记录
├── contracts/            # 任务与桌面桥运行合同
├── .project-steward/     # 受管运行产物与项目治理合同
├── archive/              # 已退出运行、构建和测试边界的历史实现
├── workspace/            # 默认下载与处理输出目录（已忽略）
├── output/               # 本地验证输出目录（已忽略）
├── models/               # 模型权重目录（已忽略）
└── user_data/            # 用户数据与本地配置（已忽略）
```

### 目录约定

- `backend/`、`frontend/`、`tests/`、`scripts/` 是长期维护的源码目录。
- 开发模式下，`workspace/`、`output/`、`models/`、`user_data/` 是仓库内的本地运行数据目录，不应提交到 Git。
- Windows 桌面生产版优先把可变运行数据、模型和工具写入 `D:\Tools\MediaFlow\runtime`；可通过 `MEDIAFLOW_RUNTIME_DIR` 显式覆盖。仅在 D 盘不可用且未配置该变量时才回退到系统用户数据目录。
- `scripts/debug/` 和 `scripts/verify/` 用于手工排查与验证，不属于 `pytest` 自动测试集合。

## 🚀 快速启动

### 1. 首次初始化

新机器从 GitHub 拉取项目后，需要先在本机重建 Python 虚拟环境和前端依赖。`.venv/` 与 `node_modules/` 是本地生成目录，不会提交到 Git。

Python 最低版本为 3.11，推荐使用 3.12 或更新版本。初始化脚本会检查实际使用的解释器及 `.venv`，避免继续使用已不受 yt-dlp 支持的 Python 3.10；也可通过 `MEDIAFLOW_PYTHON` 指定解释器路径。

```powershell
git clone https://github.com/CheshireMew/MediaFlow.git
cd MediaFlow
npm run setup
```

国内网络如果 Electron 或 npm 包下载较慢，优先使用镜像初始化：

```powershell
npm run setup:cn
```

也可以直接运行 Windows 批处理入口：

```powershell
setup.bat
```

初始化脚本会自动执行：

- 创建 `.venv/`
- 安装 `pyproject.toml` 中声明的 Python 依赖
- 安装 `frontend/package-lock.json` 对应的前端依赖
- 安装解析网页所用的 Chromium 无头浏览器。已有 `PLAYWRIGHT_BROWSERS_PATH` 时沿用它，否则放在运行目录的 `tools/playwright`。开发环境可用 `.\.venv\Scripts\python.exe run.py --install-browser` 补装，桌面版可在应用安装目录运行 `.\resources\backend\mediaflow-backend.exe --install-browser`。
- 设置 `MEDIAFLOW_PYTHON` 只影响首次创建虚拟环境。开发启动固定使用项目的 `.venv`。相对的 `MEDIAFLOW_RUNTIME_DIR` 从项目根目录计算，下载、转写和翻译发布到其 `workspace`。设置页显示实际位置。新请求请使用 `filename`、`resolution` 和 `codec`，旧的下载目录、文件名及格式覆盖参数不再接受。

### 2. 开发模式启动

```powershell
node scripts/dev.mjs
```

开发模式由根目录 `scripts/dev.mjs` 统一托管后端、Vite renderer 和 Electron。不要分别启动后端和前端；dev supervisor 会选择可用端口、注入前端 API / WebSocket 地址、注入后端 CORS origin，并在 Electron 退出时关闭子进程。

### 3. Windows 一键启动

```powershell
start.bat
```

## 🧪 测试与验证

```powershell
# 后端测试
npm run test:backend

# 前端测试
npm run test:frontend

# 全量测试入口
npm run test

# 前端静态检查、类型检查和浏览器端到端测试
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run test:e2e
```

- `tests/` 只放自动化测试。
- `scripts/verify/` 放手工验证和冒烟脚本。
- `scripts/debug/` 放复现问题和临时排障脚本。
- Windows CI 还会构建并启动真实 PyInstaller 后端，再把它装入未压缩 Electron 产物，验证桌面渲染进程看到的后端状态为 `ready`。

## 🛠️ 环境依赖

- **Python** 3.11+（锁文件与 CI 使用 PDM 校验）
- **Node.js** `^22.23.4 || ^24.22.1 || >=26.12.1`
- **项目依赖安装**: Windows 下运行 `npm run setup`；国内网络可运行 `npm run setup:cn`
- Windows 发布构建使用 PDM 2.28.0。根目录的 `npm run build` 和 `build_desktop.bat` 依次校验锁文件、准备工具、重建并启动检查后端，再构建桌面应用。只编译前端可在 `frontend` 下运行 `npm run build:app`。
- **FFmpeg**  正式 Windows 构建固定使用 Gyan FFmpeg 8.1 essentials。`npm run build` 会在缺失时从官方发布页下载到 D 盘构建缓存（可用 `MEDIAFLOW_BUILD_CACHE_DIR` 改写），然后按 `contracts/bundled-tools.json` 校验发布包、可执行文件哈希和版本；已有但不匹配的文件会直接阻止构建。开发环境仍可显式使用系统 PATH。
- **Faster-Whisper CLI**: 可在设置页直接安装固定版本的 Purfview Windows 独立 CLI 包，无需先使用内置引擎转写或准备模型。安装前检查空间预算；没有本地模型时，候选程序在暂存区和正式路径分别完成离线启动及必要参数检查，已有模型时额外验证 CPU 转写。通过验证后才保存设置和安装成功状态，失败会恢复旧安装。安装验证不自动下载模型，首次转写时按所选模型正常准备。来源、版本和归档 SHA-256 会写入运行时来源记录。
  - 官方仓库: https://github.com/Purfview/whisper-standalone-win
  - Release 页面: https://github.com/Purfview/whisper-standalone-win/releases/tag/Faster-Whisper-XXL
  - Windows 下载直链: https://github.com/Purfview/whisper-standalone-win/releases/download/Faster-Whisper-XXL/Faster-Whisper-XXL_r245.4_windows.7z
- **GPU / CUDA**: 推荐 NVIDIA 显卡以获得最佳转录速度。内置 `faster-whisper` GPU 转录需要 CUDA 12 运行库、cuBLAS for CUDA 12、cuDNN 9 for CUDA 12。
- **安装依赖**: Python 依赖见 `pyproject.toml`，前端依赖见 `frontend/package.json`

### YouTube 下载

公开内容默认匿名下载，不自动读取 Chrome 或 Edge 的账号 Cookie。YouTube 解析使用 Node.js 22+、与 yt-dlp 匹配的 EJS，以及 BgUtils 播放凭证组件；临时播放凭证不等于账号登录信息。Windows 安装脚本会安装这些组件，已有环境可以单独运行：

```powershell
.\.venv\Scripts\python.exe scripts/setup/setup_youtube.py
```

安装需要 Git、Node.js 和 npm。组件默认保存在 `D:\Tools\MediaFlow\youtube`，可通过 `MEDIAFLOW_YOUTUBE_TOOLS_DIR` 指定其它目录（安装和运行须使用同一设置）。安装保留固定版本的上游源码与锁文件，按需运行，不启动常驻服务。完成安装后重启已打开的应用。设置页更新 yt-dlp 时会同步更新其要求的 EJS；更新失败时保留原来的解析器和 EJS。

平台限流、机器人验证、403 拒绝访问、播放凭证失败和 Cookie 读取失败会分别显示。匿名下载仍受平台和网络出口限制，私有或会员内容需要用户自己的访问权限。

### Faster-Whisper-XXL 冷启动

Faster-Whisper-XXL 是独立 CLI 包，每次 CLI 转录都会启动一个新的 `faster-whisper-xxl.exe` 进程。该包目录包含大量 Torch/CUDA/ONNX DLL，冷启动时 Windows 需要加载这些依赖，可能在进程第一行输出前出现几十秒等待。Windows Defender 实时防护可能放大这个等待，但排除 Defender 后仍可能受冷文件缓存、DLL 动态加载、CUDA/Torch 初始化影响。这个等待不属于 MediaFlow 的 CUDA 就绪检查；CLI 自带 CUDA 运行库，内置 `faster-whisper` 的 CUDA DLL 检查不适用于它。

应用会按当前 ASR 配置后台运行一次短音频预热，预热状态只在短时间内有效。超过有效期后再次进入转写相关页面会重新预热；如果正式转写启动时同一模型和设备的预热还在运行，后端会先等待预热完成，避免同时启动两个 XXL 进程争抢同一段冷启动成本。

CLI 转录默认启用对应语言的识别引导，保留正常标点。选择自动检测语言时，会先用已缓存的所选模型识别开头语音的语言，再进行正式转录。字幕按标点、停顿和词时间拆分；最终保存时保留这些边界，不会重新合并成长段落。显式提供的引导文本会原样传递。

如果确认 XXL 包来源可信且确实被 Windows Defender 的实时扫描拖慢，可以用管理员 PowerShell 只对实际运行目录加排除。生产版默认路径如下；若设置了 `MEDIAFLOW_RUNTIME_DIR`，请替换为对应目录：

```powershell
Add-MpPreference -ExclusionPath "D:\Tools\MediaFlow\runtime\tools\Faster-Whisper-XXL"
```

查看或删除排除项：

```powershell
(Get-MpPreference).ExclusionPath
Remove-MpPreference -ExclusionPath "D:\Tools\MediaFlow\runtime\tools\Faster-Whisper-XXL"
```

不要排除整个磁盘，只排除实际使用的 XXL 目录。

### CUDA 手动依赖

只有选择内置转录引擎并把计算设备设为 `cuda` 时，才需要安装下面的 NVIDIA 依赖；CPU 转录和 Faster-Whisper CLI 不依赖这组 DLL。

Windows 推荐全局安装：

1. 安装 NVIDIA 显卡驱动，并确认 `nvidia-smi` 可执行。
2. 安装 CUDA Toolkit 12.x，确保 `bin` 目录加入 PATH，例如：
   - `C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.8\bin`
3. 安装 cuDNN 9 for CUDA 12，确保 cuDNN 的 `bin` 目录加入 PATH，例如：
   - `C:\Program Files\NVIDIA\CUDNN\v9.21\bin\12.9\x64`
4. 重新打开终端或重启后端进程，让新的 PATH 对后端生效。

验证命令：

```powershell
nvidia-smi
where cudart64_12.dll
where cublas64_12.dll
where cudnn64_9.dll
```

应用内也可以在 `设置 -> CUDA 就绪检查` 查看当前机器是否满足 GPU 转录要求。`nvidia-smi` 输出中的 `CUDA Version` 表示驱动支持的最高 CUDA API 版本，不等于已经安装了 CUDA Toolkit 或 cuDNN；最终以就绪检查和 `where` 命令能否找到上述 DLL 为准。

参考：
- CUDA Toolkit: https://developer.nvidia.com/cuda-downloads
- cuDNN: https://developer.nvidia.com/cudnn
- faster-whisper GPU requirements: https://github.com/SYSTRAN/faster-whisper#gpu

## ⚙️ 设置说明

### LLM 供应商

- 设置页提供 DeepSeek、OpenAI、Google Gemini、Anthropic Claude、GLM、MiniMax、SiliconFlow 预设。使用 OpenRouter 时选择自定义接口。
- 也支持自定义 OpenAI 兼容接口，手动填写 `Base URL`、`API Key` 和 `Model`
- 新增或编辑供应商时可直接使用“测试连接”按钮校验接口是否可用

### API Key 存储

- API Key 保存在运行时根目录下的 `user_data/user_settings.json`
- 在 Windows 上，程序会优先使用 DPAPI 进行本机当前用户级加密
- 如果 DPAPI 不可用，会回退为可读明文保存，以避免用户因加密失败无法继续使用
- 配置文件会显式标记 `api_key_encrypted: true/false`
- 开发模式的 `user_data/` 和 `data/` 已被 `.gitignore` 忽略；生产版用户数据位于仓库之外

### 视频与字幕目录

- 下载的视频、音频、转录字幕和翻译字幕统一直接保存到 `workspace/`。下载中的分片留在 `.temp/downloads/`，正式目录只接收完整文件。

### 诊断日志

- 生产模式默认使用 `INFO` 级别，只记录 LLM 请求数量、角色、正文字符数和响应结构等摘要，不记录提示词、字幕或模型响应正文。
- 临时排障时可设置 `ENABLE_DETAILED_LLM_LOGGING=true` 显式开启完整 LLM 请求/响应日志；排障结束后应立即关闭。
- `LOG_LEVEL` 可设置为 `TRACE / DEBUG / INFO / SUCCESS / WARNING / ERROR / CRITICAL`。未显式设置时，普通模式使用 `INFO`，`DEBUG=true` 时使用 `DEBUG`。
- 后端日志写入 `runtime/user_data/logs/mediaflow.log`，Electron 主进程日志写入同目录的 `mediaflow-desktop.log`；两者按 10 MB 轮转并保留 7 天。

### 术语表

术语表保存在运行时根的 `user_data/glossary.json`。旧版 `data/glossary.json` 会单向迁入；已有的新文件优先，旧文件保留用于恢复。术语表保存失败不会提交内存变更，界面会保留输入供重试。

### 任务历史

- 默认保留最近 100 条已完成、失败或取消的任务记录；超出数量时后端会记录明确的裁剪日志。
- 可通过 `TASK_HISTORY_LIMIT` 环境变量调整保留数量，最小值为 1。运行中和暂停中的可恢复任务不受历史数量限制。
- 正式产物使用可读文件名，同名文件加 `(1)`、`(2)` 编号保留，历史任务引用各自的实际文件，不再生成 `.mediaflow-tasks` 目录或哈希文件名。字幕同时记录来源媒体，便于关联视频。自动命名的合成视频始终避开已有文件。手动改名并确认覆盖后，程序会在发布前复核文件版本。目标在渲染期间被修改时会停止覆盖，任务的独立成片仍保留。
- 编辑器翻译和导出使用提交时的字幕快照。只有主动保存才会修改原字幕。翻译页按文件和原文版本保存手动草稿，重新翻译前会提示确认。剪辑详情保留每段在原视频上的时间范围，重新编辑时使用原视频时间轴。
- 工作区按文档独立保存。发现快照或日志损坏时，会保留原文件，将可恢复的部分写入同目录的 `.recovered-N` 文件并继续保存。
- 任务连接中断时会重新获取桌面后端地址，并在等待推送恢复期间通过 HTTP 同步任务。后端重启后以新进程的任务状态为准。失败任务可以查看已有产物，重试会验证文件并从未完成的步骤继续。需要改变已保存的执行配置时，请重新提交任务。
- 下载产生的中间文件在发布成功、失败或取消后回收。暂停的下载按最近使用顺序保留最多 24 小时、合计 2 GiB 的临时数据，超过限制后可重新下载。尚未完成发布所需的文件会单独保留。
- 文件识别、最终落盘和结果登记成功后才标记任务完成；工作进度最多显示 99%，完成状态才显示 100%。已落盘的下载可以在后续步骤失败或移动中断后继续复用。
- 提交任务时会保存现有字幕、水印和可用翻译设置的执行快照；尚未配置的翻译服务可在前面的下载或转写期间配置。每一步开始前只检查该步骤实际使用的媒体及检查点文件；需要的输入变化时需重新提交任务，未使用的备用路径不影响执行。缺少执行快照的旧任务仍可恢复：保留原任务标识及已完成步骤，为剩余步骤按恢复时的输入和配置补建快照并持久化，从原检查点继续执行；已经完成的步骤不再要求其原始输入或供应商配置。

## 📋 运行与维护真源

- 当前正式能力和明确排除项见 `FEATURE_INVENTORY.md`。
- 任务与桌面桥版本见 `contracts/runtime-contract.json`；改动后必须重新生成并检查前端 API 类型。
- 正式安装包内置工具的来源、版本、哈希和许可证文件见 `contracts/bundled-tools.json`、`THIRD_PARTY_NOTICES.md` 与 `third_party_licenses/`。
- 模型和外部工具的空间预算、复用身份、来源证据与中断处理见 `.project-steward/storage-contract.json`。
- `archive/` 仅保留历史参考，不参与运行、构建或测试；边界见 `archive/README.md`。

## ⭐ Star History

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history-dark.svg"
  />
  <source
    media="(prefers-color-scheme: light)"
    srcset="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history.svg"
  />
  <img
    alt="GitHub Star History"
    src="https://raw.githubusercontent.com/CheshireMew/MediaFlow/star-history/star-history.svg"
  />
</picture>

## ⚖️ 许可证与第三方资源

MediaFlow 的原创代码与项目文档采用 `AGPL-3.0-or-later`，版权所有 `Copyright (c) 2026 CheshireMew`。完整条款见 [`LICENSE`](LICENSE)，明确的版本选择与免责声明见 [`LICENSE-NOTICE.md`](LICENSE-NOTICE.md)，适用范围、排除项和历史说明见 [`LICENSING.md`](LICENSING.md)。

Windows 安装包复用了下列未修改资源；它们仍由各自的上游许可证约束：

| 资源 | 上游与许可证 | 本项目中的用途与修改 |
| --- | --- | --- |
| FFmpeg 8.1 essentials build（`ffmpeg.exe`、`ffprobe.exe`） | [Gyan Doshi FFmpeg Builds](https://www.gyan.dev/ffmpeg/builds/)，GPL-3.0-only | 用于探测、解码、编码和封装；原样随 Windows 包分发，没有源码或二进制修改。精确版本、源代码提交、归档与二进制哈希见 [`contracts/bundled-tools.json`](contracts/bundled-tools.json)。 |
| LXGW WenKai Regular | [LXGW WenKai](https://github.com/lxgw/LxgwWenKai)，SIL Open Font License 1.1，Copyright 2021-2026 LXGW / Copyright 2020 The Klee Project Authors | 用作界面与字幕字体；原样随包分发，没有修改。 |
| Electron、Chromium、Node.js 与包管理器依赖 | 各组件上游项目及各自许可证 | 构成桌面运行时或应用依赖；版本由锁文件固定，本项目没有改变其许可证。 |

安装包会携带项目许可证、范围说明、[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 和 `third_party_licenses/` 中的对应文本。运行时按用户操作下载的工具、模型及媒体不被宣称为 MediaFlow 原创内容，其边界也记录在上述第三方通知和 [`LICENSING.md`](LICENSING.md) 中。
