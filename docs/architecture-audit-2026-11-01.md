# MediaFlow 前后端架构检查（2026-11-01）

本轮确认 **20 项问题：P1 10 项、P2 9 项、P3 1 项**。现有分层、依赖注入和生成模型已经具备基础，主要缺口在于：异步结果缺少一致的文档归属，任务没有固定输入版本和输出文件所有权，摘要与详情的边界没有贯通全部消费者，异常发生后的执行和持久化状态也没有完全一致。

检查对象是 `E:\Code\MediaFlow` 当前 Windows 工作树，基线提交为 `c4a4861bb32e2d81fc1bc1515e5dd3b58ca0486c`，包含检查开始前已经存在的未提交修复。已阅读既有 MF-01～MF-09 修复账本，下面不重复声称这些已修复路径仍有原缺陷；A01、A08 等指出的是其他仍未覆盖的消费者或边界。

范围覆盖 React 页面和 hooks、Zustand 文档与撤销、HTTP/WebSocket 任务同步、Electron IPC 和关闭流程、FastAPI 用例层、队列与 SQLite、下载、ASR、翻译、合成、片段导出、预览、设置以及工具和模型存储入口。导入依赖扫描覆盖生产源码，已记录 440 个源码文件的哈希；这不等于逐条业务行为都经过真实媒体验证。“20 项”表示本轮已经证实的问题，不表示软件已经被证明不存在其他缺陷。这里没有把本地桌面应用按公网服务要求审计，也没有增加跨平台、打包或部署验收。

P1 表示应优先修复的数据丢失、结果错误或队列停止问题；P2 表示特定并发、恢复或异常条件下的可靠性问题；P3 表示当前质量检查与合同维护问题。每项同时给出触发条件、源码依据和对应修复边界。

## A01 · P1 · 异步编辑结果仍可能写入另一份文档

在视频 A 上启动片段转写后切换到视频 B，A 的响应返回时，`addSegments` 会直接修改当前 store。已有文件加载和保存操作采用文档会话检查，但片段转写、选中字幕翻译和智能拆分没有采用同样的规则。翻译页文件加载也没有加载次序检查：先选 A、再选 B，A 读取较慢时仍会覆盖 B。选中字幕翻译还可能按重复的段落 ID 改到新文档的同名段落。

依据：[片段转写返回后直接追加](E:/Code/MediaFlow/frontend/src/hooks/editor/useSegmentProcessingActions.ts:105)、[选中字幕翻译直接更新](E:/Code/MediaFlow/frontend/src/hooks/editor/useContextMenuBuilder.ts:147)、[智能拆分直接替换](E:/Code/MediaFlow/frontend/src/hooks/editor/useEditorActions.ts:136)、[翻译页加载完成后直接提交](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslatorFileLoader.ts:108)。前端探针分别复现了“旧转写追加到 B”和“较慢的 A 覆盖较新的 B”。应让所有修改文档的异步命令捕获文档会话和修订，在提交前统一核对；同一文档中用户已经继续编辑的段落也必须做冲突判断。

## A02 · P1 · 已完成任务会反复覆盖人工修正的译文

翻译任务完成后，用户可以修改译文。此时只要另一项任务有进度变化，整个 `tasks` 数组就会改变，完成任务同步 effect 再次执行，把原机器译文重新写回 store。它没有记录“该任务的该版本结果已经应用”，也没有区分任务结果和用户继续编辑的工作副本。

依据：[完成任务无条件写入译文](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslationTaskSync.ts:182)。前端探针先把译文改成人工版本，再加入无关下载任务，译文确实恢复为机器版本。应按任务 ID 和结果版本只导入一次，随后由文档修订管理编辑，更新任务摘要不能重写工作副本。

## A03 · P1 · 自动修复字幕重叠会破坏撤销记录

`fixOverlaps` 只复制了数组，没有复制数组中的字幕对象，随后直接修改 `current.start/end`。而撤销记录保存的是旧字幕数组及其对象引用。界面在计算修复结果以后才调用带撤销的替换动作，因此旧数据在建立撤销点之前已经被改动；更早的历史引用也可能被污染。

依据：[浅复制后修改原对象](E:/Code/MediaFlow/frontend/src/utils/validation.ts:68)、[撤销历史保存字幕引用](E:/Code/MediaFlow/frontend/src/stores/slices/historySlice.ts:20)。实际 store 探针显示：撤销后第二条字幕仍从 1.05 秒开始，而不是原来的 0.9 秒，文档修订却已经等于已保存修订。应保证字幕转换函数不修改输入对象，把不可变数据规则贯彻到编辑命令和历史存储。

