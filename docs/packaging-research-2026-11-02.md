# MediaFlow Windows 打包调查（2026-11-02）

建议采用**普通 Windows 安装版，内置基础运行环境，模型和 GPU 加速组件按需安装**。用户装好后就能打开、导入媒体、编辑和导出字幕；首次转录时在应用内下载模型，需要高级下载解析或 GPU 加速时再准备对应组件。基础功能不应要求用户安装 Python、Git、npm 或配置系统 PATH。

当前最该处理的是发布内容重复、构建环境不一致，以及开发机上的隐含依赖。继续沿用 Electron + Python 可以完成这些工作，没有证据表明需要更换应用框架。

## 调查范围与证据边界

本次只调查当前 Windows 项目，读取配置、依赖和现有构建产物，并运行内置资源校验；没有安装依赖、删除文件、执行构建、生成安装包或修改业务代码。工作区已有大量未提交修改，本报告针对读取时的工作区，不能用旧产物代替当前代码的运行验证。

Git HEAD 为 `c4a4861`，但工作区并非该提交的原样。现有便携 EXE 的修改时间为 2026-07-05，现有解包目录内的后端 EXE 同样来自 2026-07-05。下面的体积是这些历史文件的实测值，不是最新版的预测值，也没有确认便携 EXE 和现存解包目录严格对应。

机器可读的测量摘要见 [packaging-research-2026-11-02.measurements.json](packaging-research-2026-11-02.measurements.json)。MiB 按 1,048,576 字节计算，表示文件逻辑大小，不是磁盘分配空间。

## 现有体积到底花在哪里

| 历史解包目录组成 | 实测大小 | 含义 |
| --- | ---: | --- |
| Electron 运行环境及根目录文件 | 329.79 MiB | 包含 45.40 MiB 的 55 种 Electron 语言资源 |
| FFmpeg + ffprobe | 192.56 MiB | 两个独立 EXE，各约 96 MiB |
| Python 后端 | 84.14 MiB | 历史运行环境，不能代表当前完整转录依赖 |
| app.asar 及解包的 Node 原生模块 | 73.89 MiB | 含完整前端依赖和一份字体 |
| resources/fonts 字体 | 18.19 MiB | 与旧 app.asar 内字体内容相同 |
| 其它资源 | 0.10 MiB | 资源清单和第三方说明等 |
| **解包目录总计** | **698.67 MiB** | 732,612,399 字节 |

现存便携 EXE 为 **181.88 MiB**。安装包压缩大小和安装后的空间占用必须分别记录，不能把两者相减当成优化收益。

旧 app.asar 中所有 `node_modules` 文件的逻辑大小合计 **53.55 MiB**，包括 lucide-react 的多种模块格式和 sourcemap、React 开发版文件、Tailwind/PostCSS 及其原生构建工具。源码里的 Electron 主进程和 preload 目前使用的是 Electron、Node 内置模块与项目本地模块；React 等渲染器依赖已由 Vite 编译进页面资源，不需要再原样带一份到用户电脑。

只保留应用支持的中、英、日三种 Electron 语言资源，旧目录里的语言资源可从 45.40 MiB 降到 1.81 MiB。加上上述前端依赖和重复字体，历史内容中合计约 **115.33 MiB** 有明确裁剪依据。这是旧产物中可裁剪内容的原始大小，不是新安装包必然缩小的数值；压缩去重也会影响最终收益。

当前配置已经把字体放在 `resources/fonts`，页面也通过该位置加载，因此历史字体重复问题在源码层面已有调整，不能再把 18.19 MiB 全部算成未来新增收益。当前 `frontend/dist` 中虽然残留 `fonts/`，但打包白名单不包含它。相反，生产依赖仍列在 `frontend/package.json` 中，electron-builder 的默认行为仍可能把它们带入包内，单纯列出 `dist/` 白名单不够。

根目录 `bin/` 实测约 **9.06 GiB**，主要是开发用 Faster-Whisper-XXL、模型和缓存。**当前配置只从 bin 复制 ffmpeg.exe 和 ffprobe.exe，并没有把这 9 GiB 整体打进去。** 应保留这一边界。

## 当前发布前需要补齐的问题

### 1. 构建方式还不能保证重复得到相同结果

