# MediaFlow 内聚、耦合与重复实现检查（2026-11-02）

当前项目已经有清晰的前后端分层，但局部仍有明显的职责集中和重复实现。本轮确认 7 项值得处理的问题，其中字幕编解码、媒体探测的重复实现已经出现可复现的行为差异。没有发现一个包办全项目业务的典型上帝类；TaskManager 是剩余的主要耦合中心，AudioProcessor、MediaProber 和 LLMTranslator 则存在子系统内部职责偏多的情况。

检查对象是 `E:\Code\MediaFlow` 的当前 Windows 工作树，HEAD 为 `c4a4861bb32e2d81fc1bc1515e5dd3b58ca0486c`。工作树已经包含 MF-01～MF-09、A01～A20 的未提交修复；本报告按当前源码判断，没有把旧报告中的已修复问题重新列为缺陷。本轮只新增检查报告与忽略目录下的审计证据，没有修改产品源码。

静态扫描覆盖后端 173 个文件、React 前端 261 个文件、Electron 17 个文件，共 451 个生产源码文件、52,599 行，包含生成的类型文件。33 个文件达到 300 行。逐项人工检查集中在任务系统、运行时组装、字幕编解码、音频与媒体探测、翻译、编辑器、前端领域服务和持久化边界；这不表示每一行业务代码都经过人工审阅。范围是用户要求的架构与重复实现检查，没有增加跨平台、在线模型、打包或发布验收。

下表中的“优先”表示已经有行为差异，或者是主要的耦合中心；“后续”表示目前证实的是维护成本，没有据此推断新的运行故障。

| 编号 | 顺序 | 判断 | 建议处理的边界 |
| --- | --- | --- | --- |
| C01 | 优先 | 前端多套 SRT 输出实现已经不一致 | 统一时间格式化与 SRT 序列化 |
| C02 | 优先 | 前后端 SRT 解析语义已经不一致 | 统一字幕解析规则与跨语言样例 |
| C03 | 优先 | TaskManager 的职责拆分仍不彻底 | 统一任务状态变更所有权，缩小协作者接口 |
| C04 | 优先 | 音频、视频重复探测，错误策略不同 | 统一媒体元数据入口，拆开音频工具职责 |
| C05 | 后续 | LLMTranslator 的普通翻译和校对重复 | 合并保留时间轴的翻译执行与缓存路径 |
| C06 | 后续 | 领域层检查配置时直接操作界面 | 领域层返回原因，由 UI 处理提示和导航 |
| C07 | 后续 | 恢复译文和任务完成的导入逻辑重复 | 统一翻译任务结果应用操作 |

1. **C01：SRT 输出分散在多个位置，已经输出不同的时间。** 公共实现 [subtitleParser.ts](E:/Code/MediaFlow/frontend/src/utils/subtitleParser.ts:159) 使用向下取整；编辑器 [editorFileHelpers.ts](E:/Code/MediaFlow/frontend/src/hooks/editor/editorFileHelpers.ts:39) 使用 Date 截取时间；翻译页 [translatorFileHelpers.ts](E:/Code/MediaFlow/frontend/src/hooks/translator/translatorFileHelpers.ts:69) 使用 Date 和四舍五入。翻译页的手动导出、发送编辑器还分别在 [useTranslatorOutputActions.ts](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslatorOutputActions.ts:77) 和同文件第 125 行重新拼装 SRT，右键复制也在 [useContextMenuBuilder.ts](E:/Code/MediaFlow/frontend/src/hooks/editor/useContextMenuBuilder.ts:166) 重复公共 toSRT 的逻辑。后端则另有 [SubtitleWriter.format_timestamp](E:/Code/MediaFlow/backend/utils/subtitle_writer.py:18)。这不是只有代码外形相似：59.9996 秒在公共函数和编辑器得到 `00:00:59,999`，翻译页和后端得到 `00:01:00,000`；90061.2346 秒在公共函数得到 `25:01:01,234`、后端得到 `25:01:01,235`，编辑器和翻译页分别得到 `01:01:01,234` 与 `01:01:01,235`，小时已经折回。应在前端保留一个不依赖 Date 的时间格式化函数和一个 SRT 序列化函数，让保存、导出、复制和转录拆分输出全部复用；Python 与 TypeScript 使用同一组时间精度、进位、小时数和字幕编号样例。文档内部段落 ID 与文件中的连续序号需要明确区分。