## A04 · P1 · 任务摘要被当成详情，重启后缺少重试和结果恢复

后端 `/tasks/` 明确返回 `TaskSummaryView[]`，不包含 `request_params` 和 `result`；前端 `listTasks()` 却把返回值声明成统一的 `Task[]`。`canRetryTask` 要求 `request_params.steps`，因此重启后只从历史列表恢复的失败任务没有重试按钮。转写和翻译的完成任务恢复也依赖结果详情，但 TaskProvider 只为活跃任务和新到达的终态事件补取详情，启动时的终态历史没有这一步。已有结果恢复效果取决于工作区或输出文件是否恰好保留，不能由任务历史保证。

依据：[后端摘要接口](E:/Code/MediaFlow/backend/api/v1/tasks.py:25)、[详情独有字段](E:/Code/MediaFlow/backend/models/task_contracts.py:82)、[客户端错误的列表声明](E:/Code/MediaFlow/frontend/src/api/client.ts:296)、[重试依赖详情](E:/Code/MediaFlow/frontend/src/services/tasks/taskRuntimeState.ts:20)、[启动只合并列表](E:/Code/MediaFlow/frontend/src/context/TaskProvider.tsx:116)。后端模型探针与前端重试探针共同验证了这一断点。应分别建模摘要和详情，使用生成的操作响应类型约束客户端；需要详情的恢复、重试和展开操作应显式加载详情，或由摘要提供稳定的可重试能力字段。

## A05 · P1 · 下载使用标题作为文件身份，会把其他媒体当成本次下载

前端通常把标题传为 `filename`，后端自定义文件名模板不包含平台 ID 或 URL 身份，同时设置 `nooverwrites=True`。两个不同 URL 只要标题相同、最终扩展名相同，就会使用同一目标；已存在的文件可能被跳过并作为新任务的产物。即便是同一视频，后来选择不同清晰度或编码，也可能继续拿到旧文件。单靠 `nooverwrites` 不能证明文件属于本次媒体和参数。

依据：[前端以标题命名](E:/Code/MediaFlow/frontend/src/services/domain/downloadSubmission.ts:56)、[不覆盖配置](E:/Code/MediaFlow/backend/services/downloader/config_builder.py:97)、[无身份后缀的模板](E:/Code/MediaFlow/backend/services/downloader/config_builder.py:121)。后端探针验证两个 URL 的目标模板完全相同且配置跳过已有文件；本轮没有连接真实平台下载。应让输出身份包含来源媒体 ID、格式参数，并在复用前核对来源记录；显示标题与文件对象身份应分开。

## A06 · P1 · 不同任务会写入同一个输出文件

任务去重只针对完整请求相同的任务，因此不同质量、模型或模式可以同时执行；但合成默认始终输出 `原名_synthesized.mp4`，翻译同语言的标准和智能模式也使用相同路径，转写始终写同名 SRT。默认队列并发为 2，没有按目标路径预留或串行化。FFmpeg 又使用覆盖模式，两个请求会竞争同一文件，先完成任务的历史结果也会被后来的任务改变。

依据：[合成固定输出命名](E:/Code/MediaFlow/backend/application/synthesis_service.py:16)、[翻译文件生成](E:/Code/MediaFlow/backend/application/translation_service.py:29)、[FFmpeg 覆盖输出](E:/Code/MediaFlow/backend/services/video/ffmpeg_runner.py:19)。探针确认 CRF 不同的两个合成请求产生同一输出路径；没有运行真实编码竞争。应在提交时建立输出所有权，采用任务独立产物路径，并对用户显式选择的同一目标做冲突处理。产物发布后，历史任务应指向其自己的版本。

## A07 · P1 · 排队和恢复任务没有固定输入版本

编辑器提交导出时保存 SRT，然后仅把可继续修改的文件路径传给任务；队列真正执行前再次保存该字幕，就会导出后来版本而不是提交时看到的内容。水印也全部引用可被新上传覆盖的 `latest.png`。恢复检查只核对步骤历史等元数据，没有校验输入和已完成产物的内容身份。翻译每批还会重新读取当前供应商和相关术语，同一次长任务可以在设置变化后混用配置。

依据：[合成传递可变字幕路径](E:/Code/MediaFlow/backend/application/synthesis_service.py:23)、[水印写入固定 latest 文件](E:/Code/MediaFlow/backend/application/watermark_preview_service.py:60)、[每批重新获取客户端与术语](E:/Code/MediaFlow/backend/services/translator/llm_translator.py:212)、[恢复上下文](E:/Code/MediaFlow/backend/core/context.py:64)。探针经正式 SynthesizeStep 提交参数，排队期间改写自有测试字幕，步骤读取到后改的版本。供应商混用部分由源码确认，未连接真实供应商复现。应固定小型输入和执行配置，对大型媒体记录可验证身份；检查点恢复必须核对依赖版本，并明确输入变化后的处理方式。

