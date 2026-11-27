# C01～C07 修复记录

范围固定为 [本轮检查报告](E:/Code/MediaFlow/docs/cohesion-audit-2026-11-02.md) 中的 7 项问题，保留开始前的未提交修复。验收平台为当前 Windows。下面的完成条件在实施前记录，后续按当前源码和实际验证结果更新状态。

| 问题 | 完成条件 | 状态 |
| --- | --- | --- |
| C01 | 前端保存、导出、复制和转录输出共用 SRT 序列化；两端格式化遵守相同精度、进位、负数与长时长规则；文件连续编号不依赖文档 ID | 已验证 |
| C02 | 两端 SRT/VTT 解析对换行、标签、BOM、编号、时间精度及无效输入遵守同一组共享样例；正常多行文本可往返保留 | 已验证 |
| C03 | 任务状态、锁、持久化与事件的变更有独立所有者；队列、控制与生命周期不再接收完整 TaskManager；依赖在运行时组装；原有队列身份、取消、恢复和关闭行为保持通过 | 已验证 |
| C04 | 元数据探测只有一个实现，统一超时、回退和失败规则；音频准备与用例复用已读元数据；静音、ASR 音频准备、切片、编码能力和黑场分析有明确边界 | 已验证 |
| C05 | 普通翻译与校对共用执行及缓存路径，智能模式结果映射独立；原有取消、失败和缓存身份行为保留 | 已验证 |
| C06 | 领域配置检查及错误不依赖 toast、导航或 i18n；相关 UI 入口统一展示错误并引导配置，非 UI 调用无界面副作用 | 已验证 |
| C07 | 恢复和完成结果共用有类型的导入数据与原子 store 操作，应用标识和结果一起更新，人工修订不被重复导入覆盖 | 已验证 |

验证覆盖新增行为回归、所有受影响消费者及已有架构约束，最后运行相关静态检查与完整现有单元测试。没有把打包、提交、推送或在线供应商验收加入本轮范围。


C01～C07 已全部完成。修改后的职责与证据如下：

| 问题 | 实际修复 | 当前证据 |
| --- | --- | --- |
| C01 | [前端公共编解码器](E:/Code/MediaFlow/frontend/src/utils/subtitleParser.ts:161) 和 [Python 编解码器](E:/Code/MediaFlow/backend/utils/subtitle_codec.py:49) 按相同规则四舍五入到毫秒，小时不折回，负数归零，非有限数拒绝。编辑器保存、翻译页两种输出、右键复制和转录拆分都使用公共 SRT 序列化，文件编号从 1 连续生成。 | 两端各 21 项共享合同回归通过，包含 59.9996 秒进位、90061.2346 秒长时长、文档 ID 与文件序号分离，以及输出重新解析。 |
| C02 | [共享合同](E:/Code/MediaFlow/contracts/subtitle-codec-contract.json) 固定 9 类解析样例；两端接受相同的 SRT/VTT 时间规则，保留多行文字，清除相同的 HTML/ASS 样式标签。后端下载 VTT 转换也复用该解析器，不再单独拼装字幕。ASS 页面导入同样保留真实换行。 | 共享样例覆盖 BOM、CRLF、无序号、VTT cue 设置、1～3 位小数、长时长、无效分钟、倒序范围、空文本和注释；字幕文件写入、VTT 转换、多行往返及真实合成测试通过。 |
| C03 | [TaskStateStore](E:/Code/MediaFlow/backend/services/task_state_store.py:15) 持有记录、修订、锁、进度检查点、持久化与事件，向外提供只读记录视图。队列只接收 TaskQueueCallbacks，控制和生命周期直接使用各自所需的组件；[task_system](E:/Code/MediaFlow/backend/runtime/task_system.py:11) 负责组装。TaskManager 保留外部调用入口，不再构造协作者或承担记录变更实现，400 行降到 207 行。 | TaskManager 18 项及任务 API 回归通过，保留队列身份、真实线程/子进程取消、暂停、删除、恢复、历史与关闭测试。新增回归令门面 update_task 抛错，队列仍能通过状态组件持久化失败，控制也能完成暂停；外部直接修改任务字典被拒绝。架构约束禁止协作者重新依赖完整管理器。 |
| C04 | [MediaProber](E:/Code/MediaFlow/backend/services/video/media_prober.py:41) 成为唯一元数据探测入口，使用有超时的 ffprobe 和 ffmpeg 回退；两者都失败则明确抛错，取消不触发另一轮探测。MediaInfo 包含时长、旋转、声道、采样率及流信息。ASR 和合成复用用例已经读取的信息；静音、ASR 准备、切片、黑场、编码能力分别归属独立模块。旧 AudioProcessor 仅保留 20 行兼容别名，生产消费者不再依赖它。 | 4 项新边界回归覆盖统一回退、明确失败、取消和元数据复用；既有真实反相音频修正、采样、片段提取、视频合成与黑场检测回归通过。原先 0 / 12.5 秒的两个时长入口，现在共同得到 12.5 秒。 |
| C05 | 普通翻译和校对合并为同一条执行及缓存路径，仅提示和日志标签按模式变化；智能请求独立，N-to-M 时间轴映射在 [intelligent_timing](E:/Code/MediaFlow/backend/services/translator/intelligent_timing.py:7) 中。 | 两种模式分别验证不可缓存结果、缓存文本规范化和重复请求重用，确认缓存按模式区分且保留原段落时间。既有结构化响应恢复、并行排空、取消和供应商/术语/上下文缓存身份回归通过。 |
| C06 | [executionAccess](E:/Code/MediaFlow/frontend/src/services/domain/executionAccess.ts:50) 只返回带稳定 code 与参数的错误，移除 toast、导航、i18n 依赖。交互入口通过 [executionSetupError](E:/Code/MediaFlow/frontend/src/services/ui/executionSetupError.ts:10) 统一提示和引导；翻译、校对、转录、片段转录/翻译及高光检测均已连接该处理。 | CLI、AI 配置检查在调用 UI 处理之前均不产生提示或导航；UI 处理正确选择设置页且只提示一次。实际翻译 hook 缺配置时不提交任务、不误报任务失败。领域边界静态回归通过。 |
| C07 | [applyCompletedTask](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslationTaskSync.ts:60) 为恢复和完成分支生成同一种有类型的导入数据，再通过 [store.applyTaskResult](E:/Code/MediaFlow/frontend/src/stores/translatorStore.ts:173) 一次写入结果、引用、模式、任务 ID 和应用标识。独立标识 setter 已移除，重复结果不产生新的状态通知。 | store 订阅回归确认只发布一次完整状态；人工修改后重复导入同一结果不会覆盖，更新版本仍可导入。历史恢复和任务完成 hook 回归均通过。两种窗口的浏览器流程确认机器结果可见、人工改写后离开页面再回来仍保留。 |