`build_desktop.bat:99` 使用 PATH 中的 `python`，执行 `pip install -e ".[build]"`，没有按 Python 锁文件安装。当前 PATH 的 Python 是 D 盘的 3.10，项目虚拟环境也是 3.10，而 CI 使用 3.11。开发环境中的包版本也与锁文件不完全相同，例如本地 Playwright 为 1.58.0，锁文件为 1.61.0。

更直接的问题是：`pdm.lock:5` 仅记录 `default`、`dev` 两组，没有 PyInstaller；`pyproject.toml` 却声明了 `build` 组，CI 在 `.github/workflows/quality.yml:27` 执行 `pdm sync -G dev -G build`。这里存在可直接观察到的配置不一致。当前虚拟环境也未安装 PDM/PyInstaller；本次没有为检查而安装工具，没有实际运行 `pdm lock --check` 或远端 CI。

根目录 `mediaflow-backend.spec` 仍硬编码旧的 `D:\Code\MediaFlow` 路径，而正式脚本直接以 `run.py` 调用 PyInstaller，会重新生成 spec。应形成一个明确入口：固定 Python 版本、架构、构建工具及锁文件，在独立发布环境中只安装运行依赖和构建依赖；测试环境独立保留开发依赖。使用一个基于项目相对路径、真正由构建入口消费的 spec/hook 配置。

现有 bat 还会递归清除多个输出目录。本次没有运行它。后续适合使用独立、带版本的输出目录，避免把例行构建与删除旧产物绑定。

### 2. YouTube 所需组件仍依赖开发机环境

`backend/services/youtube_runtime.py:54` 只从系统 PATH 找 `node` / `deno`；`frontend/electron-builder.yml` 未分发预编译的 BgUtils 服务产物。`scripts/setup/setup_youtube.py` 则要求 Git、Node、npm 和 Python pip，在用户电脑上克隆、安装并编译。这适合源码开发环境，不适合交给普通桌面用户。