2. **C02：字幕解析没有统一的文本和兼容性规则。** 前端 [parseSRT](E:/Code/MediaFlow/frontend/src/utils/subtitleParser.ts:51) 会寻找任意时间行，并通过 [normalizeSubtitleText](E:/Code/MediaFlow/frontend/src/utils/subtitleParser.ts:22) 把多行文本合并为空格；后端 [SubtitleParser.parse_srt](E:/Code/MediaFlow/backend/utils/subtitle_parser.py:104) 固定读取第二行时间、保留文本换行并移除 HTML 标签。同一份常规输入 `<i>Hello</i>\nworld`，前端产生 `<i>Hello</i> world`，后端产生 `Hello\nworld`。两位毫秒、无序号输入在前端得到一个段落，在后端得到空数组；后两类属于兼容性策略差异，不能只据此说后端违反 SRT 标准，但前端接受之后不应让下游再默默按另一套规则处理。应固定换行、标签、编号和兼容格式的规则，并像已有的字幕拆分合同一样提供共享 JSON 样例。跨语言保留各自实现是合理的，应统一的是语义；预览需要合并显示时，应在显示层处理，不要在解析阶段丢掉换行信息。

3. **C03：TaskManager 仍是任务子系统的主要耦合中心，不能只看它已经被压到 400 行。** [TaskManager.__init__](E:/Code/MediaFlow/backend/services/task_manager.py:27) 自己构造多个协调器并回传绑定方法；[队列启动](E:/Code/MediaFlow/backend/services/task_queue_runner.py:96)、[暂停控制](E:/Code/MediaFlow/backend/services/task_control_service.py:45)、[生命周期关闭](E:/Code/MediaFlow/backend/services/task_lifecycle_coordinator.py:112) 又接收整个、没有接口类型约束的 task_manager。队列和控制模块各调用它的 6 个不同成员，关闭过程也回调管理器。因此，导入图没有循环，并不意味着运行时协作已经低耦合。管理器同时持有任务字典和锁，负责 [进入运行状态](E:/Code/MediaFlow/backend/services/task_manager.py:244)、[持久化更新、历史裁剪及事件发布](E:/Code/MediaFlow/backend/services/task_manager.py:322)，还暴露查询、恢复和批量控制入口。42 个方法中有不少是合理的转发，所以不把它简单判成“所有方法都该搬走”的上帝类；真正需要处理的是状态变更所有权和协作者接口。建议让同一个任务状态组件负责任务记录、锁、状态转换、持久化与对应事件，队列只通过明确的小接口报告开始、失败和结束，控制与关闭也通过这些入口操作；由运行时组装依赖，TaskManager 可以继续作为兼容外观。只继续搬方法、同时保留完整管理器回调，会增加文件数量却难以降低耦合。

4. **C04：媒体元数据重复探测，AudioProcessor 和 MediaProber 的职责也偏宽。** [AudioProcessor.get_audio_duration](E:/Code/MediaFlow/backend/utils/audio_processor.py:22) 与 [MediaProber.get_duration](E:/Code/MediaFlow/backend/services/video/media_prober.py:122) 各自启动 ffprobe，前者失败返回 0，后者尝试 ffmpeg；音频的 [通道探测](E:/Code/MediaFlow/backend/utils/audio_processor.py:225) 又是一套命令。MediaProber 已有 [probe_media](E:/Code/MediaFlow/backend/services/video/media_prober.py:50)，但 [has_audio](E:/Code/MediaFlow/backend/services/video/media_prober.py:289) 和 [probe_resolution](E:/Code/MediaFlow/backend/services/video/media_prober.py:304) 仍保留独立探测、回退和旋转处理。受控模拟 ffprobe 不可用而 ffmpeg 能读到 12.5 秒时，两套时长入口分别返回 0 和 12.5；这是依赖替身下的规则复现，没有把它说成真实用户文件故障。AudioProcessor 的 463 行还同时包含静音检测、分段规划、声道相位分析、ASR 输入准备、PCM 解码和片段提取；MediaProber 的 345 行又混有编码器能力检测及黑场分析。建议统一返回包含时长、流、声道和旋转信息的元数据，并统一超时、回退和失败语义，同一次用例显式复用结果；静音分析、ASR 音频准备和媒体切片可以按用途拆开，NVENC 检测移到编码能力模块。不要把不同输出格式的解码和提取强行合成一个布满开关的函数，也不要引入没有文件身份失效规则的全局缓存。