架构预算没有放宽：TaskManager 上限从 400 收紧为 260 行，并增加状态组件、音频兼容入口、元数据入口及翻译同步 hook 的保护。最大的历史迁移、文本算法和生成类型文件保留原职责，没有为了降低文件行数破坏兼容性。

最终在当前 Windows 工作树上完成以下验证。后端的实际选择命令为 `pytest tests -m "not integration and not slow"`，本次收集并执行 455 项，没有失败或跳过；这不代表调用过真实在线供应商或下载了模型。

| 验证 | 结果 | 原始证据 |
| --- | --- | --- |
| 后端现有单元测试及新增回归 | 455 项通过 | [JUnit](E:/Code/MediaFlow/output/cohesion-repair-20261102/backend-verified.xml)、[日志](E:/Code/MediaFlow/output/cohesion-repair-20261102/backend-verified.log) |
| 前端全量测试，含现有 Electron 文件与关闭回归 | 90 个文件、457 项通过 | [JSON](E:/Code/MediaFlow/output/cohesion-repair-20261102/frontend-final.json)、[日志](E:/Code/MediaFlow/output/cohesion-repair-20261102/frontend-final.log) |
| 译文完成、人工修改与页面重挂载的浏览器流程 | 800×600、1440×900 各 1 项通过，截图比较通过 | [JSON](E:/Code/MediaFlow/output/cohesion-repair-20261102/browser.json)、[日志](E:/Code/MediaFlow/output/cohesion-repair-20261102/browser.log) |
| 类型检查、ESLint、CI 同口径 Ruff、架构预算、生成合同漂移、git diff --check | 全部返回 0 | [检查记录](E:/Code/MediaFlow/output/cohesion-repair-20261102/quality-checks.json)、[类型检查](E:/Code/MediaFlow/output/cohesion-repair-20261102/typecheck.log)、[ESLint](E:/Code/MediaFlow/output/cohesion-repair-20261102/lint.log) |

浏览器使用本次源码新生成的 renderer，输出到独立审计目录，保留既有构建目录；这是浏览器验证所需的前端编译，没有生成桌面安装包。媒体、SQLite、线程和进程行为由现有真实本地回归覆盖，供应商、远端平台与浏览器中的 HTTP 后端使用受控替身。

修正过程中曾出现 TypeScript 参数属性不受当前编译设置支持、Python 类型导入遗漏，以及测试替身仍引用旧音频类等问题。首次完整后端运行还发现新增测试误用了合同不支持的 `en`，已改成正式的 `English`；静音 API 替身改为正式消费者现在使用的 SilenceAnalyzer。首次完整后端的 2 项失败保留在 `output/cohesion-repair-20261102/backend.log` 和 `backend.xml`，随后完整运行均通过，没有忽略失败或放松断言。最后又收紧了任务记录的写入所有权，并完整重跑后端 455 项得到当前 verified 报告。

逐项结果与测试身份保存在 [机器记录](E:/Code/MediaFlow/docs/cohesion-repair-2026-11-02.closure.json)。当前 462 个生产源码文件及相关测试、合同、入口共 654 个文件的 SHA256 保存在 [源码清单](E:/Code/MediaFlow/output/cohesion-repair-20261102/validated-source-manifest.json)。本轮没有安装依赖、迁移真实用户数据、打包、提交、推送或部署；所有修复仍在本地工作树，开始前已有的修改继续保留。