应在发布阶段准备好固定版本的 EJS、provider、BgUtils 运行产物和所需的生产依赖。桌面运行时按明确路径找到受管 Node，不再要求用户配置 PATH。yt-dlp 官方说明 YouTube 的 JS challenge 需要独立 JS 运行环境；Electron 内部包含 Node，并不意味着后端能够执行系统中的 `node`。[yt-dlp 官方 EJS 文档](https://github.com/yt-dlp/yt-dlp/wiki/EJS)

本机 Python Playwright 已自带一个可独立执行的 Node，实测版本 v24.13.0。可以在发布清单中明确登记和复用经兼容验证的这份 Node，避免另外重复分发；同时让 YouTube 功能与 Playwright 升级一起验证，不能靠猜测内部文件路径。BgUtils 运行产物随基础包提供，体积较大的浏览器仍可按需准备。

### 3. 网页解析需要的浏览器没有交付闭环

`backend/services/browser_service.py:44` 直接调用 `playwright.chromium.launch(headless=True)`。当前包没有声明浏览器资源，也没有在应用内安装浏览器的完整入口。Python Playwright 包及其 Node 驱动不是 Chromium 浏览器本体，Electron 自带的 Chromium 也不会自动成为这个调用的浏览器。

应在相关平台解析第一次使用时，自动检查并安装与锁定 Playwright 版本匹配的 Chromium headless shell，保存到受管工具目录；下载失败允许重试，不阻塞字幕编辑和本地媒体处理。可以提供复用已验证 Edge 的路径，但仍需保留固定浏览器回退，不能把“用户应该装了 Edge”当成稳定性的前提。官方支持指定 Edge channel、单独安装 headless shell，并允许用 `PLAYWRIGHT_BROWSERS_PATH` 统一浏览器安装和查找位置。[Playwright 官方浏览器文档](https://playwright.dev/python/docs/browsers)

### 4. 无 NVIDIA 显卡的电脑存在合成失败风险

`backend/services/video/encoder_capabilities.py:17` 检查 `ffmpeg -encoders` 是否包含 `h264_nvenc`；`encoder_config.py:10` 默认请求 GPU。编码器被编进 FFmpeg，只能说明二进制支持该接口，不能证明机器有 NVIDIA 显卡、驱动匹配且能够初始化编码。

应通过小规模实际编码确认 NVENC 可用，并在明确的 GPU 初始化错误下切换到 `libx264`；磁盘满、输入损坏等其它错误仍应准确报告。默认 CPU 转录应保留，GPU 转录的运行库作为可选组件管理，显卡驱动由系统提供。已有 ASR CPU 回退可继续使用，软件编码回退也需要覆盖相同的新用户场景。这里是静态代码发现，本次未在无 NVIDIA 的干净机器复现。

### 5. 运行目录只判断 D 盘存在，没有保证可以写入

Electron 和 Python 都在 D 盘存在时优先使用 `D:\Tools\MediaFlow\runtime`。如果新用户的 D 盘只读、空间不足或目录不可写，启动可能失败；`frontend/electron/main.ts` 中迁移失败时会退出。仅设置环境变量作为替代入口，对普通用户不够方便。

现有用户继续沿用已配置目录，包括本机 D 盘位置。新用户首次使用应能在界面选择模型、下载和输出位置，提前检查可写性和空间；推荐有足够空间的非系统盘。没有可用非系统盘时提供明确的用户目录选择，不要求编辑环境变量。目录选择需要在依赖该目录的迁移、后端初始化之前完成；更换程序安装目录或升级程序不应重复下载模型。

## 推荐的完整交付方式

| 内容 | 交付方式 | 用户能得到什么 |
| --- | --- | --- |
| Electron 界面、Python 后端及 CPU 转录运行依赖 | 普通 NSIS 安装包内置 | 不安装开发工具也能启动和处理本地文件 |
| FFmpeg、ffprobe、通用字幕字体 | 内置固定版本 | 导入、探测、合成不依赖本机 PATH 和字体安装 |
| yt-dlp、匹配 EJS、预编译 BgUtils 和受管 Node | 随基础包提供 | 常规网络下载不要求用户克隆和编译项目 |
| Whisper 模型 | 首次转录时应用内下载，支持已有模型导入 | 下载一次长期复用，清楚显示模型大小和进度 |
| 网页解析用 Chromium headless shell | 相关功能首次使用时按需安装 | 缺组件时能在界面解决，不只抛出技术错误 |
| NVIDIA 推理运行库 | 用户启用 GPU 后安装兼容组件 | 无需安装完整 CUDA Toolkit、手改系统 PATH |
| Faster-Whisper-XXL | 保留为高级可选工具 | 不强迫所有人下载代码中声明的约 1.33 GiB 归档 |

主分发采用按当前用户安装的 NSIS 完整安装包，支持选择安装位置和创建快捷方式。普通安装版把程序解压安装一次，后续从固定位置运行。现有 portable EXE 的 NSIS 模板在临时目录展开程序、运行后清理，下次启动又需要展开；这会增加大依赖应用的启动开销。需要免安装时可以保留解压即用的 ZIP，但无需让新用户面对多个基础版和完整版的选择。[electron-builder 官方 portable 模板](https://raw.githubusercontent.com/electron-userland/electron-builder/master/packages/app-builder-lib/templates/nsis/portable.nsi)

Python 后端继续采用 `--onedir`，放进安装目录。它已经携带 Python 解释器，不需要再让用户安装 Python。没有必要把它再变成一层启动时自解压的 `--onefile`；PyInstaller 官方说明 onefile 需要先展开支持文件，启动也更慢。[PyInstaller 官方工作方式](https://pyinstaller.org/en/stable/operating-mode.html)

可选组件沿用现有的下载重试、来源记录、空间预算和暂存安装机制，统一展示进度、失败重试和已有组件复用。新增版本校验应在切换前执行，失败保留可用版本。模型的就绪判断需要覆盖引擎实际必需的文件、长度/摘要和真实加载；目前只检查 `config.json`、`model.bin` 存在并读取来源记录，不足以证明模型可以离线使用。支持本地模型导入时也应进行相同验证。

GPU 依赖须按最终锁定的 faster-whisper/CTranslate2 组合确定，用进程自己的 DLL 搜索路径加载。上游当前 faster-whisper 文档要求 CUDA 12 的 cuBLAS 和 cuDNN 9；不应让用户根据网上泛用教程安装一整套开发工具。[faster-whisper 官方 GPU 要求](https://github.com/SYSTRAN/faster-whisper#gpu)

## 缩小体积的具体改动

1. **生成干净的应用发布目录。** 仅放 Vite 输出、Electron 运行 JS、必要合同 JSON 和发布用 package.json；后者不再声明已经被 Vite 编译的 React 等依赖。让 electron-builder 从这个目录取文件。不能原样复制整个开发目录，再依靠零散排除规则补救。当前 `dist-electron` 中已有历史日志/用户数据文件，宽泛复制也可能把这些带入包内。
2. **仅保留中、英、日 Electron 语言资源。** 使用 `electronLanguages`，而不是事后手删 DLL 或运行时资源。保留 Electron 的必要运行库和第三方通知。
3. **后端通过 spec/hook 控制收集内容。** 保留 faster-whisper、CTranslate2、PyAV、ONNX/VAD、tokenizer、模型下载和 PSD 水印所需资源。对真实不用的开发/训练依赖在分析阶段排除；在 electron-builder 最后一步屏蔽 torch 文件夹，不能保证嵌入的 Python 模块同步被移除，也不能保证保留下来的模块依赖完整。
4. **继续让模型、缓存和 XXL 留在可变运行目录。** 不加入主包，不随升级复制第二份，不因重装应用失去已下载模型。
5. **FFmpeg 保留功能后再评估共享库构建。** 当前两个静态 EXE 存在大量重复能力，可以比较同一版本的共享库分发，统一 FFmpeg/ffprobe 所需 DLL；必须保留现有字幕渲染、字体、水印、音频抽取、分段合成与编码能力，再根据实测结果确定唯一分发版本。不能把移除 ffprobe 或用 Electron 的 ffmpeg.dll 替代完整 FFmpeg 当成稳定的瘦身方式。更换分发还要同步现有版本/哈希资源清单，不在本次调查中下载或编译。

当前完整依赖下，单是本机安装的 Playwright、PyAV、CTranslate2、ONNX Runtime 就约 270 MiB；这些是安装环境的文件大小，包含未必分发的文件，也不包含浏览器、模型和 GPU 工具。历史 84 MiB 后端目录没有对应的 CTranslate2/PyAV/ONNX Runtime/Playwright 外置运行文件，因此不能用它当作完整 CPU 转录后端的体积目标。正确补齐功能后，一些体积会增加，重复内容则会减少。**现阶段不承诺把新版压到某个 MB；应先保证完整，再分别记录安装包、解包程序和可选组件的实际大小。**

## 怎样证明新用户能用

现有 `verify_desktop_backend.py` 验证后端健康状态，`run-electron-production-smoke.mjs` 验证桌面壳、后端 ready 和退出。这些检查值得保留，但还没有真正调用转录、浏览器解析和导出；而且会继承开发机 PATH，不能发现全部隐含依赖。

后续发布验证只针对 Windows，围绕现有用户功能进行：在没有 Python/Node/Git、没有预装模型和 Playwright 浏览器、没有 NVIDIA/CUDA 的普通用户环境安装；验证断网启动与字幕编辑，验证 FFmpeg/ffprobe 媒体导入和软件合成；联网完成首次模型下载和一段 CPU 转录，重启断网后再次转录；验证网页下载组件缺失时能安装或重试，而其它功能继续可用。目录覆盖中文和空格路径、只有系统盘及非系统盘不可写的情况。升级保留配置、工作区和模型，不重复下载。

正式允许打包后，这些验证应针对同一份最终待分发文件完成，记录其来源版本、依赖清单、大小和摘要，不把“源码测试通过”或“旧 EXE 能打开”写成新用户验证通过。网络平台本身的地区、登录要求及变化应如实显示，不能承诺所有链接永久可下载。

建议实施顺序是：先统一锁文件与构建入口，再整理发布目录和语言资源，补齐 Node/浏览器/模型/GPU 的组件准备流程、可写目录选择及软件编码回退，最后在获得打包要求后制作并验证安装包。这样最终得到的是一条完整的新用户使用流程，而不是把缺失依赖留给用户手工解决。

## 本次已完成的检查

- 只读测量历史 EXE、解包目录、app.asar 内容、语言资源、字体和本机依赖大小；通过 SHA-256 确认旧包中的两份字体完全相同。
- 运行 `node frontend/scripts/verify-bundled-tools.mjs` 对应校验（工作目录为 frontend）：**2 个内置二进制、1 个字体资源通过**固定清单的版本/大小/摘要检查。
- 阅读当前构建与启动代码、CI、模型与运行时工具安装路径，并核对相关上游官方文档。仅新增本报告和测量摘要；上述建议尚未实施，也没有生成或验证当前版本的安装包。