## A08 · P1 · 普通字幕保存和整段合成没有原子发布保护

工作区和设置已有原子写入，但用户字幕仍被 `open(..., 'w')` 或 Electron `writeFile` 直接截断覆盖；写到一半磁盘满或进程退出时，返回失败也无法恢复原文件。整段合成直接让 FFmpeg 写最终路径，取消或失败可留下不完整输出，并破坏旧的完整输出。片段导出的 staging 发布机制尚未复用到这些路径。

依据：[Python SRT 直接覆盖](E:/Code/MediaFlow/backend/utils/subtitle_writer.py:60)、[Electron 文本直接覆盖](E:/Code/MediaFlow/frontend/electron/ipc/dialog-handlers.ts:226)、[编码直接覆盖最终路径](E:/Code/MediaFlow/backend/services/video/ffmpeg_runner.py:19)。故障注入探针对本轮自建文件模拟部分写入后失败，旧完整内容确实变成 6 字节残片，函数只返回空路径。应统一使用同目录临时文件、写入确认、校验和原子替换；失败保留最后完整版本，媒体完成后才发布到最终路径。

## A09 · P1 · 翻译全部失败仍可被报告为成功

标准翻译和校对的逐行降级在供应商错误或空响应时保留原文，只设置 `cacheable=False`。上层取走 `outcome.segments` 后丢弃降级信息，正常保存字幕，并通过非空结果检查。用户会得到“任务完成”，但文件可能一行也没有翻译；自动流程还可能继续烧录这些原文。

依据：[失败后保留源字幕](E:/Code/MediaFlow/backend/services/translator/llm_translator.py:121)、[上层只返回字幕](E:/Code/MediaFlow/backend/services/translator/llm_translator.py:283)、[结果固定 success=True](E:/Code/MediaFlow/backend/application/translation_service.py:70)。探针令所有逐行请求失败，返回仍是原始英文，且没有可向上报告的错误字段。应保留逐段成功、失败和降级信息，全部失败必须失败，部分成功必须显式告知用户并限制自动后续步骤。

## A10 · P1 · 记录失败状态再次报错，会永久减少队列工作协程

执行异常处理分支会再次 `await update_task(status='failed')`，这次写库失败没有内层保护，会直接结束整个 worker。`start()` 只检查 `_workers` 列表非空，不检查其中协程是否已经结束；没有监督和恢复机制。一旦全部 worker 因这类异常退出，后续任务一直排队，后端健康状态仍可以是 ready。

依据：[异常处理内再次写库](E:/Code/MediaFlow/backend/services/task_queue_runner.py:141)、[只按非空列表判断已启动](E:/Code/MediaFlow/backend/services/task_queue_runner.py:91)。探针模拟媒体失败后 SQLite 失败状态写入再次失败，唯一 worker 确实结束，再调用 start 也没有启动后续任务。应隔离单次任务错误和 worker 生命周期，监督异常退出，持久化失败应进入可恢复故障状态并反映到健康信息。

## A11 · P2 · 任务恢复读取失败被标记为“已加载”

运行任务从 SQLite 读取失败后，异常只被记录，`finally` 仍设置 `_tasks_loaded`。之后 `wait_until_loaded` 成功返回，`init` 也因“已经加载”不再尝试，暂停或未完成任务从当前会话中消失。新的提交和去重又以不完整的内存任务集为依据。

依据：[读取失败仍设置完成事件](E:/Code/MediaFlow/backend/services/task_lifecycle_coordinator.py:68)。探针令第一次读取失败，重复初始化后读取次数仍为 1、完成事件仍为真。应区分“加载结束”和“加载成功”，提供受控重试；在恢复失败期间明确报告任务状态不可用，避免用不完整任务集接受重复工作。

## A12 · P2 · 平台处理器会关闭其他请求正在使用的共享浏览器

BrowserService 是共享单例，但抖音和快手分析在各自 `finally` 中直接调用它的 `stop()`。两个分析并发时，先结束的请求会关掉另一个请求的 browser/context；首次启动也没有锁，可能并发启动后覆盖引用。该生命周期同时由应用 runtime 和单次业务请求管理。