5. **C05：普通翻译与校对有可直接合并的执行、缓存路径。** [LLMTranslator](E:/Code/MediaFlow/backend/services/translator/llm_translator.py:274) 中 standard 分支和第 297 行的 proofread 分支，都调用 `_translate_with_correction`，随后检查取消、根据 cacheable 写入相同结构的缓存并返回；实际差异是模式名和此前已经构造好的提示词。`_translate_batch_struct` 本身为 181 行，同时处理会话读取、术语筛选、提示构造、缓存、模式分流、响应恢复和智能模式的时间轴重建。建议把普通翻译和校对归为同一条“保留原段落时间轴”的执行路径，模式只提供提示和日志标签，缓存读写收敛到同一处；智能模式保留自己的结果映射，因为它确实会重建段落。当前 458 行并不等于全局上帝类，但这是翻译子系统里值得继续减轻职责的类。

6. **C06：领域层的配置检查绑定了提示和页面跳转。** [ensureAiTranslationConfigured](E:/Code/MediaFlow/frontend/src/services/domain/executionAccess.ts:50) 和 [ensureCliTranscriptionConfigured](E:/Code/MediaFlow/frontend/src/services/domain/executionAccess.ts:64) 读取配置后，直接弹 toast、导航到设置页，再抛出错误；错误构造器也依赖当前 i18n。这些函数被 executionService 和 editorService 共同调用，因而正常的后台调用、批量提交或测试也必须承担同样的 UI 副作用。建议让领域层只给出带稳定 code 和必要参数的配置问题，前端交互入口统一翻译文案、提示和导航，保留“缺配置时引导用户”的当前产品体验。本项确认的是职责耦合，没有声称已经复现多次跳转或其他新的界面故障。

7. **C07：翻译任务完成结果有两套相似的导入实现。** [useTranslationTaskSync](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslationTaskSync.ts:125) 的历史恢复分支和 [完成任务分支](E:/Code/MediaFlow/frontend/src/hooks/translator/useTranslationTaskSync.ts:190) 都校验翻译输出、生成应用标识、解析媒体引用、设置译文、来源、目标、结果模式及执行状态。此前“完成任务反复覆盖人工译文”的防护已存在，本轮不把旧问题重新报出；这里的问题是相同导入规则仍写两次，今后增加结果字段或改变归属规则容易漏改一处。建议先生成一个有类型的翻译结果导入数据，再通过同一个 store 操作应用，并把已应用标识与结果一起更新。历史恢复和正在跟踪的任务可以保留各自的发现逻辑，转录与翻译的整个同步 hook 也不必为追求复用而硬合并。

对“大文件是否属于上帝类”的判断如下。文件大小用于定位候选，最终判断仍取决于职责和状态所有权。