依据：[抖音请求直接停止共享服务](E:/Code/MediaFlow/backend/services/platforms/douyin.py:70)、[快手相同行为](E:/Code/MediaFlow/backend/services/platforms/kuaishou.py:134)、[无锁启动](E:/Code/MediaFlow/backend/services/browser_service.py:13)。探针运行正式抖音处理器的两个受控并发分析，快请求关闭共享浏览器，慢请求因此失败；未启动真实浏览器或访问平台。应由 runtime 管理 browser，单个请求只关闭其 context，并对启动、停止和活跃使用进行协调。

## A13 · P2 · 片段处理和预览仍使用另一套执行生命周期

流水线现在会保留工作线程所有权并排空，但片段转写直接等待 `run_in_executor`，同步翻译、预览和波形使用裸 `to_thread`。这些工作不在任务队列的并发、取消和收尾边界内。取消请求等待者并不会结束底层工作，页面切换也只有部分前端结果忽略逻辑。音频准备和部分媒体子进程还采用阻塞调用，无法在静默阶段及时响应控制。

依据：[片段转写裸 executor](E:/Code/MediaFlow/backend/application/transcription_service.py:81)、[预览和波形裸线程执行](E:/Code/MediaFlow/backend/application/editor_service.py:70)、[音频准备阻塞执行](E:/Code/MediaFlow/backend/utils/audio_processor.py:214)。探针取消片段转写协程后，协程已结束但受控工作线程仍运行。应为这些现有操作提供统一的执行登记、取消和排空机制，并让子进程有可被控制的拥有者；不需要在产品内增加 Agent 或聊天设施。

## A14 · P2 · WebSocket 快照没有遵守任务修订规则

普通 merge 会检查 incoming revision，snapshot 分支却直接调用 `mergeTaskDetail`。这个函数只对修订相等做特殊处理，不拒绝更旧修订。因此较新的 HTTP 详情可能被较旧快照覆盖，出现状态和进度回退，并把旧摘要与新结果拼在同一个对象里。

依据：[snapshot 直接合并](E:/Code/MediaFlow/frontend/src/hooks/tasks/useTaskStore.ts:194)。探针先写入 revision 9 的已完成详情，再处理 revision 2 的运行中快照，结果确实变为 revision 2、running。应为快照、增量和 HTTP 详情使用同一版本判断；全量快照还应定义其采样时刻、删除和流切换规则。

## A15 · P2 · 设置重试会重新执行已被新编辑取消的删除

删除设置键的请求发送后，用户重新设置同一键，会从当前待删除集合中移除该键。但是旧请求失败时，catch 无条件把旧 `removals` 加回来，下一次请求同时包含“设置新值”和“删除该键”。后端先应用 updates 再 remove，新值最终被删除。

依据：[失败后无条件恢复旧删除](E:/Code/MediaFlow/frontend/src/services/persistence/uiStateSettings.ts:166)。探针验证了实际第二个补丁同时包含新值和删除项，成功响应后缓存也丢掉该值。应按键记录修改修订，失败恢复只能恢复仍属于同一次修改的操作；重试应表达当前意图，不能重新执行过期命令。

## A16 · P2 · 关闭确认只等待工作区，不等待执行偏好保存

ASR 引擎、翻译和合成偏好保存在 UI settings 中，有 250ms 防抖和独立写入队列。但 BootApp 的准备关闭回调只调用 `flushWorkspaceStateForShutdown`。UI settings 靠 `beforeunload/pagehide` 发起异步 keepalive，既不报告最终保存成功，也不阻止主进程随后停止后端。刚修改偏好立即退出或保存失败时，关闭仍可能被确认成功。

依据：[关闭回调仅等待工作区](E:/Code/MediaFlow/frontend/src/components/startup/BootApp.tsx:266)、[设置卸载时异步提交](E:/Code/MediaFlow/frontend/src/services/persistence/uiStateSettings.ts:183)。探针存在未发送 UI 设置时，正式工作区关闭函数返回 true，设置写入没有发生。应把所有持久化生产者纳入关闭等待，并返回明确的成功或失败；失败时保留可重试状态。

## A17 · P2 · HTTP 超时只保护响应头，不保护响应体

通用 request 在 `fetch` 返回后立即清除超时，再等待 `res.json()`、`arrayBuffer()` 或错误文本。收到响应头后响应体不再结束，调用就会无限等待；波形、设置保存和关闭等使用者会失去原本设置的超时保障。

依据：[提前清除请求超时](E:/Code/MediaFlow/frontend/src/api/client.ts:125)。探针让响应头立即返回、JSON body 保持等待，31 秒后 AbortSignal 仍未取消。应到读取和解析响应体结束的 finally 才清除超时，并明确区分网络、超时和响应解析错误。

## A18 · P2 · 验证错误处理器会把原始错误变成序列化错误

Pydantic 的模型级验证错误在 `exc.errors()` 中包含 `ctx.error=ValueError(...)`。处理器把它直接放进任意类型 details，再 `model_dump(mode='json')`，导致响应构造本身失败。测试中的非法裁剪范围最后返回的是 400 `invalid_input` 和“Unable to serialize unknown type”，原来的字段位置与约束信息丢失，而不是约定的 422 验证错误。

依据：[直接序列化原始验证错误](E:/Code/MediaFlow/backend/runtime/backend_bootstrap.py:96)。已用真实 FastAPI TestClient 和正式处理器复现；没有创建业务任务。应在边界统一转换为 JSON 安全的错误结构，保留字段位置、约束和稳定错误码。

## A19 · P3 · 当前消息合同检查已经失败

运行现有 `test_task_message_contract.py` 时，`test_task_message_catalog_is_unique_and_every_code_has_a_backend_producer` 因 `execution_spec_missing` 没有当前后端生产者而失败。队列重构以后旧消息仍留在运行合同、生成前端目录和多语言文本中。生成文件一致只能证明“共同保留了这个消息”，不能证明还有生产路径。

依据：[遗留消息码](E:/Code/MediaFlow/contracts/runtime-contract.json:46)、[现有合同测试](E:/Code/MediaFlow/tests/test_task_message_contract.py:16)。这是实际测试失败，不是推断。应明确该消息是否仍为兼容合同的一部分，保留时声明兼容用途，否则同步整理合同和消费者；不要通过放宽检查来隐藏漂移。

## A20 · P2 · 下载持久化的是临时直链，原始页面地址丢失

视频解析得到 direct_src 后，前端把它替换为 pipeline 的 `url`；原始页面 URL 只留在前端下载历史，不在后端请求合同内。后端因此也把 CDN 地址当作 source_url。排队较久、重启或恢复时，如果签名直链已经失效，就无法重新通过平台处理器解析；重试会继续提交同一条旧直链。前端历史未必能恢复到与任务一一对应的原始解析信息。

依据：[用 directUrl 替代原地址](E:/Code/MediaFlow/frontend/src/services/domain/downloadSubmission.ts:116)、[流水线只传该 URL](E:/Code/MediaFlow/backend/application/pipeline_steps/download.py:45)、[下载结果来源也沿用该地址](E:/Code/MediaFlow/backend/services/downloader/service.py:252)。这是请求生产者、持久化和重试链的源码确认；本轮未等待真实平台签名过期。应持久化稳定页面地址和媒体身份，把直链当作有时效的解析结果，执行和恢复时按需重新解析。

## 验证结果与交付边界

前端已有聚焦测试 9 个文件、89 项通过。后端已有任务队列、流水线、编排以及架构和合同测试共 37 项，36 项通过，1 项失败，即 A19。前端类型检查、ESLint、导入循环检查、API 分层检查、文件职责预算检查和前端生成合同检查通过。上述结果不能抵消具体行为缺陷：新增前端 9 个复现和后端 11 个探针均确认了对应观察，共 20 个检查。

**复现测试通过表示缺陷被成功复现，不表示缺陷已修复。** 探针用受控响应、内存状态、故障注入和本轮自建文件，没有访问真实媒体、真实设置、在线模型或供应商。初次探针配置曾因测试文件定位和 mock 回调不稳定而失败，已调整后运行；验证错误探针最初预期 500，真实结果是 400，报告按实际结果记载。

所有证据保存在 [审计目录](E:/Code/MediaFlow/output/architecture-audit-20261101)：[后端结果](E:/Code/MediaFlow/output/architecture-audit-20261101/backend-probes.json)、[前端结果](E:/Code/MediaFlow/output/architecture-audit-20261101/frontend-probes.json)、[已有前端测试](E:/Code/MediaFlow/output/architecture-audit-20261101/frontend-existing-tests.json)、[后端合同检查](E:/Code/MediaFlow/output/architecture-audit-20261101/backend-static-tests.log)、[源码哈希清单](E:/Code/MediaFlow/output/architecture-audit-20261101/source-manifest.json)。可复跑的探针源码和独立 Vitest 配置也保留在该目录。

本轮新增的是本报告和隔离审计证据，没有修改产品源码，没有删除文件，没有安装依赖、打包、提交或推送。建议按 A01～A03 的编辑数据保护、A05～A08 的文件输入输出规则、A04 的摘要详情边界、A09～A13 的任务错误和生命周期，最后其余同步与合同问题的顺序修复。修复时应围绕这些既有链路完成，不需要重写整个项目或引入新的框架。