| 文件 | 行数 | 判断 |
| --- | ---: | --- |
| [task_schema_migrations.py](E:/Code/MediaFlow/backend/core/task_schema_migrations.py:796) | 870 | v0～v12 历史迁移集中，职责明确；可以按版本拆分，但不是运行时上帝类，也不应为减行数移除旧版本兼容。 |
| [task_payload_migration.py](E:/Code/MediaFlow/backend/core/task_payload_migration.py:673) | 692 | 旧任务请求与结果转换，属于兼容边界；没有据体量认定为优先问题。 |
| [textSplitter.ts](E:/Code/MediaFlow/frontend/src/utils/textSplitter.ts:672) | 690 | 文本拆分算法集中，内聚性较好；后端和前端已有共同合同及样例，暂不建议只为减行数拆散。 |
| [generatedApi.ts](E:/Code/MediaFlow/frontend/src/types/generatedApi.ts:1) | 618 | 生成的类型定义，不是上帝类。 |
| [audio_processor.py](E:/Code/MediaFlow/backend/utils/audio_processor.py:14) | 463 | 音频子系统的多用途静态工具集合，见 C04。 |
| [llm_translator.py](E:/Code/MediaFlow/backend/services/translator/llm_translator.py:45) | 458 | 翻译子系统职责偏重且有重复分支，见 C05。 |
| [task_manager.py](E:/Code/MediaFlow/backend/services/task_manager.py:26) | 400 | 最主要的剩余耦合中心，已有拆分但协作边界仍需收紧，见 C03。 |
| [EditorPage.tsx](E:/Code/MediaFlow/frontend/src/pages/EditorPage.tsx:1) | 366 | 直接依赖 23 个本地模块，主要组装页面和 hooks；依赖多本身不足以认定为上帝组件。 |
| [media_prober.py](E:/Code/MediaFlow/backend/services/video/media_prober.py:19) | 345 | 元数据、编码能力及黑场分析混放，见 C04。 |

现有架构中值得保留的部分包括：API 路由通过应用层调用业务；运行时有独立服务组装入口；合成已经分开滤镜、编码参数和进程执行；ASR 已分开引擎、模型管理和预热；前端有独立的任务合并、文件桥接与持久化模块；字幕拆分和渲染已有部分跨语言合同。扫描发现的高依赖数量，例如运行时 service_registry 引用多个实现、domain/index.ts 汇总多个导出，不直接列为问题，因为这些位置本来就承担组装或导出职责。

机械重复扫描对 Python 函数体做 AST 完全一致比较，对非生成源码做连续 12 个非空、非导入、非注释行的精确比较；没有发现跨文件的大块原样复制。Python 比较命中的一对实际是 ASRServiceProtocol 的两个协议声明，不算重复业务实现。这个结果不等于“没有重复”：C01、C04、C05、C07 属于语义相同但变量、分支或包装不同的实现，机械精确匹配本来就容易漏掉。

本轮实际完成的验证为：

| 检查 | 结果 |
| --- | --- |
| `scripts/verify/scan_god_classes.py --check` | 通过，现有 9 个文件预算均满足。 |
| `tests/test_architecture_boundaries.py`、`test_module_cycles.py`、`test_task_projection_boundary.py`、`test_container_isolation.py` | 9 项通过。 |
| `tests/services/test_media_prober.py`、`test_subtitle_writer.py`、`test_subtitle_split_contract.py` | 14 项通过。 |
| `frontend/src/__tests__/subtitleParser.test.ts`、`textSplitter.test.ts` | 22 项通过。 |
| 当前源码的字幕输出、解析探针 | 得到 C01、C02 所列差异，原始 JSON 已保存。 |
| 媒体探测受控故障探针 | 得到 C04 所列 0 / 12.5 秒差异，原始 JSON 已保存。 |

共 45 项既有测试通过。这些测试没有覆盖所有新探针的条件，所以不能把通过结果解释为上述差异不存在。现有文件预算只约束 9 个指定文件；循环依赖测试的 TypeScript 部分只扫描 `frontend/src`，不包含 Electron，而且导入图也看不到 C03 这种通过对象回调形成的运行时耦合。检查通过说明已有边界没有违反其当前规则，不能单独证明全项目高内聚、低耦合。

复现脚本和结果位于 [审计输出目录](E:/Code/MediaFlow/output/cohesion-audit-20261102)。[source-metrics.json](E:/Code/MediaFlow/output/cohesion-audit-20261102/source-metrics.json) 保存本轮 451 个源码文件的行数和 SHA256；[前端结果](E:/Code/MediaFlow/output/cohesion-audit-20261102/frontend-probe.json) 与 [后端结果](E:/Code/MediaFlow/output/cohesion-audit-20261102/backend-probe.json) 保存行为差异。探针没有连接外部模型，前端只对未调用的 IO 导入提供替身，后端媒体失败条件通过替身注入。

建议先统一字幕输出与解析规则，再处理媒体探测入口和任务状态所有权，最后合并翻译分支、结果导入并移出领域层的 UI 副作用。这是后续重构建议，本轮没有执行这些重构。
