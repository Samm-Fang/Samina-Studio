# Samina 重构实施记录

## 2026-11-07：P00 基线与回归样例

本次获得开始落实 plan.md 的授权。先建立独立分支和可重复基线，再迁移项目状态。
本记录不替代 plan.md 的产品要求，也不将准备工作计作 P01–P13 功能交付。

### 代码与环境

- 起始 HEAD：`f7e21eb1c7a13e8fd27387692c8fa2f48b069ce2`，包含已完成的耗材匹配优化；不退回计划最初的 `1308c06`。
- 分支：`Samm-Fang/feat/project-refactor-foundation`。开始时工作区干净。
- 当前目录是 Git worktree，Git 元数据指向 `D:/CodePrograms/Samina/.git/worktrees/material-color-optimization`。
- Python 实测为 3.12.13，使用已有 `.venv`；前端依赖已存在，没有安装或升级依赖。
- packageManager 固定 pnpm 10.33.2；系统 `pnpm --version` 返回 11.25.0。安装依赖前应使用锁定版本，本次没有重写锁文件。
- 前端锁文件 SHA-256：`C2F62A20892A5757F027B8C4B7D967422ABBE524CDF8CF9C6FBB2EF0DAC91D1D`。
- Electron 锁文件 SHA-256：`1C8DEBDBB0C13226FBC8389323B9B7FB9A9A0261221189D8170AEFE48C29A31B`。
- 启动以 `docs/runtime-support.md`、`docs/desktop-electron.md` 为准；本次未启动桌面应用。

### 已核实的迁移边界

| 要求 / 验收 | 当前事实与入口 | 后续工作 |
| --- | --- | --- |
| R02/R03/R04，A01/A02 | `converter/store.ts::handleFilesSelect` 加入第二张图时清空 imageFile、sessionId、预览和图层，进入 batchMode；已有 `converter-batch-store.test.ts` 检查共享批量参数 | P01 需要独立对象身份及旧单对象编辑适配，不能仅改列表 |
| R11/R12，A03/A05/A13 | `docs/context/editor/CONTEXT.md`、`tests/test_editor_project_unit.py`、`converter-store-editor-project.test.ts`：v5 的 asset.editor 已保存可编辑矩阵、历史及应用蒙版 | 复用现有编辑快照；operation_id、内容和选区版本仍由原会话协议管理 |
| R08，A09/A10 | 新增 `tests/test_svg_refactor_baseline.py` 直接调用真实原生 SVG 解析和打印分区 | 继续补网格、最终 3MF、切片与用户实际坏例；不以解析成功代替全链路 |
| R05/R09，A06/A12/A18 | `tests/test_converter_vector_export_unit.py` 覆盖尺寸、材料槽、底板与导出调用；`docs/3mf-metadata-export.md` 为写包边界入口 | P04/P10 接入统一 Z 计划和实际切片验证 |
| R07，A08 | plan.md 第 25 章和 `docs/material-matching-optimization-results.json` 已有颜色对比证据 | 保留原证据；两种产品匹配模式尚未实现，不重复声称该优化覆盖 P06 |

### 新样例与来源

`tests/fixtures/svg_regression/case_001_detail_contract.svg` 为本次原创合成几何，随仓库 AGPL-3.0-only 许可，无外部素材。
40×40 源视口包含：有真实孔洞的红色环、宽 0.02 源单位的绿条、0.1×0.1 蓝色小块，以及共边的黄/青方块。
测试目标宽度为 20、40、100 mm；分别检查原生工作域和 0.0001 mm 打印网格中的几何面积、颜色归属、孔洞空白及共享边界。
用解析矩形作独立期望，未用被测函数生成期望值，也未模拟 native 返回。

结果：三个尺寸均未复现细节丢失。这里的细节可被几何表示，不代表喷嘴可打印。
没有用户原始失败文件和生成参数，因此尚不能定位所报告缺陷的首次丢失阶段。
现有 WKT 坏例保持原状；新增 SVG 不冒充用户坏例。

样本清单：旧项目恢复由 `test_editor_project_unit.py` 在临时目录构建源图和快照；LUT 保留 `lut-preset/` 原文件；材料样本与历史来源沿用 plan.md 第 25 章；3MF 使用现有测试生成，不提交新的外部模型或校准档案。未完成 Lumina 版本兼容矩阵和目标切片器实测。

### 验证记录

```powershell
.venv/Scripts/python.exe -m pytest tests/test_svg_refactor_baseline.py tests/test_svg_coordinate_domain_unit.py tests/test_svg_short_arc_geometry_unit.py tests/test_vector_large_format_unit.py tests/test_converter_vector_export_unit.py -q --basetemp=.scratch/pytest-refactor-baseline-01
.venv/Scripts/python.exe -m pytest tests/test_editor_project_unit.py -q --basetemp=.scratch/pytest-refactor-editor-02
.venv/Scripts/python.exe scripts/run_vitest.py run src/__tests__/converter-batch-store.test.ts src/__tests__/converter-store-editor-project.test.ts --reporter=json --outputFile=../.scratch/refactor-frontend-baseline.json
```

- 几何/矢量导出相关：98 passed。
- 后端编辑项目：19 passed，1 条 Starlette/httpx 弃用警告。
- 前端批量/编辑恢复：JSON 报告确认 27 passed、0 failed，success=true。
- 首次几何运行因系统临时目录不可写产生 27 个 setup errors；指定独立工作区临时目录后通过。
- 受限环境中的前端测试退出 1 且无测试报告；正常子进程权限下重跑并核对 JSON 后通过。
- 首轮 smoke 和编辑项目测试长时间没有完成，已中止，不能计为通过；编辑项目重跑结果如上。
- 正常子进程权限下，以 `PYTHONUTF8=1` 和 `PYTEST_ADDOPTS=--basetemp=.scratch/pytest-refactor-smoke-02` 重跑 `scripts/run_smoke_tests.py`：后端 176 passed；脚本最终退出 1，原因是系统 pnpm 11 在 lint 前试图安装依赖，并因非交互目录替换检查中止。没有批准清理依赖目录，也没有修改锁文件。
- 对 smoke 脚本的同一组前端测试补充 `--reporter=json --outputFile=../.scratch/refactor-smoke-frontend.json`：190 passed、0 failed，success=true。
- 在 frontend 中直接运行已有 `node node_modules/eslint/bin/eslint.js .`：退出 0，0 errors、68 warnings，来自未修改的前端代码。分项检查通过不等于原 smoke 脚本退出成功。
- `git diff --check` 退出 0。本轮没有提交、推送、发布；改动保留在独立分支工作区。

### 当前交付边界与下一步

P00 新增的是实际可执行的基线，不改变产品 UI、API 或项目 schema。用户坏例、桌面人工流程及完整资产兼容清单仍未齐全。后续实施见下节。

## P01 / P02 基础：项目文档、对象命令和可携带资产

对应 R02/R03/R04/R12，A01/A02/A03/A05 的状态层；尚未达到完整用户流程验收。

### 已落地

- `frontend/src/project/types.ts`：项目、单盘、源资产、工作图、局部颜色约束、工具草稿、编辑快照引用和临时任务身份。原图颜色/目标色/配方引用不会合并成同一个字段。
- `document.ts`：原子导入、编辑、复制、移出盘、删除、单盘更新；独立稳定 ID，复制仅共享不可变资产引用。变换采用盘左下原点、对象中心锚点/旋转中心；复制偏移 5 mm，放不下进入待排。90° 旋转边界消除三角函数的浮点尾差。
- `store.ts`：Zustand vanilla 项目 store；不可变文档、项目历史、无变化不记历史、100 步/32 MiB 历史预算、对象级派生状态。任务核对 projectId/objectId/generation/taskId；删除、撤销、重开和新任务使旧结果失效。切换选择不影响任务归属，不同对象编辑不互相取消任务。失败保留旧派生物作对照但标记 failed。
- `importFiles.ts`：按 SHA-256 保存不可变 File 字节，解析完成后一次提交多对象；同名文件可共存，同内容仅去重资产。SVG 保留原文及非零 viewBox 原点。导入期间重开同一项目 ID 也拒绝旧导入结果。
- `archive.ts`：初版 `samina-project-archive` v1 JSON 包，嵌入原图/工作图/持久蒙版/编辑快照资产并检查 SHA-256、尺寸和缺失引用。先完整校验候选再交给调用方替换 live project，不携带临时 session、预览或任务。未知版本拒绝，保留对象字段和包内额外资产。

### 验证

新增 `frontend/src/__tests__/project-document.test.ts` 的 20 项行为测试：副本编辑隔离、待排/删除/恢复、原子失败与 no-op 历史、工作图与蒙版版本绑定、保存期间后续编辑、异步旧响应、真实文件字节往返及损坏包拒绝。

最终命令：

```powershell
.venv/Scripts/python.exe scripts/run_vitest.py run src/__tests__/project-document.test.ts src/__tests__/converter-store-editor-project.test.ts --reporter=json --outputFile=../.scratch/project-document-tests.json
# 以下在 frontend/ 下执行
node node_modules/typescript/bin/tsc -b --pretty false
node node_modules/eslint/bin/eslint.js src/project src/__tests__/project-document.test.ts
```

JSON 报告确认 37 passed、0 failed（新增 20 项与既有编辑快照 17 项），TypeScript 和专项 lint 均退出 0。首次新增测试发现 90° 旋转贴边误判，修复后复跑通过。`git diff --check` 无错误。

### 仍需落实，不应误报为已交付

新模块已有导入/保存服务和行为测试调用，但尚未接入 App 或替换旧 converter 的实际用户入口；当前产品多图导入仍为旧批处理。没有改后端协议，没有改变既有编辑回执。

下一步：通过 `prepareRecipeExport` 捕获已确认 editor checkpoint，拆分 converter recipe 的全盘/对象参数归属，接通对象切换适配及实际导入入口。切换失败必须保留原活动对象，unknown 回执阻止切换，不能仅复制 converter 全量临时状态或清空编辑。

存档目前只有文档与资产；项目历史、自动恢复、原子磁盘写入、旧 Lumina 迁移、全量参数适配尚未交付。编辑快照在新增存档测试中按不透明字节验证，真实快照内容校验仍依赖原有后端（本轮既有 17 项前端测试通过，P00 已运行 19 项后端项目测试）。初版 schema 不能视为稳定发布格式。

单盘边界以整数微米验证合法序列；未配置的空序列不能用于未来导出。尚未接通材料合法性、实际 Z 规划、几何导出或切片器，因此 P04/P10 未完成。

工作区延续同一主题分支，保留 P00 与本节改动；未提交、未推送。下一阶段无需用户确认即可继续，首次真实工作台流程可用后再通知用户体验验收。

## 2026-11-08：P01 / P02 用户入口、对象切换与恢复基础

本节更新上一节的阶段状态，保留早期记录作为实施历史。上文“尚未接入 App”“多图导入仍为旧批处理”“存档没有项目历史或自动恢复”描述的是接线前状态，已不代表当前代码。对应 R02/R03/R04/R12、A01/A02/A03/A05/A13 的部分行为；P01/P02/P12 整阶段仍未验收完成。

### 当前实际入口与行为

- `frontend/src/components/widget/BasicSettingsWidgetContent.tsx` 已挂载 `project/ProjectObjectsPanel.tsx`，与 `BasicSettings` 一起提供项目对象列表、切换、复制、待排/上盘、删除、项目撤销/重做、保存、打开与本地恢复入口。这是旧界面上的过渡控件，不能作为 P03 最终桌面布局交付。
- `BasicSettings.tsx` 的图片选择入口和 `hooks/useConverterDropRouting.tsx` 的图片拖入已调用 `project/workspace.ts::importProjectImages`。多张图片成为独立项目对象；追加导入保留已有对象，不再经旧批处理入口共享对象尺寸。模型拖入仍走原模型贴图流程。
- `converterSettings.ts` 将已有 recipe 参数拆分为单盘共享参数和对象参数，再投影到原转换服务；对象尺寸、描边、工作图、编辑快照和对象参数各自保存。`converterPort.ts` 复用 `prepareRecipeExport` 的已确认编辑检查点与现有 recipe 恢复逻辑，没有复制临时 session 身份。
- 本轮补齐 `converterPort.ts` 的设置恢复：`prepare` 根据项目 `build_plate_id`、设备 profile 和 registry 预检机器/打印板关系，加载前拒绝缺失或不匹配项；`load` 恢复打印机、切片器、喷嘴、设备 profile、打印板、自定义模板、SVG 像素密度、材料色差容差及底层修改器/擦料塔自动摆放两个开关。可能触发后端同步的模板设置放在其他设置之后，避免提前同步半份导入值。
- `editorBridge.ts` 在切换前捕获当前对象，在异步资产处理后核对编辑及项目版本；先准备目标和回滚内容，加载成功后才变更活动对象。回执屏障拒绝、准备失败或加载失败时保留原编辑与选择；切换串行执行，旧项目响应不能写入新项目。
- `workspace.ts` 串联导入、对象命令、切换、保存、打开和恢复。删除最后一个对象后可通过项目撤销恢复；保存前 flush 当前编辑，打开损坏包或取消替换不会丢掉当前编辑。
- `importFiles.ts::readImageDimensions` 补回 RAW/HEIC/HEIF 的后端解码尺寸路径，复用现有 `RAW_EXTENSIONS_CONVERTER` 和 `uploadImagePreview`；仅取有限且为正的宽高，source/working 仍保存原始 File 字节，不以预览 PNG 替换素材。普通浏览器解码增加 30 秒超时，并在成功、失败、超时和同步抛错后释放 Blob URL；SVG 原文和非零 viewBox 契约不变。

### 保存与本地恢复

- `archive.ts` 的 v1 包现在同时保存当前文档、`past/future` 项目历史及这些历史引用的资产。删除对象的原图/工作图/编辑快照仍可被保存并在重开后撤销恢复。旧 v1 包缺少 `history` 时按空历史读取；这不代表已完成 Lumina 格式迁移。
- 打开时在独立候选中校验当前与历史文档、所属项目、历史预算、资产引用、字节长度与 SHA-256，完成后再替换当前项目。临时预览、session 和异步任务不作为持久资产。
- `store.ts` 的有界历史字节统计计入 JSON 数组括号与逗号，与存档历史校验采用的实际序列化字节预算保持一致。
- `recovery.ts` 使用独立 IndexedDB `samina-project-recovery`，在同一事务内轮换 `latest` 与 `previous` 完整检查点；事务失败不会覆盖两个成功检查点。显式保存文件与 IndexedDB 恢复是不同机制，目前不能据此声称已实现原子磁盘写入。
- 启动恢复先验证最新检查点，损坏时尝试上一份有效检查点；损坏记录保留，恢复失败或取消不清除候选。恢复候选待用户处理时暂停覆盖，只有显式放弃恢复才清空记录。恢复包同样包含历史及其资产。

### 本轮验证证据

以下为本轮实际执行的结果；文档更新读取下列 JSON 并核对测试文件及统计，前两项沿用前一轮回归 agent 的运行证据，没有把文档核对记为重新运行测试。

- `.scratch/project-ui-tests-agent.json`：`success=true`，117 passed、0 failed，七个文件为 `project-document.test.ts`、`project-editor-bridge.test.ts`、`project-workspace.test.ts`、`project-recovery.test.ts`、`converter-drop-routing.test.tsx`、`UnifiedUploader.test.tsx`、`BasicSettings.test.tsx`。
- `.scratch/project-recovery-checks-agent.json`：`success=true`，10 passed、0 failed，覆盖 `project-recovery.test.ts` 和 `project-workspace.test.ts`。这是上面专项覆盖的复核，不与 117 项相加计算独立覆盖数。
- 同轮 TypeScript 构建检查和相关文件 ESLint 均退出 0。未将这些专项检查等同于全量 smoke、完整回归或产品验收。
- 本轮设置恢复专项 `.scratch/settings-restore-regression.json`：`success=true`，`project-workspace.test.ts` 11 passed、0 failed，包括真实 workspace 的项目 A → 项目 B → 重开 A 设置往返与 registry 三种失败。主 agent 在 UI 接线前运行 TypeScript 检查及 `converterPort.ts`/`store.ts` ESLint，均退出 0；不将该时点的检查外推为后续 UI 检查结果。
- RAW/HEIC 与浏览器尺寸专项实际执行 `.venv/Scripts/python.exe scripts/run_vitest.py run src/__tests__/project-import-dimensions.test.ts src/__tests__/project-document.test.ts --reporter=json --outputFile=../.scratch/project-import-dimensions-agent.json`：正常子进程权限下退出 0，JSON 为 `success=true`、43 passed、0 failed（新尺寸测试 23 项，既有项目文档 20 项）。首轮因受限临时目录文件替换 `EPERM` 未进入测试，不能计为通过；放开子进程权限后重跑并核对报告得到上述结果。尺寸测试覆盖后端返回宽高的校验、解码错误、原始 RAW 字节保留、浏览器超时/清理及 SVG viewBox；后端接口在该前端测试中被模拟，未据此声称可选 RAW/HEIC 解码器已做实文件端到端验收。
- 尺寸修复最后一轮 `node node_modules/typescript/bin/tsc -b --pretty false` 与针对 `importFiles.ts`、`project-import-dimensions.test.ts` 的 ESLint 均退出 0；这两项在 `frontend/` 执行。各报告包含重叠测试，不相加作为独立覆盖总数。
- 本轮核心汇总复跑 `.venv/Scripts/python.exe scripts/run_vitest.py run src/__tests__/project-document.test.ts src/__tests__/project-editor-bridge.test.ts src/__tests__/project-workspace.test.ts src/__tests__/project-recovery.test.ts src/__tests__/project-import-dimensions.test.ts --reporter=json --outputFile=../.scratch/project-core-current.json`，退出 0。已核对 JSON：`success=true`、65 passed、0 failed；五文件分别为项目文档 20、编辑桥 8、workspace 11、恢复 3、尺寸导入 23 项。此次覆盖当前设置恢复、历史预算统计及 RAW/HEIC 尺寸修复；UI 布局验证另行记录，未重复运行前轮旧 UI 专项。
- 浏览器人工链路：导入 SVG → 复制对象 → 副本宽度改为 90 mm → 切回原对象仍为 60 mm → 再切副本仍为 90 mm → 移至待排 → 删除 → 项目撤销恢复，宽度仍为 90 mm；该轮未观察到 console errors。截图：`.scratch/object-ui-validation.png`。本次文档更新核实了截图文件存在，未重新执行此人工链路。

### 原型、限制与下一步

Samm 已认可的前端参考文件为 `C:/Users/Samm Fang/.codex/visualizations/2026/11/05/01a1ac28-ea27-7942-891e-61a4883e59fd/samina-studio-overview.html`。P03 已开始参照该文件接入外壳，继续逐项核查导航、三栏、独立图像编辑、堆叠/预览分离、内部滚动、深浅主题和底纹；2026-11-08 的创意中心下拉进入功能定制页、模型贴图独立板块要求继续优先，原型旧左下创作工具区已废止。外壳进展见下节。

当前仍由旧转换服务生成活动单对象，尚无多对象统一 Z 计划、整盘布局生成或单盘 3MF 导出；没有进行目标切片器或实体打印验收。P03 外壳最终布局验收、独立图像编辑完整能力、模型贴图项目持久化、Lumina 兼容矩阵、全量资产/历史预算和真实中断/磁盘失败恢复仍需后续阶段落实。当前 100 步/32 MiB 为项目文档历史预算，不能当作计划中 256 MiB 历史资产预算已经交付。初版 schema 仍不是稳定发布承诺。

工作区延续 `Samm-Fang/feat/project-refactor-foundation`，已有改动与未跟踪文件保留；本次文档更新没有提交、推送或发布。

## 2026-11-08：P03 三栏外壳接入，浏览器核查进行中

### 已接入的界面与复用边界

- 新增 `frontend/src/studio/StudioWorkspacePage.tsx`、`ProjectToolbar.tsx`、`ProjectObjectList.tsx`、`ObjectInspector.tsx` 和 `studio.css`。`App.tsx` 的转换 core/color 入口使用新外壳，advanced 入口继续使用旧 `WidgetWorkspace` 作为兼容路径。新外壳提供项目工具栏、左侧对象/待排列表、中部现有预览、右侧属性检查与底部状态栏。
- `BasicSettings` 仍只挂载一个实例，通过 slots/portal 将导入、材料来源和对象参数放到对应栏位，复用其既有初始化、参数控件和业务逻辑。`ActionBar` 的生成输出通过 portal 放在右栏固定底部，保存调用真实项目服务；没有添加另一套转换状态。
- 右侧目前为对象、描边、高级、预览四个页签，复用已有设置与预览能力；完整五页签以及独立堆叠语义尚未实现。三栏 CSS 已设置受限高度、区域内滚动与深浅配色，但浏览器中的尺寸、溢出与主题表现还在核查。
- `frontend/public/samina-workspace-watermark.webp` 从已认可原型的 `sm-watermark` 内嵌 WebP 原样提取，作为画布装饰加载，不参与作品或生成输入。文档更新时实际比对两侧 SHA-256，一致为 `38BC69E6FA0161501D714CF65C4B1B325C09C903C2874E02D8628C4B2D0FF683`。

### 已有静态与回归证据

- `.scratch/studio-shell-existing-tests.json` 已读取核对：`success=true`、67 passed、0 failed；`BasicSettings.test.tsx` 55 项、`converter-drop-routing.test.tsx` 11 项、`action-bar-preview-output.test.tsx` 1 项。这覆盖既有控件与路由行为，不代替新外壳浏览器布局核查。
- UI 实施 agent 报告已执行 TypeScript 检查与定向 ESLint，均退出 0。本次文档更新未将该报告记为自行重跑；浏览器结果待实际核对后追加，当前没有最终视觉验收结论。

### 明确保留的未完成项

多对象 Layout、自动排版、统一全盘生成/整盘导出、完整五页签，以及独立图像编辑页、创意中心下拉对应的功能定制页、独立模型贴图页仍未完成。当前主导航和路由不能视为 P03 全范围交付；P04/P05/P09/P10/P11/P12 的功能门槛也不因外壳接入而满足。

核心层还需补两处兼容边界：空对象项目打开时目前只清理编辑器，尚未恢复该盘设置；非空项目若携带 `build_plate_id`，当前要求 registry 可解析其设备 profile、机器和打印板后才能打开。未来未解析预设的可编辑状态及导出诊断应依 P12 统一处理，不能把当前拒绝打开机制记作完整预设兼容能力。


### 2026-11-08：空项目参数恢复补齐

- 将配方的参数映射与图片资产解码分开；旧 `restoreConverterRecipe` 仍要求真实主资产，新增无资产参数恢复入口供空项目使用，不制造占位图片。
- 打开空项目时先验证设备依赖，再恢复全盘设备、材料来源、底板参数并清空编辑器。异步准备期间检查当前编辑器及设置是否变化；失败不发布目标项目。
- 新增真实工作区回归：空项目保存 A → 当前设置 B → 打开 A → 首次导入 SVG，验证参数不被 B 覆盖。此前记录的“空对象项目不恢复设置”缺口已修复；缺少设备 registry 仍会拒绝打开，未解析预设的诊断策略继续由后续持久化工作统一。
- 实际验证：`.scratch/empty-project-restoration.json` 12/12；扩大至旧配方导入、编辑资产、高度图、往返属性测试、项目切换共八文件，`.scratch/project-parameter-restore-regression.json` 122/122，`success=true`。TypeScript、相关 ESLint、`git diff --check` 均退出 0。
- 浏览器证据边界：Sol 已观察 1032×650 三栏无页面溢出、左右独立滚动、原对象 72 mm / 副本 48 mm 切换保持独立，前端 console 无 error。小窗口按钮修正及“高级设置”标签修正已落盘并通过静态检查，但浏览器 agent 随后触及额度限制，尚未完成修正后复查、删除撤销与刷新恢复全链路；不能据此标记最终视觉验收。
- 后续新建 GPT-6.1 Sol 子 agent 使用 high 推理强度（按 Samm 最新要求），不再使用 ultra。主 agent 继续负责架构与核心代码。

## 2026-11-08：P04 Layout 核心与真实 workspace 专项验证

对应 R02/R04、A01/A02/A03 的对象变换及排版子范围；本节仅记录核心状态层与真实转换器适配器的验证，不代表 P04 或整个重构验收完成。

### 当前核心行为

- `project/layout.ts::transformCommand(object, patch)` 使用对象内部完整精度的宽高比解析尺寸编辑；锁定时单边改动同步另一边，拒绝同时提交不同比例的宽高，解除锁定后可独立修改。`workspace.transformObject(id, patch, expected?)` 先 flush 已确认编辑，再核对可选的原变换，拒绝陈旧手势覆盖新尺寸或新布局。活动对象尺寸变更经真实 `loadDocument` 同步转换器，后续 flush 与切换不会回写旧宽高；位置和旋转只修改项目文档。
- `document.ts::objectBounds` 与 `fitsPlate` 共用旋转及描边包围盒；整圈角度归一化，避免正交旋转贴边的浮点尾差。`layout.ts::inspectLayout` 返回盘外对象 ID 与相交包围盒 ID 对，忽略待排对象，边缘恰好接触不计相交。这是保守边界警示，不能宣称已计算真实轮廓交集。
- `layout.ts::arrangeCommand(document, gapMm)` 保守排列盘上对象的旋转描边包围盒，保留原尺寸和旋转，待排对象不参与；`workspace.arrange({ gapMm })` 将成功结果提交为一个项目历史步骤。无效间距或放不下时返回错误并保留原布局，不发布已尝试的部分摆放。
- `workspace.deselect()` 先保存当前确认编辑，再清空活动编辑器及选择，项目对象仍保留；重新激活可恢复原始 SVG 字节和精确尺寸，无变化不增加历史。

### 实际执行与结果

新增 `project-layout.test.ts` 25 项，以及 `project-workspace.test.ts` 中 8 项真实 workspace 回归；后者复用生产转换器 adapter，不以模拟 workspace 方法代替尺寸加载、flush、undo/redo 或选择恢复。测试仍在 Vitest 环境运行，不能代替桌面手势和视觉核查。

```powershell
.venv/Scripts/python.exe scripts/run_vitest.py run src/__tests__/project-layout.test.ts src/__tests__/project-workspace.test.ts src/__tests__/project-document.test.ts src/__tests__/project-editor-bridge.test.ts src/__tests__/project-import-dimensions.test.ts src/__tests__/project-recovery.test.ts --reporter=json --outputFile=../.scratch/layout-core-tests.json
# 以下在 frontend/ 下执行
node node_modules/typescript/bin/tsc -b --pretty false
node node_modules/eslint/bin/eslint.js src/__tests__/project-layout.test.ts src/__tests__/project-workspace.test.ts src/project/layout.ts src/project/workspace.ts src/project/document.ts
```

- 包装器退出 0，独立 JSON 已实际读取：`success=true`、99 passed、0 failed；六文件分别为项目文档 20、编辑桥 8、尺寸导入 23、Layout 25、恢复 3、workspace 20 项。这些包含既有重叠测试，不与前节统计相加。
- 覆盖非整数宽高比往返、解除/重新锁定、错误值原子拒绝、精确尺寸同步及再次 flush、对象独立、位置/旋转撤销重做、陈旧手势在 flush 后拒绝、旋转描边间距、待排排除、空间不足整盘原状态、单步历史、取消选择恢复、正负角及多整圈贴边、保守相交警示。
- TypeScript 构建检查退出 0；上述五个核心/测试文件 ESLint 退出 0；测试文件 `git diff --check` 无错误。最初 `pnpm exec` 两条检查因当前 pnpm 11 的自动依赖检查触发受限 store 软链接 `EPERM` 而未进入检查；随后直接调用项目已安装工具得到上述结果，没有安装或升级依赖。

### 未完成边界

本轮未执行最终 Layout 浏览器手势/视觉验收，相关 UI 仍由后续独立核查补证。没有验证真实 SVG 轮廓碰撞、生成几何或切片器坐标一致性；统一材料合法性、全盘 Z 计划、整盘生成及单盘 3MF 导出尚未实现，因此不勾选 P04 整阶段。没有提交、推送或发布。


### 2026-11-08：Layout 浏览器记录与阶段提交

- 已读取 `.scratch/layout-ui-interaction.json`：`success=true`，八组检查涵盖真实 SVG 导入/复制、数值尺寸坐标旋转、比例锁与 Escape、pointermove 仅草稿及 pointerup 一条历史、旋转对象中心缩放、待排删除/撤销、显式排版保留待排、越界不改坐标、视图往返、真实保存下载及刷新恢复。报告 `errors=[]`。
- 1032×650 下文档尺寸仍为 1032×650；左右栏分别独立 `overflow:auto`。截图和独立 Edge 操作由 GPT-6.1 Sol high 完成。后续补充位图混排、旋转柄、背景取消选择、无输入焦点检查时 agent 触及额度限制，这些补充浏览器项目仍未验收；核心测试不替代该浏览器证据。
- 当前阶段提交前实际合并回归：11 个文件、238/238，报告 `.scratch/project-milestone-commit.json` 为 `success=true`；TypeScript、project/studio 及受影响入口 ESLint、`git diff --check` 退出 0。没有整盘 3MF/切片器/实物打印证据。
- 按 Samm 的要求改为可验证阶段节点定期本地提交。本次分为 SVG 基线、项目核心、桌面工作台及 Layout 接入；后续模型贴图独立状态与请求快照重构继续单独提交，不把上述阶段提交等同于 plan 全部完成。

## 2026-11-08：独立模型贴图前置——显式请求参数与快照隔离

本阶段为独立模型贴图 document/runtime 及 adapter 解除现有转换参数构造器对全局状态的依赖，尚未实现独立模型贴图页面。

- `stores/converter/sources.ts` 不再运行时读取 `useSettingsStore`；`buildMaterialSourceParams(state, settings)` 与 `buildConversionSourceParams(state, settings)` 强制接收显式设置，包含缓存网格开关、网格分辨率和材料色差容差。`selected_materials` 复制输入数组，构造完成后的请求不随原文档材料数组变化。
- `requests.ts` 的 preview/generate 参数构造输入收窄为 `ConversionRequestState` 和 `ConversionRequestSettings`，由已有纯函数需要的字段组成；`nativeMaterialSelection.ts` 的设备作用域设置同样收窄为明确的四字段。构造器无需读取完整 converter store，保留旧参数语义。
- `generationActions.ts` 的生成参数、source 参数及请求身份使用同一份捕获的设置；迟到响应检查使用当前设置重新计算 source。`store.ts` 的预览 source 与 preview 参数也使用同一 `previewSettings`，避免一次请求混入两份设置。现有涂层调用按新签名传入显式设置。

### 实际验证

新增独立 `frontend/src/stores/__tests__/converter-source-snapshots.test.ts` 11 项：显式 A 设置在全局 B 设置下仍生成 A 请求；preview/generate 构造后修改全局设置、原设置对象及材料数组不污染已建请求；两份独立请求的材料数组不共享；网格开关、64/2048 分辨率和 0/5 容差边界；动态层数上限、底色索引和材料顺序；legacy 单/多 LUT 及 native 有/无预测模型的原始参数语义。

```powershell
.venv/Scripts/python.exe scripts/run_vitest.py run src/stores/__tests__/converter-source-snapshots.test.ts src/stores/__tests__/converter-native-source.test.ts src/__tests__/converter-store-dynamic-material-transport.test.ts src/__tests__/converter-store-dynamic-material-layer-count.test.ts src/__tests__/converter-store-generate-revision-sync.test.ts src/__tests__/coating-settings.test.tsx --reporter=json --outputFile=../.scratch/converter-source-snapshots-tests.json
# 以下在 frontend/ 下执行
node node_modules/typescript/bin/tsc -b --pretty false
node node_modules/eslint/bin/eslint.js src/stores/__tests__/converter-source-snapshots.test.ts src/stores/converter/sources.ts src/stores/converter/generationActions.ts src/stores/converter/store.ts
node node_modules/eslint/bin/eslint.js src/stores/converter/requests.ts src/stores/converter/nativeMaterialSelection.ts
```

包装器退出 0，已实际核对独立 JSON 为 `success=true`、132 passed、0 failed；六文件分别为新快照 11、native source 90、动态层数 10、动态结果传输 10、生成版本同步 8、涂层 3 项。TypeScript 与上述两次定向 ESLint 均退出 0；新增测试文件 diff 检查无错误。此处未运行全量 smoke 或后端测试，不将这些结果计为独立模型贴图端到端验收。

### 后续 adapter 的必要契约与未完成边界

只读盘点确认已有覆面生成必须经过“原模型 upload → select 写入 canonical 选面缓存 → 原始图案及 surface 配置 preview → canonical session → generate”。保存的 `model_file_id`、`selection_id`、预览 session 和 URL 不能替代原始模型/图案资产；重开需重新上传及选择，不直接信任旧 footprint JSON 作为后端几何权威。U/V、原图与已烘焙表面预览、图案摆放与模型姿态的含义继续遵循 `docs/context/model-surface/CONTEXT.md`。

本次没有修改覆面 API、后端生成或文件生命周期，没有交付独立 document/runtime、独立 Canvas、模型贴图保存恢复或其浏览器验证。既有最终下载独立于源 session 的 TTL 契约须在后续 adapter 中保留；这轮未新增该路径的下载实测。P03/P11/P12 及 plan 全范围继续保持未完成，阶段提交由主 agent 统一执行。


## 2026-11-09：独立模型贴图文档与运行状态

### 核心落地

- 项目增加可选 `modelTexture` 文档分支与一次性 `set-model-texture` 命令。保存原模型/图案的内容寻址资产、真实图案尺寸、选面依据与面集合、摆放、模型姿态、相机镜头、转换快照及草稿；旧无该分支的项目仍可读。
- 模型贴图使用自己的运行状态和可注入 upload/select API，不读写活动 converter。原模型、图案及历史引用进入现有项目 archive；缺资产、尺寸不符或不完整模型分支在替换当前项目之前失败。
- 重开必须重新 upload/select 建立 canonical 选择，并核对面集合；保留原有摆放/姿态，不将旧后端 ID 当成保存内容。项目身份、epoch、模型编辑快照与请求序号共同阻止迟到返回（包括同一 File 重复上传）。
- 普通相机导航不使 canonical 模型请求失效；显式新选面重置摆放并清除旧观察视角。相机目前在项目历史内按交互结束提交，独立 ViewState/完整视图恢复仍待最终界面验收。
- 模型变更接入项目自动恢复；打开其他项目时，未保存且没有二维对象的纯模型项目同样受到取消保护。

### 实际验证及边界

`.scratch/model-texture-core.json` 已实读 `success=true`，四文件 63/63（模型文档/运行状态、项目文档、真实工作区、恢复）。包含二维状态隔离、同 File 迟到上传、选面竞争/项目替换、canonical 恢复与归属拒绝、历史资产归档、非法变换原子拒绝、相机不取消恢复、取消替换保留纯模型项目。相关 ESLint 在 frontend 工作目录退出 0；一次从仓库根目录误跑 ESLint 因找不到配置失败，未计为通过。初次测试的旧 throw 断言及旧相机字段已按最新明确返回错误状态接口同步，保留真实数据不变的断言。

页面和 selector 相机桥接由 Sol high 子 agent 实施，独立模型页的实际浏览器链路尚未验收。独立 preview/generate adapter、配置面板及源 session 关闭后的下载实测仍未交付，不能据此宣称 R19 或整个 plan 完成。核心与页面按可验证边界分开提交。

## 2026-11-09：独立模型贴图页面与文件入口

- 主导航新增「模型贴图」。模型页以项目的 `modelTexture` 分支驱动独立画布、资产与表面列表、贴图与姿态面板。沿用现有选面、U/V 贴图和相机控件；设备床从项目的毫米尺寸绘制。项目工具栏支持打开、撤销及重做，底部提供保存。切换板块保留模型画布，隐藏期间暂停渲染。
- STL/OBJ 拖入图像转换工作台时进入模型页；混合拖放使用首个模型及首张图案。二维对象仍由单独的图像导入处理。旧创意中心 Widget 不再提供模型贴图面板。
- 已保存的相机在模型加载与选面聚焦之后恢复，镜头操作结束才记录观察视角。已有选面恢复保留模型姿态。模型页读取原始图案作为工作图预览。

本轮实际验证：

- `scripts/run_vitest.py` 跑 App 导航、布局、拖放、旧 Widget 布局恢复及现有模型 selector 等六个文件，退出 0。`.scratch/model-texture-ui-tests.json` 已核对 `success=true`、193 passed、0 failed；其中 selector 143 项，包括保存相机在已有选面聚焦后恢复且后续姿态编辑不重套镜头。TypeScript 构建检查、定向 ESLint 的错误检查及 `git diff --check` 均退出 0。
- 独立 Edge 使用实际 STL 和 SVG 通过导航与混拖导入、真实后端选面、修改贴图偏移和缩放、调整模型姿态、滚轮保存相机、切页保留画布、下载及重开项目。模型贴图不改变原二维对象。重开后的上传和选面各成功重建一次，共四个模型 API 响应为 200；归档核对含两个原始资产及保存的选面、摆放、姿态和相机。1032×650 页面无整体溢出，两侧各自滚动。证据 `.scratch/model-texture-browser.json`，报告未记录页面或控制台错误。

当前模型页提供工作图贴图预览。独立配色预览和 3MF 生成尚未接入界面，未验证切片、实物打印或关闭源 session 后下载。模型画布沿用连续拖动回调，拖动过程可能产生多条历史记录，仍需改为一次性提交。A19/P11 继续标记部分完成。

## 2026-11-10：模型贴图独立预览与生成核心

- 新增模型专用请求适配器，从项目内保存的 conversion、原始模型/图案、重建的 canonical 表面及显式材料目录构造 preview/generate 快照，不读取活动二维对象。材料目录缺失或被回退、无法恢复的区域配方/自由色，以及覆面不支持的几何组合明确拒绝。缓存网格选择关闭，SVG 密度和材料容差采用配置中的值（旧配置缺失时使用现有默认常量），预览采用浅色及非平滑模式；这些预览偏好尚未提供模型页选项。
- 将配方投影返回值保留为具体字段类型，收窄公共请求辅助函数的输入，不再通过整个 ConverterState 拼接模型参数。
- 模型运行状态独立保存预览与生成结果。生成必须使用本模型最新预览的 session 和同一请求快照。编辑或重开项目清除旧结果，相机导航不清除；迟到预览被关闭，迟到生成不发布。正在生成的源 session 延迟到生成结束后清理，最终下载继续沿用后端独立生命周期。

实际验证：七文件前端回归 `.scratch/model-texture-conversion.json` 已核对 `success=true`、126 passed、0 failed。覆盖模型请求隔离、原始图案、材料顺序/底色、缺少预览拒绝生成、目录回退拒绝、乱序结果、编辑/相机/销毁时的会话行为，以及配方导入/往返、项目工作区、现有会话清理。TypeScript 和修改文件 ESLint 均退出 0。初轮两条旧运行状态全等断言因新增字段失败，补全空 preview/generated 预期后通过。

后端 `tests/test_converter_generate_unit.py -k generated_download_survives_source_session_close`：1 passed、248 deselected，实际关闭源会话后 GET 下载并核对文件字节。首次受限进程卡在 asyncio socketpair 初始化；确认超时栈及本次进程后终止，用正常进程权限重跑通过。该测试使用受控生成 worker 输出，不能证明模型布尔生成或切片正确性。

本阶段仅完成核心接口。模型页配置编辑、配色预览展示、生成按钮、独立会话续租及实际模型生成/下载浏览器链路仍待接线与验证；连续拖动一次历史、切片和实物验收也未完成。A19/P11 与完整计划保持未完成。

## 2026-11-10：模型配置初始化、导出预检与续租归属

- 增加纯函数 `createModelTextureConversion`，由用户显式复制项目材料/设备到独立模型配置，深拷贝材料数组和原生耗材映射，使用模型专用单面实心几何默认值。后续模型配置修改不反写二维对象或全局设备设置。
- 模型生成前通过同一预览 session 和参数快照检查原生耗材/打印板。未满足条件时不启动生成，保留 `exportSelection`；模型专用 `setExportSelection` 写入自己的设备配置并使旧预览失效。实际生成再次返回原生耗材 422 时同样保留可操作选择数据。错误使用现有可读 API 错误处理。
- 手动重新解析成功后撤销旧预览和生成参数，新的 canonical 模型标识只能建立新的预览。生成或预检途中编辑模型不发布旧结果，也不提前清理正在使用的源会话。
- `useSessionLease` 增加第四参数 `manageCleanup`，默认保持原行为；模型页将传入 false，仅续租。源会话清理由模型核心负责；页面卸载不发送抢先清理 beacon，浏览器退出后的残余会话由后端 TTL 清理。

实际验证：五文件 `.scratch/model-texture-config.json` 实读 `success=true`，115 passed、0 failed；覆盖独立配置、设备/材料隔离、预检拒绝/迟到结果、生成 422、重新解析撤销旧预览及 StrictMode 下续租、切换、卸载不关闭 owner-managed 会话。TypeScript 与核心修改文件 ESLint 退出 0，diff 检查无错误。首次租约参数补丁落在同名参数的内部函数，导致租约测试失败；已移到正确 hook 签名并重跑全部上述用例通过。期间 UI 在建文件的两处材料目录类型错误也已由 UI 子 agent 修复后通过全树类型检查。

页面配置/输出接线由 Sol high 子 agent 继续实施，尚未把本节计为模型端到端生成或 A19 全部验收。上一节后端下载专项的证据仍适用；本阶段未改后端下载生命周期。

## 2026-11-11：显式合包变换的擦料塔边界

整盘导出入口调查发现，既有合包器在显式 `build_transforms` 路径中仅把源 bbox 加 XY 平移，未计旋转、缩放和 Z 变换。最终包的几何已应用完整变换，塔规划却可能使用旧的尺寸。现将源三维包围盒的八角点应用同一个 3MF 行向量变换，复用所得 XYZ 边界计算整组占地与高度跨度，并用于既有 XY 摘要。非 12 项、非有限变换及溢出的边界以 `MergedWriteError` 拒绝。

专项旧代码实跑 8 failed、1 passed，修复后 9/9 passed。包含 90°旋转、倾斜/非等比缩放、多对象 Z 平移、非法变换和默认 bbox-min 放置回归；真实 `write_puzzle` 输出经重新读取 build transform 后，最终几何范围与 `lumina_wipe_tower_placement.json` 一致。Python 编译与 diff 检查通过。

扩展四文件回归实跑 119 passed、1 failed（120 项）。其中合包 integration/properties 与拼图共 43 项全部通过；擦料塔 77 项中 76 通过。唯一失败为 FlashStudio/Guider 3 Ultra 的 PLA 与 Textured PEI Plate 兼容性检查，在进入合包变换前由原生元数据层拒绝。同一环境把 HEAD 旧合包模块装载到独立 Python 进程后，精确节点同样失败。该对照保留本机依赖与配置，只换回本次修改前的模块，不能当作历史完整环境复现。四文件整体仍记录失败。

本批保留现有显式拼图路径的整体平移策略；全盘 Layout 后续需要专用的保位置入口。统一物理 Z、材料版本/配方映射和项目快照导出 API 尚未接通，P04/P10 继续未完成。

## 2026-11-11：模型页配置、配色预览、导出选择与真实生成下载

- 右栏增加「配色与导出」。用户显式复制项目耗材与设备快照后，模型自己的配置支持经典 LUT、耗材档案选择及背板材料、层高/层数、建模模式、量化和厚度。目录通过 API 读取，配置写入模型分支。当前设备型号通过复制项目快照选择，尚无完整独立型号选择器。
- 预览将后端已铺好的 surface-uv 图交给现有 selector，左侧保留原始工作图缩略图。摆放或配置改变后，旧配色预览失效并返回工作图。生成使用当前模型预览。新增主动打开的原生耗材/打印板选择，以及预检失败时的选择入口。应用变更需重新预览，取消保留已有预览。
- 保存、预览、生成、下载及导出选材入口固定在右栏底部。模型使用自己的 preview session 续租，第四参数为 false，清理归属模型核心。左栏常驻「重新解析模型」，支持后端 canonical 标识过期后的手动重建。

### 实际验证

四文件 UI 与既有导航/拖放/selector 回归通过项目包装器执行，独立报告 `.scratch/model-texture-output-ui.json` 已实读 `success=true`、171 passed、0 failed。其中新增 UI 六项覆盖显式配置初始化、独立 LUT 修改及旧预设映射清除、输出门控、模型下载 URL 与隐藏页面菜单状态、下载失败反馈、原生预设与打印板兼容选择。最终 TypeScript 构建检查、上述 UI 与测试文件 ESLint、`git diff --check` 均退出 0。

独立 Edge 在 1032×650 下使用真实 STL 长方体及 SVG 图案，显式复制项目设备并为模型单独选择 `BIQU - 必趣&PLAGO&2色BW`。真实后端 upload/select、preview、export-materials 和 generate 返回成功。主动选择白/黑两项原生预设，均为 `Bambu PLA Basic @BBL H2D`，打印板为 `textured-pei-plate`；应用后重新预览，再次打开并取消仍保留同一预览 session。原二维对象及项目 LUT 保持原值。

生成后使用可见下载按钮保存 `.scratch/model-texture-generated.3mf`，大小 307749 字节。修改贴图偏移使源 session 关闭，关闭 API 返回 200，随后 GET 同一产物返回 200 且全部字节一致。ZIP 自检无错误，18 个条目、两份模型 XML 均可解析。证据为 `.scratch/model-texture-output-browser.json` 的六组检查与 `.scratch/model-texture-output-1032.png`，页面和控制台错误列表为空。此前一次运行在前端服务未启动时失败，另一次因测试使用隐式 label 的精确定位超时，修正环境和定位后得到本节结果。

### 颜色与验收边界

样例 API 预览 PNG 实际呈蓝色。补录的 `.scratch/model-texture-palette-probe.json` 显示目标色到预测匹配色为 `#e58f40 → #87a7d2`、`#218a8f → #5676a2`、`#5235a2 → #506d9a`，与 PNG 像素吻合。生成文件的材料显示色则为 `#F5F5F5`、`#FFFFFF`、`#000000`，三项类型均为 PLA，厂商均为 Bambu Lab。两色 LUT 样例出现第三个材料槽，底模材料归属仍需核查。此处分别记录预测匹配色和材料显示色，未据此验证配色或实物打印正确。

本轮浏览器使用经典 LUT，耗材档案的模型生成仍需独立实测。连续拖动的一次性历史、完整型号独立选择、目标切片器及实体打印继续作为后续工作，A19/P11 保持部分完成。实际生成与源会话关闭后下载验证已在本节补齐。

主 agent 独立复核产物 SHA-256 为 `596c9aa9f3383acd9055d9441d191303f4890eb5d5452c2b6a6987ce91aba2e1`，根 build 含一个实例，几何模型含 10824 个三角形、5426 个顶点，ZIP 自检无错误。另实读模型工作区与租约的 `.scratch/model-texture-export-choices.json` 为 48/48，包含主动打开 ready 预检、取消/应用相同选择及编辑后不发布迟到选择。冻结后的全树 TypeScript 和本批定向 ESLint 退出 0。

## 2026-11-15：显式物理 Z 的平面转换核心（部分实现）

新增整数微米计划解析，转换核心可显式接收 plate_z_boundaries_um。栅格紧凑背板保持逻辑层索引，同时以微米边界生成物理网格；原生 SVG 保留轮廓与独立闭壳片层，显式计划下去掉旧 0.005 mm 接触间隙。0.60 mm 背板不再取整为 0.64 mm。朝上、朝下、双面保持既有材料顺序和镜像契约。配方层高必须符合校准值，材料索引、厚度冲突、非法边界与最终毫米 float32 碰撞均拒绝；已解析计划冻结为 tuple。

同一计划通过公开 FatCat component inputs 生成层高区间与首层设置，设备上下限和明确工艺冲突拒绝，不修改完成后的 ZIP。无显式计划的旧路径保持原行为。本批暂仅支持平面实心结构，浮雕、掐丝、磁铁、涂层、描边、挂环和分离背板仍明确拒绝；这些组合、全盘 API/界面、对象版本快照与切片验收仍需继续实现，P04/P10 未完成。

主 agent 最终实跑新增三文件：108 passed，报告 .scratch/plate-z-final.xml。覆盖真实栅格网格、三朝向 3MF 读回、带孔原生 SVG 各层剖面/体积、背板材料与错误拒绝。子 agent 原生既有回归报告 .scratch/plate-z-native-regression.xml 实读 17 passed。相关既有七组回归为 136 passed/1 failed；唯一失败是 S07 日志捕获数量 2 对期望 1，修改前及单独运行均复现，原因未确定，不标整体通过。日志/异常三文件实际 21 passed；完整 log_quality 工作流尚未执行。未验证切片器实际切片及打印。

模型手势草稿 UI 首次报告为 195 passed，子 agent 额度中断后已继续收尾，见下节。

## 2026-11-15：锁定整盘对象变换的合包入口

新增 MergedSlicer3MFWriter.write_layout，显式复制并验证每个对象的 12 项有限变换，塔开关关闭时同样预检。擦料塔规划锁定对象位置；任何非零整组位移在创建最终写包器前拒绝。源项目仍通过 FatCat 合成元数据、neroued 单次写包。write_puzzle 保留原先允许规划整体位移的默认行为。

新增 42 项与既有变换 9 项合计 51 passed（.scratch/plate-layout-lock.xml）；真实两个非零局部原点源模型、90 度旋转/非等比缩放，读回全部 12 项变换保持原值且调用者输入不变。近满盘无塔位样例保留 manual warning 并保持对象位置。既有合包 integration/properties 和 puzzle 三文件回归 43 passed（.scratch/plate-layout-existing-regression.xml），diff 审查未发现旧入口策略变化。

该入口尚未接入 Samina 全盘项目快照 API/按钮，用户布局中心到源网格变换仍需由上游适配器计算。统一材料/层计划合包校验及目标切片器实际切片仍待完成，不能据此标记 P10 完成。

## 2026-11-15：模型连续拖动事务

独立模型页把贴图移动/缩放/旋转与模型旋转保存在本地草稿，松开时一次提交，取消不写历史。手势期间禁用保存/生成，切回原图展示草稿；取消后保留原配色预览。项目/选面变更、撤销重做使旧手势失去写入权，迟到更新不能污染新状态。普通数值编辑仍按次提交，旧 converter 保留连续更新行为。

审查补修了切换纹理异步加载时交互 mesh 卸载导致 capture 丢失，以及 lifecycle 回调 identity 变化导致 cleanup 的问题。回归覆盖最后 RAF 帧提交、Esc/pointercancel/lostcapture/切工具/卸载取消、真实项目历史与撤销重做、纹理等待期间保持 capture mesh。最终 .scratch/model-gesture-tests.json 为 196 passed、0 failed（selector 150、workspace 34、UI 6、gesture 6）；TypeScript、四文件 ESLint --quiet 和 diff 检查均退出 0。本批没有运行真实浏览器手势验证，该项及 A19 整体验收仍未完成。

## 2026-11-15：模型底模复用来源材料槽

已将材料档案的底模绑定扩展到经典及原生 LUT：优先使用来源 metadata 的 base channel，缺失时保留显式 backing_color_id；档案仍以显式底色选择优先。非法索引、无法解析的材料池明确拒绝。底模保留 surface_base 几何名称，以 bambu_material_name 绑定真实材料，不再新增默认 PLA。S01 保存已加载 LUT metadata，原生 SVG 跳过 S02 时仍保留非零底色索引。

11 月 11 日已完成的测试报告本次重新实读：模型表面全组 170 passed；输入/native 身份组 25 passed、9 skipped，跳过均缺外部参考资产。新材料专项旧核心 7 failed/6 passed，修复后覆盖真实 3MF 的两槽、非零/零底色、中文材料名、PETG、未使用槽保留及非法索引拒绝。

11 月 15 日独立 Edge 实际重新执行上传、选面、配置、预览、耗材预检、生成与下载。新成品 `.scratch/model-texture-materials-fixed.3mf` 为 307587 字节，SHA-256 `723c28870635d556900594eee1c53d56cbe08b949d1b9ad1c7dc36e24c9555fa`。ZIP 实读仅 White/Black 两槽，surface_base 与 White 共用材料索引 0/extruder 1，Black 为索引 1/extruder 2。预检、保存配置和最终包两项 profile 均为 Bambu PLA Basic @BBL H2D，打印板为 Textured PEI。关闭源 session 后 GET 200，全部字节相同。证据为 `.scratch/model-texture-materials-fixed-{browser,preflight,generated,audit}.json`；旧三槽样例及报告保留未覆盖。

偏蓝预测色逐项对应原 NPY 的第 4/11/9/22/8 行，原 LUT SHA-256 `81042d279a99fffaab86e740fe7d07b42e37035c18e6346c35cbe953eae739e1` 未变。此处证明颜色数据来源与材料槽归属，不证明实物配色。切片器导入、实际切片及打印尚未执行；A19/P11 继续部分完成。

## 2026-11-18：整盘快照、显式 Z 全链路、多对象合包导出与工作台专用页补齐

在分支 `Samm-Fang/feat/project-refactor-continuation`（基于 `2e34650b`）按 `plan.md` §0.4 顺序完成第 1–4 项交付，分 4 个独立提交落库：

1. **整盘已确认输入快照（`850ba888`）**：
   - `frontend/src/project/editorBridge.ts`（`PlateEditorSnapshot` / `capturePlate()`）、`store.ts`（`freezeTree`）、`workspace.ts`（`capturePlateInputs()`）及 `frontend/src/__tests__/project-editor-bridge.test.ts`（14 项测试）。
   - 覆盖活动编辑屏障确认、待排（`pending`）对象排除、原图/工作图/高度图/编辑检查点完整资产捕获、异步捕获期间对象或盘参数变更拒绝，以及深冻结防后续突变。
2. **`plate_z_boundaries_um` 全链路透传与领域异常映射（`3ff1e1ab`）**：
   - `core/plate_z_plan.py` 新增 `PlateZPlanError(CoreValidationError, ValueError)`，使非法或与 `spacer_thick`/`color_layers`/`layer_height_mm` 冲突的微米边界在 API 边界统一映射为 HTTP 422。
   - `api/schemas/converter.py`、`api/routers/converter/generation_params.py`、`api/workers/converter_workers.py`（`worker_generate_model`、`worker_batch_convert_item`、`worker_generate_large_format_svg_native` 及 `worker_generate_model_surface_overlay` 的明确拒绝）和 `core/converter.py`、`core/pipeline/stages/s06_voxel_building.py` 完整透传并应用显式 Z 计划。
   - 实跑 `tests/test_plate_z_plan_unit.py`、`tests/test_plate_z_pipeline_unit.py`、`tests/test_plate_z_vector_unit.py`：`111 passed in 30.24s`。
3. **整盘多对象独立会话生成与 `write_layout` 合包导出（`c14f8884`）**：
   - 后端：`utils/merged_bambu_3mf_writer.py` 与 `utils/slicer_3mf_writer.py` 新增 `read_layout_source_bounds_and_slots` 与 `build_centered_layout_transform`（消除位图 `[0,w]×[0,h]` 与原生 SVG `[-w,0]×[-h,0]` 局部原点差异，围绕源网格中心旋转并贴底 `z=0`，90° 整倍数无三角函数浮点尾差）；`api/routers/converter/generate.py` 新增 `POST /api/convert/generate-plate`，校验全盘共享材料源/物理 Z/设备契约、逐对象生成并对齐全局材料槽、合包写入 `MergedSlicer3MFWriter.write_layout`，产出绑定独立导出会话 ID（源会话关闭后仍可下载）。
   - 前端：`frontend/src/project/plateExport.ts` 与 `workspace.ts`（`exportPlate()`、`plateExport`、`plateExportStale`）、`ActionBar.tsx` 接线；支持读取编辑检查点 `binding.target_width_mm` 在原始网格恢复后再投影到当前盘上尺寸，并在 `finally` 关闭全部临时预览会话；盘上任一对象移动/缩放/改参后自动标记整盘旧产物 `plateExportStale: true`，撤销后恢复有效状态。
   - 实跑 `tests/test_plate_layout_export_unit.py`：`58 passed in 10.79s`；前端 `project-plate-export.test.ts` 与 `project-workspace.test.ts`：`23 passed`。
4. **前端工作台第 5 页签「堆叠」、创意中心下拉定制页与独立「图像编辑」板块（`1d517f3f`）**：
   - 右栏检查器 `ObjectInspector.tsx` 拆出独立第 5 页签 `ObjectStackTab.tsx`（「堆叠」与「预览」分离，无选区时显示层计划摘要防伪造单配方，32+ 层在独立滚动容器内完整渲染不截断，衔接 `CustomRecipeDialog` 与手动配方覆盖清除）。
   - 顶栏 `TabNavBar.tsx` 与 `App.tsx` 增加「创意中心」下拉菜单（拼图定制 / 浮雕定制 / 掐丝珐琅 → `CreativeCustomPage.tsx` 专属定制页，按 `${projectId}:${objectId}:${tool}` 隔离未应用草稿，矢量模式进入掐丝珐琅显式提示兼容边界）及一级入口「图像编辑」（`ImageEditorWorkspacePage.tsx` + `imageEditorProcessor.ts` 真实 RGBA 像素级计算、100% 保留 alpha 透明通道、与项目级撤销隔离的局部撤销/重做栈、滑杆拖动合并单步历史、SVG 矢量保护与「创建位图副本并编辑」）；「模型贴图」保持既有独立一级板块不降级。
   - 实跑前端 6 套单测（`project-plate-export`、`project-workspace`、`project-editor-bridge`、`studio-stack-tab`、`studio-creative-page`、`studio-image-editor`）：`15/15` suites、`52/52` tests passed；`frontend/` 下 `tsc -b --pretty false` 与目标文件 `eslint`、`git diff --check` 均退出 `0`。真实浏览器端到端手势与目标切片器导入检查留待下一阶段（§0.4 #5）执行。

## 2026-11-19：三项复现问题修复、混排整盘端到端与 Bambu Studio 切片交付

在 `Samm-Fang/feat/project-refactor-continuation`（接续 `1d517f3f`）按可独立评审粒度完成四笔代码提交，并完成桌面工作台 PNG + SVG 混排端到端与目标切片器验证：

### 1. 本批代码提交与解决问题

1. **`4f011748` — `fix(plate): preserve unlocked XY scale/rotation, omitted layer defaults, and puzzle 422 pre-flight`（后端整盘非等比缩放/旋转、省略层计划回退与拼图 422 拦截）**：
   - `utils/merged_bambu_3mf_writer.py::build_centered_layout_transform` 新增 `(scale_x, scale_y)` 正有限检验与行向量复合变换（先绕源局部中心按 `(scale_x, scale_y)` 缩放，再旋转 `rotation_deg`，最后贴底 `z=0` 落盘）；`api/routers/converter/generate.py::_resolve_plate_object_scales` 按满画幅与透明/描边图解析真实宽高缩放比例并在包围盒越界预检前应用。
   - 同步补齐 `api/routers/converter/generate.py::_resolve_plate_effective_layer_schedule`（解决局部改色带显式 `color_layers` 与默认 LUT 省略该字段对象混排时被误判层计划冲突的问题，并兼容无 `preview_cache` 耗材档案的 `material_layer_count`/`material_layer_height_mm` 回退）以及 `api/schemas/converter.py::ConvertGenerateRequest.puzzle_enabled` + `_validate_plate_shared_request_contract` 拼图请求在调用 worker 前直接返回 HTTP 422。
   - 回归：`tests/test_plate_layout_export_unit.py` 新增 `test_generate_plate_route_preserves_unlocked_height_scale_and_rotation`（`40×35 mm` 读回及 `0°`/`30°`/`90°` 世界包围盒）、`test_generate_plate_route_rejects_stretched_rotated_out_of_bounds_422`、`test_generate_plate_route_matches_explicit_override_layers_with_lut_default_layers` 及 `test_generate_plate_route_rejects_puzzle_enabled_422_before_generation`。
2. **`a7d0ca80` — `fix(creative): isolate unapplied creative drafts from project history and auto-recovery`（创意草稿与项目历史/自动恢复隔离）**：
   - 新增 `frontend/src/studio/creativeDraftStore.ts`（含 `maskUnappliedCreativeDrafts`、`filesMatch`、`markApplied`），配合 `CreativeCustomPage.tsx`、`converterPort.ts`、`workspace.ts` 隔离未点击「应用到当前对象」的草稿。
   - 覆盖自动恢复 `capture()` / `isCurrent()` 掩码、工具切换/返回/卸载恢复已确认值（含无对象作用域与脏态下同步刷新 `confirmed`）、`relief.heightmapFile` 同元数据文件避免假脏，以及点击「应用到当前对象」仅产生唯一一条可撤销项目历史。
   - 回归：`frontend/src/__tests__/studio-creative-page.test.tsx` 实测 `1200ms` 自动恢复、切工具、切对象、返回与 `save()` 均不污染历史，点击应用产生 `+1` 可撤销条目且 `undo()` 还原干净。
3. **`aee30a82` — `fix(plate-export): reject puzzle-enabled whole-plate export pre-generation and align defaults`（整盘拼图冲突前端预检、默认参数与错误可见性）**：
   - 当前多对象整盘合包尚未支持拼图分块；`frontend/src/project/plateExport.ts` 在启动 `beginTask` 或创建任何临时预览会话前检测已确认 `puzzle_enabled` 冲突并抛出可操作错误（含冲突对象名），`ActionBar.tsx` 同步透出 `workspace.ui.error` 到全局错误状态，`StudioWorkspacePage.tsx`（含订阅 `selectedObjectId` 与过滤 `largeFormatEnabled || modelSurfaceEnabled`）及底栏提示同步对齐，不再出现旧过渡提示；`api/types.ts`、`i18n/translations.ts` 补齐中英字段。
   - Live 端到端发现并顺带修复：`importFiles.ts` 与 `stores/converter/requests.ts` 默认 `outline_width` 为 `0.0` 触发校验拒绝的问题（对齐 `1.5 mm`），以及 `SlicerSelector.tsx` 底部透出 `useConverterStore.error` (`role="alert"`) 使非预览页签也能看到导出阻塞错误。
   - 回归：`frontend/src/__tests__/project-plate-export.test.ts` 验证有拼图对象从已确认状态走到工作台导出入口时零 API 请求并在 UI 展示含对象名的可执行报错。
4. **`04d63ea6` — `feat(studio): add shared plate Z-layer plan configuration section in Stack tab`（共享整盘 Z 层计划产品 UI 入口）**：
   - 新增 `frontend/src/project/plateZPlan.ts`（`resolvePlateZFace` 含 `ColorMode.FIVE_COLOR_EXT` 与 `"双面"` 匹配、`buildFlatPlateZBoundariesUm`、`parsePlateZBoundariesText`、`validateFlatPlateZBoundaries`）与 `frontend/src/studio/PlateZPlanSection.tsx`（使用 `resolveMaterialPrintLayerCount` 适配动态材料层数，随外部 `plate.zBoundariesUm` 重置输入与报错），挂载至 `ObjectStackTab.tsx`（有/无选区两分支）。
   - 回归：`frontend/src/__tests__/studio-stack-tab.test.tsx` 实测按当前参数生成锁定、冲突拦截、手工 µm 边界校验、`.samina.json` 编解码往返及清除恢复自动。

### 2. 真实桌面工作台 PNG + SVG 混排端到端与 Bambu Studio 切片证据

- **端到端链路**（Vite `:4174` + FastAPI `:8000` + Edge 无头 `1440×900`，脚本 `.scratch/e2e_workbench_playwright.py`，完成后已停止 `:4174`/`:8000` 并确认无后台任务残留）：
  1. 同项目导入位图 `.scratch/e2e_assets/badge-raster.png`（240×120 PNG）与矢量 `.scratch/e2e_assets/emblem-vector.svg`（`viewBox="0 0 120 60"`）。
  2. 解锁宽高比并设置非等比缩放与旋转：`badge-raster.png` 放 `(80, 110)` 尺寸 `40 × 35 mm` 旋转 `30°`；`emblem-vector.svg` 放 `(175, 110)` 尺寸 `50 × 30 mm` 旋转 `15°`。
  3. 对 `badge-raster.png` 在 2D 预览「颜色调整」中选中右半区蓝色区域，按目标色 `#FFD400` 局部替换为最接近可打印黄 `#e9b843`（截图 `e2e_evidence/e2e_recolor_overlay.png`）。
  4. 通过右栏「堆叠」页签 `<PlateZPlanSection />` 配置并锁定共享整盘 Z 计划：`0, 80, 160, 240, 320, 400, 600, 800, 1000, 1200, 1400, 1600` µm（11 层，总高 `1.60 mm`；截图 `e2e_evidence/e2e_before_save.png`）。
  5. 点击「保存项目」下载 `.scratch/e2e_output/mixed_plate.samina.json`（`122,619` 字节），另起全新浏览器上下文点击「打开项目」冷重开并核对两件对象坐标、非等比宽高、旋转、未锁比例与共享 Z 计划完整还原（截图 `e2e_evidence/e2e_after_reopen.png`）。
  6. 从重开工作台触发整盘导出（截图 `e2e_evidence/e2e_after_export.png`），生成 `.scratch/e2e_output/e2e_plate.3mf`（`32,982` 字节，SHA-256 `209aa796d82cf23c9389f70c4635a1b0f57dae0664429d2d7f3725446864882c`），零 console / HTTP errors；两个临时预览会话 `200 OK` 关闭后，继续请求下载 `/api/files/8dd8fff1-783f-48e2-980b-395319f72af7` 仍返回 `HTTP 200`，`32,982` 字节 SHA-256 完全一致。
- **3MF 几何/材料槽/物理 Z 读回（`.scratch/e2e_plate_audit.py`）**：
  - `badge-raster.png` (`object_id="6"`)：世界中心 `[80.0, 110.0]`、旋转 `30.0°`、缩放 `[1.0, 1.75]`、世界 AABB `52.141 × 50.3109 mm`（`40×35 @ 30°` 精确值）、物理 Z 边界 `[0.0, 0.08, 0.16, 0.24, 0.32, 0.4, 1.6]`、零件槽位 `White(1)` / `Red(2)` / `Yellow(3)`（原 Blue 槽已替换为 Yellow）。
  - `emblem-vector.svg` (`object_id="10"`)：世界中心 `[175.0, 110.0]`、旋转 `15.0°`、世界 AABB `56.0609 × 41.9187 mm`（`50×30 @ 15°` 精确值）、物理 Z 边界 `[0.0, 0.16, 0.4, 1.6]`、零件槽位 `White(1)` / `Red(5)` / `Yellow(6)`（White 共享 extruder 1）。
  - `Metadata/layer_config_ranges.xml`：`0–0.4 mm` 设 `layer_height=0.08`，`0.4–1.6 mm` 设 `layer_height=0.20`。
- **目标切片器实测**：
  - 软件：**Bambu Studio `02.09.01.70`**（`D:\Bambu Studio\bambu-studio.exe --slice 0 --outputdir D:\CodePrograms\Samina\.scratch\e2e_output\bambu_slice --export-3mf sliced_export.3mf --export-slicedata slicedata --debug 2 D:\CodePrograms\Samina\.scratch\e2e_output\e2e_plate.3mf`）。
  - 结果：返回码 `0`，`result.json` 为 `"error_string": "Success."`、`"warning_message": ""`；生成 `.scratch/e2e_output/bambu_slice/plate_1.gcode`（`344,370` 字节）、`sliced_export.3mf`（`103,962` 字节）、`result.json`（`4,693` 字节）；G-code 实读 `; total layer number: 11`、`; max_z_height: 1.60`、`Z_HEIGHT` 序列 `[0.08, 0.16, 0.24, 0.32, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6]` 与共享计划完全一致，`filament_change_times: 7`，使用槽位 `[1, 2, 3, 5, 6]`。（未做实体硬件打印。）

### 3. `2e34650b` 启动健康检查失败现象单独核查

- `git show --stat 2e34650b` 确认仅修改 `AGENTS.md` 与 `plan.md`（+80 / -3），未触及后端/启动代码；`WorkerPoolManager.start()` 属惰性初始化，并非卡顿来源。
- 实际造成早期 `/api/health` 500 的根因为：`start_all.py:668-669` 与后端并行同时启动 Vite，而 `api_server.py` 需完成全部路由与 Numba/native 导入及 `lifespan` 启动清理后再监听 `:8000`，期间 Vite 先行开放代理致前端首批健康检查命中 500；叠加 `start_all.py:271-281` 仅清理路径匹配本仓库的进程且 `384-386` 丢弃 `_wait_port_free()` 返回值、旧版环境/独立 `lumina-backend.exe` 残留或 `frontend/devServerConfig.ts:3` 对 `http://localhost:8000` (`::1` vs IPv4 `0.0.0.0:8000`) 代理竞争，以及只读 `core/__pycache__` 下 Numba `@njit(cache=True)` 卡顿（对比 `electron/main.cjs:1054-1086` 绑定 `127.0.0.1` 并等待 `/api/health` 就绪后再起 Vite）。本轮未修改 `start_all.py`，交由 Topaz 评审是否需在后续或合并前顺带序列化启动顺序。

### 4. 最终代码定稿后实测结果

- 后端受影响与日志/异常全量 10 文件（`.venv\Scripts\python.exe -m pytest tests/test_plate_layout_export_unit.py tests/test_plate_z_plan_unit.py tests/test_plate_z_pipeline_unit.py tests/test_plate_z_vector_unit.py tests/test_merged_transform_bounds_unit.py tests/test_merged_3mf_writer_integration.py tests/test_merged_3mf_writer_properties.py tests/test_api_errors_unit.py tests/test_structured_logging_unit.py tests/test_logger_unit.py -v`）：**`213 passed, 0 failed, 0 skipped`**（1 warning）。
- 后端 smoke（`.venv\Scripts\python.exe -m pytest tests -m smoke -q`）：**`176 passed, 8276 deselected`**（1 warning）；另核查 `test_converter_generate_integration_unit.py` 既有 2 项使用 `np.zeros((1,))` 伪 `.npy` 的金丝雀用例自 `7a7a34ab` 起失败（与本轮无关）。
- 日志质量（`.venv\Scripts\python.exe scripts/log_quality_check.py --mode fast`）：**`RESULT: PASS`**（`INFO: 15, WARNING: 0, ERROR: 0`）；`--mode full` 在常规沙箱内因代理环境变量拒绝直接访问 `127.0.0.1` 返回 `HTTP 400`，在 `BypassSandbox` 同命令实跑通过：**`RESULT: PASS`**（`INFO: 28, WARNING: 0, ERROR: 0`，7 项日志与 6 项工作流检查全 `PASS`）。全仓 785 个 Python 文件 `ast.parse` 零语法错误，`git diff --check` 退出 `0`。
- 前端构建与 Lint（`frontend/` 下）：`tsc -b --pretty false` 退出 `0`（0 errors）；`eslint.js` 覆盖本次全部 16 个改动/新增源码与测试文件退出 `0`（0 errors，仅 `CreativeCustomPage.tsx` L35/L36/L893 保留 3 条非阻塞 style/deps warnings）；`vite.js build` 退出 `0`（2206 modules，10.39s）。
- 前端 Vitest：
  - 创意/导出/ActionBar/工作台/i18n 10 文件专项（`.scratch/final-creative-vitest.json`）：**`21/21` suites、`76/76` tests passed**。
  - Z 层计划/项目文档/布局 4 文件专项（`.scratch/final-stack-vitest.json`）：**`14/14` suites、`54/54` tests passed**。
  - `run_smoke_tests.py` 指定 10 个 smoke 套件（`.scratch/final-smoke10-vitest.json`）：**`50/50` suites、`190/190` tests passed**（注：`run_smoke_tests.py` 在当前 Windows 沙箱 PATH 无全局 `pnpm` shim 致末步 `pnpm lint` 未通，改由 `node_modules/eslint/bin/eslint.js` 实跑替代验证）。
  - 全量 Vitest（`.scratch/final-smoke-vitest.json`）：**`1034/1043` suites、`4052/4059` tests passed**，仅 5 个基线既有文件共 7 项失败（`app-settings-bootstrap.test.tsx`、`App.test.tsx` L216、`health-status.property.test.tsx`、`layout.test.tsx` L84、`BasicSettings.batch.test.tsx`；经 `git show` 核查 `layout.test.tsx` 与 `App.test.tsx` 早于本轮改动自 `4296ef40`/`1d517f3f` 即存在）。
- **AI 协助与交接**：本批修改、审查与测试执行由 Antigravity（协作者会话使用 `gemini-4-argon-medium` 及 Swarm `gemini-4-hydrogen-xhigh` / `gemini-4-hydrogen-high`、`research` / `browser` 子 agent）协助实现与核验，全部断言、3MF 读回与 Bambu Studio 切片均基于本机真实命令输出核对。所有功能验收与端到端目标无阻塞；`main` 合并前由 Topaz 复审待审 HEAD 并评估上述 5 项全量 Vitest 基线失败、`start_all.py` 启动顺序及未执行实物硬件打印边界。

## 2026-11-19：Topaz 合并前复审

- 独立检出 `183a8ddf`。复跑整盘几何、Z 计划、下载、既有生成与合包测试，后端 432 项通过。前端项目快照、工作区、创意、堆叠、图像、导航和模型贴图 100 项通过。确认原三项复现对应的独立回归通过。
- 实读交接 3MF 后，复现同一经典 `.npy` 在栅格端采用 LUT 调色板、原生 SVG 端采用通用调色板，令本应共享的红黄蓝分配到额外槽位。原版真实 3MF 回归产出七槽并失败。`665a0b75` 保留 LUT 的实际调色板，回归读回四槽且两个对象的槽位映射相同。
- 复现单个盘上对象锁定 Z 后仍能直接下载此前的普通单件产物。`616c0156` 将锁定计划交给整盘导出入口并过滤旧产物。若拼图等模式有冲突，界面提示如何解除。回归在旧版本失败，修复后核对请求层计划与下载路径。
- 同环境复跑交接所列的五个前端文件，`1d517f3f` 和 `183a8ddf` 各为 25 通过、7 失败，原 `main` `1308c06f` 为 32 通过。查明启动测试漏模拟工作台依赖，健康检查的 mock 计入了其他请求，导航和导入断言沿用旧入口。`bdbe000c` 对齐测试后同组 32 通过。真实启动服务的顺序与这些 Vitest 用例分开记录，本轮未改启动器。
- `pytest` 复跑修复后整盘 Layout、Z 计划、原生 SVG 和单对象生成，合计 423 通过。另独立对照 `test_converter_generate_integration_unit.py`，原 `main` 与合并候选均以相同错误失败两项。TypeScript、改动文件 ESLint 错误检查、Vite 生产构建与 `git diff --check` 退出 0。
- 全量 Vitest 首轮 4,056 通过、4 失败，四项均为真实回环 XHR 或 HTTP 重试。`run_vitest.py` 将两个相关文件在允许本机回环连接的环境中重跑，48 项全部通过，覆盖首轮的全部失败。两轮原始报告分别为 `.scratch/topaz-frontend-full.json`、`.scratch/topaz-frontend-loopback.json`。
- 用独立 Edge 在本机 `4178` / `8018` 重开交接的 `mixed_plate.samina.json` 并生成新 3MF。首次从零重放在等待 LUT 选择器时超时，随后从保存的项目重跑成功，两个源会话关闭均返 200，产物仍可下载且 SHA-256 一致。新 3MF 为 32,725 字节，SHA-256 `75e54e61475971d8a198746494f7278e1abce2272dce6349a7a3c362db3b4f70`，对象尺寸、中心和旋转与原项目一致，同用 White 1、Red 2、Yellow 3，蓝色槽保留且未使用。Bambu Studio 02.09.01.70 切片退出 0，G-code 实读 11 层、总高 1.60 mm，层边界一致，`result.json` 记录换料 3 次，旧样例为 7 次。证据保留在独立合并检出的 `.scratch/topaz-e2e/`，本轮服务已清理。未做实体打印。

## 2026-11-20–2026-11-22：第二轮五步交付、第三波独立复审加固与双样例实切验收

基于 `main`（`5575bc62`）创建主题分支 **`Samm-Fang/feat/studio-unified-export-transactions`**，采用 Swarm 分波调度（Wave 1 并行复现与定契约 → Wave 2 按步实现与验证提交 → Wave 3 4 名未写对应代码的独立审查员并行复审与定向加固 → Step 5 在最终集成代码 HEAD `2805b6b111f35fce4bfa9d264bf08541e1d7fba8` 上重跑全套回归、双样例桌面工作台 E2E 及 Bambu Studio 切片）。未触及或清理 `.agents/` 等未跟踪协作者文件。

### 1. 本轮提交清单与修复前后对照证据

1. **`a6bca04e` — `feat(plate-export): unify workbench single and multi-object export routing and preflight`（Step 1，P04/P10）**
   - **修复前复现（`5575bc62`）**：单盘上对象在自动分层（`zBoundariesUm.length === 0`）下绕过 `/api/convert/generate-plate` 直接走 `/api/convert/generate`，丢弃盘上 `(x, y)`、旋转角与解锁高度；待排对象被选中时误导出待排对象；取消选中时导出按钮禁用；多件 + 活动大画幅静默丢弃其余对象；前端新增 7 项回归失败（4 passed / 7 failed），后端 0-worker 预检/动态层计划/小幅度解锁高差 14 项回归失败。
   - **实现与修复后**：新增 `resolveWorkbenchExportPlan` 统一 `ActionBar.tsx` 与 `StudioWorkspacePage.tsx` 路由（单/多件自动 Z 与锁定 Z 均走 `generate-plate`，仅单件自动 Z 且显式专用模式保留拼图/大画幅/覆面/独立背板/色卡/批处理流程；0 盘上对象与不兼容组合零预览会话预检拦截），补齐 `projectEpoch` 与全路径旧下载失效；后端 `convert_generate_plate` 增加 Phase 0 零 worker 422 预检（含 `large_format_enabled`、旋转包围盒越界、全会话共享源与锁定 Z 冲突）、修复动态耗材层计划解析并收紧非等比缩放死区至 `<= 0.05 mm`。修复后前端 52/52 passed，后端 190/190 passed。

2. **`c7adc929` — `feat(plate-presets): resolve frozen presets, shared PNG/SVG slots, and 3MF readback parity`（Step 2，P10）**
   - **修复前复现（`a6bca04e`）**：同源异色 PNG（红）+ SVG（蓝）因 FatCat 未使用槽命名 `"Slot N"` 拆槽为 7/9/11 槽；混排 PNG+SVG 在 `0.2`/`0.25mm` 喷嘴或非 `0.08mm` 层高下触发 HTTP 500 冲突；自定义 3MF 模板盘与默认盘不一致或设备参数冲突返回 HTTP 500；前端异步循环内读可变 `useSettingsStore` 泄漏全局设置且未同步 `plate.widthMm`/`heightMm`、未接入整盘 422 `native_material_selection_required` 选材弹窗（新增 5 项前端回归 5 failed）。
   - **实现与修复后**：前端 `editorBridge`/`plateExport`/`workspace`/`converterSettings` 冻结完整预设快照、同步设备床尺寸与无选中态预设切换，并在 `generationActions.ts` 新增 `"plate"` 原生耗材选材重试流；后端统一 `core/machine_process_overlay.py::resolve_lumina_line_width_mm` 与 `s09_export_3mf.py::_resolve_export_layer_height_mm`，在 `_align_plate_material_slots` 按规范源调色板锚定共享槽位，补齐自定义模板目标解析、设备床预检与跨对象并集耗材预检。修复后同源异色 PNG+SVG 跨 NPY/NPZ/JSON/耗材档案均精确合并为源调色板槽数，OrcaSlicer/PrusaSlicer/BambuStudio 切换预设与 3MF 读回一致，源会话关闭后仍可下载（后端 140/140 passed，前端 62/62 passed）。

3. **`40a3306b` + `51f77dee` — Step 3 裁剪与 90° 旋转的原子工作图与遮罩迁移事务（P02/P05）**
   - **修复前复现（`5575bc62`）**：`ImageEditorWorkspacePage.handleApplyToObject` 先调用 `setImageFile` 清空会话再 `flush`，导致所有局部颜色/配方遮罩被静默清空（`editorCheckpointAssetId: null`），90° 旋转未互换宽高、裁剪未按比例缩放物理尺寸，亮度/翻转等不可靠映射操作无应用前确认提示，且带 `colorEdits` 时先改实时 store 再抛错导致状态分裂。
   - **实现与修复后**：后端 `api/editor_project.py` 新增 `transform_editor_project` 及 `POST /api/convert/editor-project/transform`，精确按 P03/预览网格公式重映射全部空间矩阵、`mask_solid`（处理 1px 截断漂移与 alpha 边缘一致性）与 `recipe_override_applied_masks`（完整保留/部分裁切/完全裁除统计）；前端 `imageEditorProcessor.ts`、`workspace.ts::applyImageEdit` 与 `ImageEditorWorkspacePage.tsx` 实现单步可撤销原子事务，保留原资产 `source.sha256` 不可变，纯裁剪/90° 旋转自动迁移遮罩与物理宽高，色阶/色调/翻转等不可靠映射在应用前弹窗明确提示（取消零改动，确认单步可撤销清理），并覆盖撤销/重做/切对象/`.samina.json` 保存重开往返（后端 29/29 passed，前端 57/57 passed）。

4. **`bb3379c7` + `fe21a98e` — Step 4 堆叠、预览与导出物理 Z 及归属对齐（P09）**
   - **修复前复现（`5575bc62`）**：`ObjectStackTab` 在默认朝下与双面模式下物理 Z 方向与 3MF 倒置、忽略 `plate.zBoundariesUm`、漏掉动态耗材补层；清除手动配方覆盖仅改前端 Zustand 未同步后端 `material_matrix`；`/api/convert/layer-images` 将 Z 切片误命名为材料槽名 `slots[layer_idx]`；异步 `previewGlbUrl` 刷新误失效 `layerImages` 并关闭分层浮窗；光栅自动 Z 硬编码 `0.08mm` 忽略 `layer_height_mm`。
   - **实现与修复后**：新增共享物理 Z 切片模型 `frontend/src/project/physicalStackPlan.ts`（统一朝下/朝上/双面/锁定 Z/动态补层与 `E{n}` 挤出机标签），对齐 `ObjectStackTab`、`PreviewHoverInspector`、`LayerMaskViewerDialog` 与 `ActionBar` 的 `(projectId, projectEpoch, objectId, workingImageRevision, editorContentRevision, plateZBoundariesUm)` 归属键；后端修复 `/layer-images` 切片命名与元数据，`/region-recipe` 增加 `print_recipe_top_to_bottom`/`actual_layer_count`/`padding_layer_count`/`backing_channel_idx`，新增 `POST /api/convert/clear-recipe-override` 原子回退，并在 `s06_voxel_building.py`/`s09_export_3mf.py`/`generate.py` 对齐非 0.08mm 层高与耗材底板索引（后端 130/130 passed，前端 119/119 passed）。

5. **`3676f682` + `2805b6b1` — Wave 3 独立复审定向加固**
   - 四名未写对应代码的独立审查员（`rev-async-state`、`rev-mask-persistence`、`rev-3mf-materials`、`rev-ui-entries`）审查 `5575bc62..fe21a98e` 后，全部 P0/P1 及主要 P2 发现已闭环修复并补齐回归：
     - **后端（`3676f682`）**：修复 `clear_recipe_override` 兼容 `/replace-color` 的 `selected_color`/`replacement_color` 与链式替换、动态/固定模式重算同步及孤儿虚拟槽清理；`s08_auxiliary_meshes.py`（挂环/描边/双面涂层）接入 `effective_layer_h` 及掐丝层数改读 `material_matrix.shape[2]`；`_align_plate_material_slots` 过滤未用原生容量占位槽（修复 PrusaSlicer 8 喷头混涂超槽）；5 色扩展 `-1` 顶层空气在 `print_recipe_top_to_bottom` 保真并在 `/layer-images` 渲染透明；耗材档案忽略残留 `5-Color Extended` 保持 PNG/SVG 朝向一致；全盘并集校验多对象不同 `coating_material`；`transform_editor_project` 校验 `new_target_width_mm >= 0.5`。
     - **前端（`2805b6b1`）**：根治 `ActionBar`/`ColorPreview2D` `/layer-images` 失败无限重试风暴（P0）；修复 `exportPlate()` 在途实时对象编辑被旧 `downloadUrl` 回写覆盖及 422 选材弹窗漂移竞态（P0/P1）；`fetchLayerImages` 成功写回路径增加 `_layerImagesFetchSequence` 校验；挂起在途后台 `set-plate` 同步并合并 `applyNativeMaterialSelection` 撤销步；补齐描边/挂环/浮雕/掐丝 setter 的旧产物失效与 `clear_recipe_override` 回执校验；修复未收编独立图片绕过图像编辑确认/迁移与 `applyImageEdit` 拒绝前误推进历史的问题；`PreviewHoverInspector` 32+ 层自适应紧凑列宽不裁切；`physicalStackPlan.ts` 自动 Z 背板厚度按后端相同规则量化并与 `-1` 空气层对齐。

### 2. 同一最终代码 HEAD（`2805b6b111f35fce4bfa9d264bf08541e1d7fba8`）回归与构建验证

报告路径：`.scratch/round2-qa-final/regression-report.md`、`.scratch/round2-qa-final/vitest-final.json`。

- `git diff --check 5575bc62..HEAD`：退出 `0`；全部 16 个改动 `.py` 文件 `ast.parse` 零语法错误。
- **后端 Round 2 定向 14 文件**（`test_plate_layout_export_unit`、`test_plate_z_{plan,pipeline,vector}_unit`、`test_editor_{project,commit}_unit`、`test_stack_preview_export_alignment_unit`、`test_converter_recipe_override_unit`、`test_converter_replace_layer_sync_unit`、`test_converter_vector_export_unit`、`test_merged_transform_bounds_unit`、`test_api_errors_unit`、`test_structured_logging_unit`、`test_logger_unit`）：**`347 passed, 0 failed`**（1 `StarletteDeprecationWarning`，95.60s）。
- **后端 smoke**（`pytest tests -m smoke -q`）：**`176 passed, 8326 deselected`**（45.57s）。
- **日志质量**（`scripts/log_quality_check.py --mode fast`）：**`RESULT: PASS`**（15 INFO, 0 WARN/ERR）。
- **前端构建与静态检查**（`frontend/` 下）：`tsc -b --pretty false` 退出 `0`；`vite build` 退出 `0`（2207 modules，10.02s）；`eslint.js` 覆盖本轮全部 28 个改动/新增 `.ts`/`.tsx` 文件退出 `0`（**0 errors**，仅未改动行 `ColorPreview2D.tsx:1798` 保留 1 条既有 warning）。
- **前端 Vitest（定向 11 文件 + smoke 10 套件，去重 20 文件 / 72 suites）**：**`364 passed, 0 failed`**（`success: true`）。

### 3. Step 5 真实桌面工作台双样例 E2E 与 Bambu Studio 02.09.01.70 实切验收（HEAD `2805b6b1`）

执行命令：`.venv\Scripts\python.exe .scratch\round2-e2e\run_all_round2_e2e.py`（Edge 无头 `1440×900`，FastAPI `:8000` + Vite `:4174`，结束后自动终止服务树并核实双端口均无残留监听）。总览报告：`.scratch/round2-e2e/out/round2_e2e_summary.json`（`"all_passed": true`）。

1. **样例 1 — 单对象切换自动 Z 与锁定 Z**（`.scratch/round2-e2e/out/sample1/sample1_e2e_report.json`）：
   - 导入 `.scratch/round2-e2e/fixtures/sample1_asymmetric_badge.png`（`320×200` 四色非对称图），设置盘上中心 `(95, 115)`、解锁非等比 `45 × 35 mm`、旋转 `30°`。
   - **自动 Z 导出**：通过正常底部导出按钮生成 `sample1_auto_z.3mf`（`29,782` 字节，SHA-256 `e3fc4bed09a53c23a45c8c214063afe46587c03d318ac52f1839978581a8382d`），确认走 `/api/convert/generate-plate`（0 次旧单件 `/api/convert/generate`）；3MF 读回 `object_count=1`、中心 `[95.0, 115.0]`、旋转 `30.0°`、缩放尺寸 `[45.0, 35.0]`、`Bambu Lab H2D`/`Lumina`/4 槽、5 处非对称 UV 射线探测颜色区分正确；Bambu Studio 02.09.01.70 切片返回 `0`（`"Success."`，11 层，`max_z=1.60 mm`，`Z_HEIGHT=[0.08, 0.16, 0.24, 0.32, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6]`，9/9 项通过）。
   - **锁定 Z 导出与旧下载失效**：在「堆叠」页签锁定混合步长 Z 计划 `0, 80, 160, 240, 320, 400, 560, 720, 880, 1120, 1360, 1600 µm`，确认旧自动 Z 下载按钮立即退回「生成」态；重新导出 `sample1_locked_z.3mf`（`30,177` 字节，SHA-256 `c517e29580957dbf4a0e84757ab8d06a5d9a1e10ca266da21cf6f4e05b6dd902`）并保存 `sample1_project.samina.json`（`35,369` 字节）；Bambu Studio 切片返回 `0`，11 层精确匹配混合层高 `Z_HEIGHT=[0.08, 0.16, 0.24, 0.32, 0.4, 0.56, 0.72, 0.88, 1.12, 1.36, 1.6]`（15/15 项通过）。关闭两个临时源会话（均 `200 OK`）后，自动 Z 与锁定 Z 两份下载 URL 均仍返回 `HTTP 200` 且 SHA-256 完全一致。

2. **样例 2 — PNG/SVG 混排全生命周期**（`.scratch/round2-e2e/out/sample2/sample2_e2e_report.json`）：
   - 同项目导入 `sample2_mixed_raster.png`（L 形带缺口）、`sample2_mixed_vector.svg`（倒 L 形带缺口）与第 3 件 `sample1_asymmetric_badge.png`（移入待排 `待排 1`）；对 PNG 设 `(75, 110)`、`50×36 mm`、旋转 `25°`，对 SVG 设 `(170, 110)`、`48×32 mm`、旋转 `45° -> 15°` 并验证项目撤销（回到 `45°`）与重做（回到 `15°`）；对 PNG 左下蓝区局部改色至 `#FFD400`；锁定混合步长 Z 计划 `0..1600 µm` 并抓取「堆叠」页签 11 层 B2T 序列（`#1 E3 Yellow [观赏面/打印床 Z=0] 0.00–0.08` → `#2–#4 E1 White` → `#5 E2 Red 0.32–0.40` → `底板 E1 White` ×6）。
   - 保存 `sample2_mixed.samina.json`（`203,733` 字节），全新浏览器上下文冷重开核对 2 件在盘 + 1 件待排、全部变换与锁定 Z 计划完整恢复；从正常入口导出 `sample2_mixed.3mf`（`36,518` 字节，SHA-256 `492d89a9e92c83a816f41d1f992f4179eb53aff0fef5207bb765eb811571ed75`），关闭两临时源会话后下载仍返回 `200 OK` 且 SHA-256 一致。
   - **3MF 读回与 Bambu Studio 切片（21/21 项全绿）**：精确 2 件在盘对象（待排已排除）、局部中心经 12 项矩阵变换精确落点 `[75.0, 110.0]` 与 `[170.0, 110.0]`、旋转 `25.0°` / `15.0°`、缩放尺寸 `50×36` / `48×32 mm`、PNG/SVG 共享精确 **4 个材料槽**（零拆槽）、PNG 局部改色区 3MF 垂直射线 B2T 挤出机序列 `[3, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1]` 与工作台「堆叠」页签 11 层逐层一致、PNG/SVG 缺口处 `void_slices=11/11`；Bambu Studio 02.09.01.70 切片返回 `0`（`"Success."`），11 层 `max_z=1.60 mm`，`Z_HEIGHT=[0.08, 0.16, 0.24, 0.32, 0.4, 0.56, 0.72, 0.88, 1.12, 1.36, 1.6]`，`filament_change_times=7`。

### 4. 边界、未测项与 AI 协助披露

- **未测/已知边界**：未执行实体硬件 3D 打印；未运行全量 4,000+ Vitest 及全量 8,500+ 后端集成测试（以本轮受影响全套定向 + smoke 套件和双样例真实 E2E + Bambu Studio 切片作为验证证据）；第三波审查留下的 3 项非阻塞 P2 细节（`_resolve_plate_object_scales` `<=3%` 透明边缘 `tight_to_canvas` 拉伸、悬停取色同 hex 碰撞、`applyImageEdit` 旋转后贴边预警提示）记录在案供后续迭代评估。
- **AI 协助说明**：本轮开发、独立复审、回归执行与 E2E 验收由 Antigravity（协调器使用 Gemini 4 Neon，Swarm 核心架构/实现/审查 worker 使用 Gemini 4 Neon High/XHigh，外围 UI 审查/回归/E2E 准备使用 Gemini 4 Hydrogen High/Medium；末段因主额度剩余 15%，终轮回归执行 `qa-regression-runner` 与 E2E 封装 `e2e-prep` 切换至 Gemini 4 Argon Medium/High 完成）协助完成，所有测试统计、3MF 读回及 Bambu Studio 切片结果均来自本机真实命令输出。分支 `Samm-Fang/feat/studio-unified-export-transactions` 已就绪，交付 Topaz 独立复审并合并 `main`。

## 2026-11-22：Topaz 独立复审第二轮交付

从本地 `main` `5575bc62` 对照候选分支 `670795f7`，确认 `2805b6b1..670795f7` 仅更新计划和进度文档。最终验证代码为 `8c4c29bbbb971255f397bacedda82ae1c3a2766f`。

- `371eb37f` 修复清除配方覆盖时抹掉同一区域已有局部换色的风险。现场复现中，接口返回 200，局部黄色被还原为青色。当前只要会话有局部换色记录，清除实际覆盖时先返回 409 并保留编辑内容。精确清除仍需一个能重放局部换色的基线，最后一步是套用配方时可用撤销。
- `07f4a25c` 复用已提交配方遮罩解析。缺失或无效的已提交遮罩返回 409。两种拒绝路径均验证了失败回执、原像素、材料矩阵、配方与版本的保留。
- `8c4c29bb` 修复窄窗口下堆叠悬浮卡片超出视口。实际渲染和定位按相同的可用宽度收缩，保留原有多层网格布局。
- 最终后端定向 14 文件 349 项通过，后端 smoke 176 项通过。前端全量 4119 项通过，类型检查、生产构建和悬浮修复文件的 ESLint 均退出 0。
- 初次后端全量在候选上运行至约三成后停止。独立挑出的 70 个失败在 `5575bc62` 和候选上逐项复现，包含已知两项伪 NPY canary，以及其他批量、拼图和预设测试。没有完成整个后端全集的基线差异比较。
- 对 Antigravity 的三份原始 3MF 校验 SHA-256 并独立重切片，Bambu Studio 均退出 0，输出 11 层、1.60 mm。最终代码另复跑单对象自动/锁定 Z 和 PNG/SVG 混排、保存重开及真实切片。最终报告为 `C:/Users/Samm Fang/.codex/.chatgpt-projects/g-p-6aeb4df4e720819182d5ec00630f4b5b/material-color-optimization/.scratch/topaz-round2/e2e/out-review-seeded/round2_e2e_summary.json`。早期尝试遇到端口禁止绑定、初始预设和对象选择超时。一次尝试写入了共享本机设置，最后一次使用独立设置文件、预设和报告目录。
- 尚未做实体打印。下一批优先建立可重放的局部编辑基线与冷重开回归，平行推进 P07 矢量细节与孔洞样例，之后验证 P06 两种颜色分配的实际结果。

## 2026-11-26–2026-11-27：第三轮三步并行交付（P02/P05/P12 事务、P07 矢量可靠性、P06 双模式与 P08 版本绑定）

基于 `main`（`84140ec1`）创建主题分支 **`Samm-Fang/feat/round3-transactions-vector-color`**，按 Swarm 分波并行推进（Wave 1 并行交付 Step 1 编辑/恢复事务与桌面可重复回归 + Step 2 P07 矢量 8 阶段审计与修复 → Wave 2 并行交付 Step 3 P06 双颜色分配模式 + P08 校准版本绑定与 TD 适配器 → Wave 3 独立审查员复审并定向加固 → 最终代码 HEAD `433ca031afac69b5a8a10a553f65185cb71b6205` 全套回归与三样例 Bambu Studio 实切验收）。未触及 `main`、未推送，未修改或清理 `.agents/`。

### 1. 本轮提交清单与核心改动

1. **`a2133f6f` — `feat(editor): preserve local color edits on clear-recipe-override and harden recovery transactions`（Step 1 核心，P02/P05/P12）**
   - **清除配方精确保留局部换色**：在 `api/preview_cache_artifacts.py`、`api/routers/converter/replace.py` 与 `api/editor_project.py` 引入惰性影子基线（`recipe_override_base_{matched_rgb,material_matrix,quantized_image}`），覆盖全部 5 条局部换色路由同步更新，并在 `POST /api/convert/clear-recipe-override` 按精确遮罩恢复覆盖前局部换色结果（含深层收缩 RGB 修复、动态重算同步、裁剪/90° 旋转迁移与无影子基线旧项目的安全 409 拒绝）。
   - **恢复事务与保存失败硬化**：修复 `prepareRecipeExport` 在 `contentCommitStatus === "unknown"` 下的死锁并为编辑动作增加 fail-fast 门禁；`workspace.ts` 增加 `syncDocumentInPlace` 修复 `applyImageEdit` 丢失裁剪前撤销基线；`electron/generated-file-save.cjs` 同时允许 `.samina.json` / `.lumina.json` 并放宽项目保存上限至 512 MiB；覆盖丢回执、Electron/浏览器保存失败提示与损坏 IndexedDB 恢复清理。

2. **`98482acd` + `b5fdb2c9` + `b3ed631b` + `433ca031` — 可重复桌面工作台 E2E 回归套件（Step 1 回归）**
   - 将第二轮两份桌面样例（单件自动/锁定 Z、PNG+SVG 混排全生命周期）与新增第三份样例（`sample3_edit_recovery_chain`：同项目串起局部换色 → 套用配方覆盖 → 清除覆盖保留局部换色 → 裁剪+90° 旋转 → 撤销恢复裁剪前状态 → `.samina.json` 保存 → 新上下文冷重开 → 清选区后二次局部换色+解锁尺寸旋转+锁定 Z → 导出 3MF → 源会话关闭后下载校验 → 3MF 探针与 Bambu Studio 切片）升级为仓库内可重复运行回归：`scripts/workbench_e2e/`、`scripts/run_workbench_e2e.py` 与 `tests/test_workbench_e2e_regression.py`（`@pytest.mark.release`，临时空闲端口、隔离 `LUMINA_SETTINGS_PATH`/`LUMINA_OUTPUT_DIR`/`LUMINA_LOG_DIR`/`LUMINA_WORKSHOP_DATA_DIR` 与 `user_settings.json` mtime/SHA-256 零触碰断言）。

3. **`1399bed2` — `fix(vector): preserve thin/bridge/hole fidelity, printability warnings, and transparent-edge sizing`（Step 2，P07）**
   - **8 阶段最早丢失定位与修复**：以同时含细填充线、细描边线、窄连接桥、大小真实孔洞及共边色块的合成样例 `tests/fixtures/svg_regression/case_002_thin_bridge_hole.svg`（及 Inkscape 变体与 2%/15%/非对称留白样例）为基准，新增 `scripts/audit_svg_8stage.py` 逐阶段定位并修复：Stage 1 Inkscape `<!DOCTYPE>`/元数据净化、默认 `expand_stroke_to_fill=True`、`opacity="0"` 透明归类；Stage 2 & 7 零外扩/保留真实小孔的原生背板；Stage 3 子网格覆盖光栅化与透明孔洞预览；Stage 5–8 `TriangleWriteMode.Keep`、狭长三角形对角线翻转及 `core/vector_printability.py` 本地化可打印性告警（`vector_diagnostics` + `warnings`）。
   - **透明边缘统一尺寸契约**：透传 `canvas_width_mm`/`content_*_mm` 元数据，移除 `generate.py::_resolve_plate_object_scales` 中 `<=3%` 静默拉伸启发式，在 `build_centered_layout_transform` 引入 `content_center_offset_xy`，统一光栅/矢量/导入边界语义。

4. **`01497ea9` — `feat(color): add detail/hue-coverage and gradient color allocation modes with budget diagnostics`（Step 3，P06）**
   - 新增 `core/color_allocation.py` 实现 `detail_hue_priority`（细节/色相覆盖优先）与 `gradient_priority`（渐变顺滑优先）双模式、不改 `mask_solid` 的抗锯齿边缘降权，以及结构化预算诊断（`budget_shortage`、`budget_conflict_regions`、`remediation_hints`）；打通光栅/矢量管线、API schema、分享卡导入导出、工作台设置/调色板/悬停检查器 UI 与 `scripts/benchmark_color_allocation_modes.py`。

5. **`534b3a4c` — `feat(materials): add immutable calibration versions, TD adapter interface, and project version binding`（Step 3，P08）**
   - 新增 `core/single_stage/{material_td_adapter,material_versions}.py`：严格 `td_mm > 0` 校验、可插拔 `SecondaryCalibrationAdapter` 接口与 `td_srgb_constrained_v1`（明确标注 `confidence_level="approximate_pending_sample_validation"`）、不可变 `versions/<version_id>.json` 快照与虚拟旧基线、ZIP 导入导出；解耦光学缓存键与可变显示名/显示色；新增版本查询/激活/二校 API，以及前端耗材库版本回滚 UI、`PlatePlan.materialSlots` 项目版本固定与单步可撤销整盘升级流（`workspace.upgradePlateMaterials()`）。

6. **`82154e84` — `fix(round3): address independent review findings`（Wave 3 独立复审加固）**
   - 闭环两名独立审查员发现的全部 P0/P1/P2 问题：修复 LUT 高保真透明白底 `IndexError`、`replace.py` 7 处与 `export_material_selection.py` 固定耗材版本快照透传、`vector_branch.py`/`generate.py` `x_mirrored` 保护、`p04_cache_building.py` 复制 6 项画布/内容边界键、`preview.py` FastAPI `FieldInfo` 默认值解包与预计算载荷 `mask_solid` 丢弃、`workspace.ts` 升级前刷盘实时编辑与保留 `savedDocument`、`MaterialLibraryPanel` 弹窗滚动及 `BasicSettings` 批确认等。

### 2. 最终代码 HEAD（`433ca031`）及同批次实跑验证证据

- **静态检查与语法**：`git diff --check 84140ec1..433ca031` 退出 `0`；63 个改动/新增 `.py` 文件 `ast.parse` 退出 `0`；`frontend/` 下 `tsc -b --pretty false`、`vite build`（2207 modules）与 41 个改动/新增 TS/TSX 文件 `eslint` 均退出 `0`（0 errors, 0 warnings）。
- **后端单测与日志质量**：
  - Round 3 定向 25 文件：`589 passed, 1 warning`（退出 `0`）；源会话关闭后下载 TTL 存活回归 `1 passed`；
  - 后端 smoke（`pytest tests -m smoke -q`）：`176 passed, 8415 deselected`（退出 `0`）；
  - 日志质量（`scripts/log_quality_check.py --mode fast`）：`RESULT: PASS`（`progress/log_audit_fast_20261126_163555.json`）。
- **Electron 与前端单测**：
  - `node --test electron/__tests__/generated-file-save.test.cjs`：`8/8 passed`；
  - Vitest 17 个受影响测试文件（`.scratch/round3-final-vitest.json`）：`43/43 suites, 299/299 tests passed`。
- **P07 多尺寸 8 阶段矢量审计与 Bambu Studio 02.09.01.70 实切**（`.scratch/round3-p07-final/audit_report.json`）：
  - `case_002_thin_bridge_hole.svg` 在 `20 / 40 / 80 / 120 mm × 0.4 / 0.2 mm` 共 8 组全部通过（`"all_passed": true`），3MF 读回 XY 精确 `[16,15]/[32,30]/[64,60]/[96,90] mm`、`manifold=True`、可打印性告警随尺寸与喷嘴收敛（0.4 mm: 4/4/3/3；0.2 mm: 4/3/2/1），8 组 Bambu Studio 切片全部成功。
- **P06 双模式对比基准**（`.scratch/round3-p06-comparison.json`）：
  - 同 5 耗材 3125 候选配方与 `4/6/8` 预算下：角色图 `<0.8%` 蓝眼区域在 `detail_hue_priority` 下 `eye_de00=7.68`、`eye_vs_hair_min_de00=36.67`、`eye_vs_outline_de00=31.27`（`gradient_priority` 下眼睛被并入轮廓 `eye_vs_outline_de00=0.0`），而 `gradient_priority` 在发丝与灰度渐变上 `gradient_inversion_count=0` 且 `tonal_step_variance` 显著更低（如 8 预算发丝 `1.32` vs `8.54`，4 预算灰度 `2.56` vs `24.52`）；抗锯齿图 `mask_solid_unchanged=true`；`3/6` 不可行预算返回 `budget_shortage=true`、`conflict_count=3` 与 2 条可执行修正建议。
- **三份桌面工作台 E2E 与 Bambu Studio 02.09.01.70 实切（HEAD `433ca031`）**：
  - `.venv\Scripts\python.exe scripts/run_workbench_e2e.py --out-dir .scratch/round3-e2e-final --require-slice`：退出 `0`，`"all_passed": true`，`repo_user_settings_untouched: true`，临时端口与进程树彻底清理（`api_listening_after: false`、`web_listening_after: false`）。其中 `sample3` 实测局部换色 `#173676`（B2T `[4,4,1,4,2,1]`）→ 配方覆盖 `#C12E1F`（`[2,2,2,2,2,1]`）→ 清除覆盖精确恢复 `#173676`（`[4,4,1,4,2,1]`）→ 裁剪+90° 旋转（`60×37.5` → `30×48 mm`）→ 项目撤销恢复 → 冷重开续编 → 导出 3MF 读回与 Bambu Studio 实切全通过。
  - `.venv\Scripts\python.exe -m pytest tests/test_workbench_e2e_regression.py -m release -v --basetemp=.scratch/pytest-round3-e2e`：**`1 passed in 98.45s`**。

### 3. 已知边界与 AI 协助披露

- **已知边界**：未进行实体硬件 3D 打印；P08 二次校准公式 `td_srgb_constrained_v1` 已完成接口/版本固定/升级回滚与边界测试，但其物理光学精度（`approximate_pending_sample_validation`）按要求留待有实测黑白底梯度样本后校准验收；未运行全量 4,000+ Vitest 及 8,500+ 后端全集测试（以本轮受影响全套定向、smoke、日志检查、8 阶段矢量实切及 3 样例桌面 E2E 实切作为验收证据）。
- **AI 协助说明**：本轮并行开发、独立复审与回归验收由 Antigravity Swarm 协助完成（严格按路由策略：核心架构/算法与深度审查使用 Gemini 4 Neon High/Medium 及 Gemini 4 Argon High；测试、前端 UI、E2E、QA 与文档由 Gemini 4 Hydrogen High 完成），全部测试统计、3MF 读回与 Bambu Studio 切片结果均来自本机真实命令输出。分支 `Samm-Fang/feat/round3-transactions-vector-color` 已就绪，移交 Topaz 独立复审并合并 `main`。

## 2026-11-27：第四轮交付、Wave 3 独立复审加固与 5 样例桌面实切验收（P09/A17、P10/A12、P12/A13·A14、P11/A10·A16·A19、P03/A15）

基于 Round 3 HEAD（`dde17019`）创建主题分支 **`Samm-Fang/feat/round4-preview-presets-compat-p11`**，最终代码 HEAD 为 **`0c2d5e4afdbe654cedf8e2d0c11dc4af9b6c35d5`**（`0c2d5e4a`）。未触及 `.agents/`、未推送远程，也未合并至 `main`。

### 1. 本轮提交清单、交付验收与 Wave 3 独立复审修复

#### 代码提交链（共 5 个代码提交）

1. **`48d2effd`** — `feat(core,api,electron): add export param resolver, native SVG tiling, Samina settings namespace, and atomic recovery`
2. **`e7d709ac`** — `feat(frontend,e2e): implement unified preview, presets/checklist, Lumina compat, creative/tiling/model-texture P11, and A15 viewport polish`
3. **`08455eba`** — `fix(round4): harden export param parity, SVG tiling orientation/viewBox, Samina settings routing, recovery, and redo history`
4. **`3dd3ec1`** — `test(e2e): add desktop E2E samples 4 and 5 for creative custom pages (A16) and model texture (A19)`
5. **`0c2d5e4a`** — `fix(creative): clear persisted creative draft atomically on apply so Undo/Redo restores applied state directly`

#### 已交付与验收通过的 Acceptance IDs

- **P09 / A17（统一预测色预览与分层检查）**：统一整体预测色与分层预览（`LayerMaskViewerDialog`、`CanvasPreviewSurface`、`PreviewHoverInspector`、`ActionBar`、`ObjectInspector`）；实现干净基底预览分离（无选区高亮污染、无原图伪装预测图、透明孔洞保护、跨模式相机状态保留、可点击 P06/P07 诊断定位）。
- **P10 / A12（单一有效导出参数源与预设工作流）**：提供前后端单一真源 `resolve_effective_export_params`（Python + TS，遵循 `plan.md §14.2` 优先级）、3 个不可变内置工艺预设（`Standard Fine`、`Precision Slow`、`Fast Draft`）及自定义预设/组合（`samina-presets`）、`ExportPresetsPanel` / `EffectiveParamsTable` / `PreExportChecklist`、覆盖后置校验的锁定 Z 冲突拦截、`sparse_infill_density` / `top_shell_layers` / `custom_3mf_template_id` 1:1 3MF 回写一致性，以及预设/覆盖变更时的 `invalidateGeneratedArtifacts` 旧产物失效。
- **P12 / A13·A14（§15.2–15.5 恢复、隔离设置、Lumina 双向兼容与历史预算）**：
  - Electron 受控磁盘恢复（`electron/project-recovery.cjs`：串行原子临时文件 + `sync()` + SHA-256 读回校验 + 原子 `latest`/`previous` 轮转与 `corruptSlots` 传播）及外部写冲突检测（`electron/generated-file-save.cjs`：Windows 大小写不敏感路径比对，支持 Save As / Overwrite / Cancel）；
  - 隔离 `samina-settings` localStorage 与 `samina_settings.json`（`/api/system/samina-settings`、`/api/system/migrate-legacy-settings`，保留既有 `user_settings.json` 与 `lumina-settings` 零触碰）；
  - 双向 Lumina v1–v5 导入与只读零副作用 Lumina 兼容导出（当前对象 `.lumina.json` 及按对象 STORE ZIP，附 4 类差异清单）；
  - 基于 `ProjectAssets.sizeOf` 的 100 步 / 256 MiB 去重资产历史预算。
- **P11 / A10·A16·A19（创意定制、原生 SVG 分块与模型贴图收口）**：
  - 创意定制页（拼图 / 浮雕 / 掐丝）未应用草稿持久化（含 `.samina.json` 保存与冷重开后的浮雕高度图资产）、锁定 Z 冲突保护，以及修复 `Undo -> Redo` 的原子 `commitActiveCreativeDraft()`；
  - 原生 SVG 坐标域分块（`POST /api/convert/split-svg-tiles`、`core/svg_native_tiling.py`：保留 Y 轴向下坐标、支持非零 `viewBox`、`0.0001 mm` 对齐网格、保留真实孔洞、生成可撤销的待排分块对象、3MF 接缝读回误差 `< 0.01 mm`）；
  - 模型贴图独立设备选择器（`getSlicers`/`getPrinters`，对 2D `settingsStore` 零污染）及完整桌面端 E2E 验证。
- **P03 / A15（三态主题、右栏 5 页签与多视口校验）**：三态主题选择器（`light`/`dark`/`system`，带系统 `matchMedia` 实时监听）、右栏 5 页签对齐（`核心设置` / `外轮廓设置` / `颜色` / `堆叠` / `预览`）与空状态引导、Morandi 语义告警 token（`--warning-text`、`--error-text`），以及 8/8 多视口 + DPI 缩放 Playwright 审计。

#### Wave 3 独立复审与加固闭环

- 两名未修改对应代码的独立只读审查子 agent 对 `dde17019..e7d709ac` 进行了审计，共定位 **7 项 P0 与 14 项 P1 缺陷**（包括 `/api/convert/batch` 位置参数错位、`user_settings.json` 前端路由错配、SVG 分块 Y 轴翻转与包围盒原点重复相减、`sparse_infill_density` / `custom_3mf_template_id` 一致性缺失、Electron `corruptSlots` 与原子轮转缺陷、`exportLuminaCompat` 取消操作副作用、`moveHistory("redo")` 与 `commitActiveCreativeDraft()` 残留 `toolDrafts` 等），上述问题已全部在 **`08455eba`** 与 **`0c2d5e4a`** 中修复并完成验证。

### 2. 同一最终代码 HEAD（`0c2d5e4a`）验证证据

> 注：后端与 Electron 代码自 `3dd3ec1` 起未再变更，以下后端/Electron/前端/E2E 实跑均对应最终代码 HEAD `0c2d5e4afdbe654cedf8e2d0c11dc4af9b6c35d5`（`0c2d5e4a`）。

- **静态检查与语法**：`git diff --check dde17019..HEAD` 退出 `0`；全部 24 个改动 `.py` 文件 `ast.parse` 通过（`AST_OK: 24 python files`）。
- **后端单测与 Smoke 门禁**：
  - 7 个 Round 4 核心与日志测试文件（`test_effective_export_params_unit.py`、`test_svg_native_tiling_a10_unit.py`、`test_samina_settings_migration_unit.py`、`test_plate_layout_export_unit.py`、`test_api_errors_unit.py`、`test_structured_logging_unit.py`、`test_logger_unit.py`）：**`123 passed, 0 failed`**；
  - 后端 smoke 门禁（`pytest tests -m smoke -q`）：**`176 passed, 0 failed`**；
  - 日志质量审计（`scripts/log_quality_check.py --mode fast`）：**`PASS`**（15 INFO, 0 WARNING, 0 ERROR；`progress/log_audit_fast_20261127_151417.json`）。
- **Electron 单测**：`node --test electron/__tests__/generated-file-save.test.cjs electron/__tests__/project-recovery.test.cjs`：**`13/13 passed`**。
- **P07 8 阶段矢量审计**：`scripts/audit_svg_8stage.py --out-dir .scratch/round4-svg-final`：**`8/8 passed`**（`all_passed=True`、`manifold=True`、`slice=True`）。
- **前端构建、Lint 与 Vitest（`0c2d5e4a`）**：
  - `tsc -b --pretty false` 退出 `0`；`vite build` 退出 `0`（`✓ built in 8.44s`）；ESLint 覆盖全部 57 个改动 TS/TSX 文件：**`0 errors`**；
  - Vitest 覆盖 20 个 Round 4 及旧版设置测试文件（`.scratch/round4-final-vitest.json`）：**`52/52 suites, 198/198 tests passed, 0 failed`**。
- **A15 多视口与 DPI 审计（`0c2d5e4a`）**：
  - `scripts/workbench_e2e/audit_viewport_a15.py --out-dir .scratch/round4-a15-final`：**`8/8 passed`**（`all_passed: true`，覆盖 `1032×650`、`1280×720`、`1440×900`、`1920×1080`、DPR `1.25`/`1.5` 及明暗主题，零根容器溢出）。
- **5 样例桌面工作台 E2E 与 Bambu Studio 切片（`0c2d5e4a`）**：
  - `scripts/run_workbench_e2e.py --out-dir .scratch/round4-e2e-final --samples sample1 sample2 sample3 sample4 sample5 --require-slice`：**`5/5 passed`**（`all_passed: true`；`sample1` 20.46s、`sample2` 29.81s、`sample3` 35.12s、`sample4` 25.24s 含直接 Undo->Redo 与拼图 3MF 切片、`sample5` 23.09s 含 WebGL 拾取、3MF TTL 存活与 250 层 Bambu 切片；`repo_user_settings_untouched: true`，`api_listening_after: false`，`web_listening_after: false`，端口 `8000` 与 `4174` 均已关闭）。

### 3. 已知范围边界与 AI 协助披露

- **已知范围边界**：
  - Phase 2 图像编辑器增强（套索 / 画笔 / 曲线）按 Round 4 计划 §4 保持有意禁用/延后状态；
  - 多对象 Lumina 兼容导出默认提供当前对象（`.lumina.json`）与按对象打包 ZIP（`.zip`），并附显式 4 类差异清单（`compat_report.json`）；
  - 本轮未推送远程仓库，也未合并至 `main`。
- **AI 协助披露**：本轮由 Antigravity 协调器（架构、核心、后端及复审修复；实际运行模型族：Antigravity Gemini，精确变体未在运行时暴露）协同 Hydrogen 子 agent（通过 Antigravity `flash` 模型执行前端 UI、Vitest、Playwright E2E、工作区清理及收尾文档）及两名独立只读 Wave 3 复审子 agent（通过 Antigravity `inherit` 模型执行代码审查）完成；上述全部检查结果均来自对应命令的真实输出。

### 4. P13 A01–A19 全量验收追溯总表

对应 `plan.md §18.2` 跨功能关键场景与 `§19 P13` 退出门槛：

| ID | 验收场景（`plan.md §18.2`） | 核心实现模块 | 自动化测试 / E2E 证据 | 状态与关键提交 |
| --- | --- | --- | --- | --- |
| A01 | 导入 2 PNG + 1 SVG，逐个改尺寸/描边/颜色，独立可编辑 | `frontend/src/project/{types,document,importFiles,layout,workspace}.ts`、`frontend/src/studio/{StudioWorkspacePage,ProjectObjectList,ObjectInspector}.tsx` | `project-document.test.ts`、`project-workspace.test.ts`、`project-layout.test.ts`、`scripts/workbench_e2e/`（`sample2`） | 已验证（`1d517f3f`、`4f011748`、`98482acd`、`0c2d5e4a`） |
| A02 | 复制对象，改副本并撤销，原对象源/mask/结果不变 | `frontend/src/project/{document,store,workspace}.ts` | `project-document.test.ts`、`project-workspace.test.ts`、`scripts/workbench_e2e/`（`sample2`） | 已验证（`1d517f3f`、`98482acd`、`0c2d5e4a`） |
| A03 | A 正在匹配，切 B 并编辑，再收到 A 结果，B 不被覆盖 | `frontend/src/project/{store,editorBridge,workspace}.ts`、`frontend/src/stores/converter/{store,generationActions,sources}.ts` | `project-document.test.ts`、`project-editor-bridge.test.ts`、`converter-source-snapshots.test.ts` | 已验证（`850ba888`、`2805b6b1`） |
| A04 | 多页切换后返回编辑，对象/选区/相机/工具草稿保留 | `frontend/src/App.tsx`、`TabNavBar.tsx`、`frontend/src/studio/{StudioWorkspacePage,ImageEditorWorkspacePage,CreativeCustomPage,ModelTextureWorkspacePage}.tsx`、`modelTextureRuntime.ts` | `studio-creative-page.test.tsx`、`studio-image-editor.test.ts`、`scripts/workbench_e2e/`（`sample4`、`sample5`） | 已验证（`1d517f3f`、`3dd3ec10`、`0c2d5e4a`） |
| A05 | 保存/重启，含局部配方和编辑草稿，重开可继续编辑 | `frontend/src/project/{archive,editorBridge,recovery}.ts`、`api/editor_project.py`、`electron/project-recovery.cjs` | `tests/test_editor_project_unit.py`、`project-recovery.test.ts`、`scripts/workbench_e2e/`（`sample3`、`sample4`、`sample5`） | 已验证（`40a3306b`、`a2133f6f`、`48d2effd`、`0c2d5e4a`） |
| A06 | 统一计划含 0.20/0.08 两区，多对象导出 Z 边界一致并实切 | `core/plate_z_plan.py`、`api/routers/converter/generate.py`、`utils/merged_bambu_3mf_writer.py`、`frontend/src/project/{plateZPlan,plateExport}.ts`、`PlateZPlanSection.tsx` | `tests/test_plate_z_{plan,pipeline,vector}_unit.py`、`tests/test_plate_layout_export_unit.py`、`studio-stack-tab.test.tsx`、`scripts/workbench_e2e/`（`sample1`–`sample3` + Bambu Studio `02.09.01.70` 实切） | 已验证（`3ff1e1ab`、`c14f8884`、`04d63ea6`、`c7adc929`） |
| A07 | 当前计划不允许的局部增层，提示并阻止，其他对象不损坏 | `core/plate_z_plan.py`、`api/routers/converter/generate.py`、`frontend/src/project/{plateZPlan,plateExport}.ts`、`PlateZPlanSection.tsx` | `tests/test_plate_z_plan_unit.py`、`tests/test_plate_layout_export_unit.py`、`project-plate-export.test.ts`、`studio-stack-tab.test.tsx` | 已验证（`3ff1e1ab`、`aee30a82`、`04d63ea6`、`a6bca04e`） |
| A08 | 角色小蓝眼睛 + 渐变头发，有限预算，双模式与预算说明 | `core/color_allocation.py`、`core/image_processing.py`、`core/color_matching_hue_aware.py`、`frontend/src/components/widget/PalettePanel.tsx` | `scripts/benchmark_color_allocation_modes.py`、P06 双模式单元测试（`.scratch/round3-p06-comparison.json`） | 已验证（`01497ea9`、`82154e84`） |
| A09 | SVG 微细结构与真实孔洞同图，前者保留、后者不填 | `core/vector_engine.py`、`core/vector_printability.py`、`native/lumina-svg-core`、`core/pipeline/stages/s06_voxel_building.py` | `tests/test_svg_refactor_baseline.py`、`tests/fixtures/svg_regression/case_002_thin_bridge_hole.svg`、`scripts/audit_svg_8stage.py`（`8/8` 含 Bambu Studio 实切） | 已验证（`1399bed2`、`82154e84`） |
| A10 | SVG 缩放、描边、分块、改色后导出，无破面孔洞且坐标一致 | `core/svg_native_tiling.py`、`api/routers/converter/generate.py`、`frontend/src/studio/LargeFormatTilingDialog.tsx`、`frontend/src/project/workspace.ts` | `tests/test_svg_native_tiling_a10_unit.py`、`tests/test_converter_vector_export_unit.py`、`step2-compat-tiling-ui.test.tsx`、`scripts/workbench_e2e/` | 已验证（`1399bed2`、`48d2effd`、`e7d709ac`、`08455eba`） |
| A11 | 二校 TD/色值后重算、撤销版本选择，旧项目版本不被替换 | `core/single_stage/{material_td_adapter,material_versions}.py`、`frontend/src/project/workspace.ts`、`MaterialLibraryPanel.tsx` | P08 版本固定、升级/回滚单测及 `td_srgb_constrained_v1` 边界校验 | 已验证接口/版本机制（`534b3a4c`、`82154e84`；物理光学精度标注 `approximate_pending_sample_validation` 待实测样本校准） |
| A12 | 两种导出预设切换，生效参数表和 3MF 内容一致 | `core/export_effective_params.py`、`frontend/src/project/effectiveExportParams.ts`、`frontend/src/studio/{ExportPresetsPanel,EffectiveParamsTable,PreExportChecklist}.tsx` | `tests/test_effective_export_params_unit.py`、`effective-export-params-a12.test.tsx` | 已验证（`48d2effd`、`e7d709ac`、`08455eba`） |
| A13 | 文件保存失败/损坏恢复/丢回执，不伪成功、不丢已提交内容 | `electron/{generated-file-save,project-recovery}.cjs`、`api/editor_project.py`、`frontend/src/project/{recovery,editorBridge,saminaSettings}.ts`、`ProjectToolbar.tsx` | `electron/__tests__/{generated-file-save,project-recovery}.test.cjs`、`tests/test_samina_settings_migration_unit.py`、`project-recovery.test.ts` | 已验证（`a2133f6f`、`48d2effd`、`08455eba`） |
| A14 | Lumina 兼容导出确认/取消，原项目不变且差异清单真实 | `frontend/src/project/luminaCompatExport.ts`、`frontend/src/studio/{LuminaCompatExportDialog,ProjectToolbar}.tsx` | `step2-compat-tiling-ui.test.tsx`、`project-workspace.test.ts` | 已验证（`e7d709ac`、`08455eba`） |
| A15 | 32+ 层、多对象、长错误、小窗口，根页面不增高且内部可滚动 | `frontend/src/studio/{studio.css,StudioWorkspacePage.tsx,ObjectInspector.tsx,ObjectStackTab.tsx}`、`ThemeToggle.tsx` | `scripts/workbench_e2e/audit_viewport_a15.py`（`8/8` 多视口/DPI/明暗主题）、`theme.test.tsx` | 已验证（`e7d709ac`、`0c2d5e4a`） |
| A16 | 创意中心下拉进入拼图/浮雕/掐丝定制页，草稿与状态按对象/功能保存 | `TabNavBar.tsx`、`frontend/src/studio/{CreativeCustomPage,creativeDraftStore}.tsx` | `studio-creative-page.test.tsx`、`scripts/workbench_e2e/`（`sample4` 含 Undo->Redo 与拼图实切） | 已验证（`1d517f3f`、`a7d0ca80`、`3dd3ec10`、`0c2d5e4a`） |
| A17 | 整体预测色/分层切换、缩放/取色，同快照、真值、窗口内操作 | `ActionBar.tsx`、`CanvasPreviewSurface.tsx`、`PreviewHoverInspector.tsx`、`LayerMaskViewerDialog.tsx`、`physicalStackPlan.ts`、`ObjectInspector.tsx` | `preview-overall-layers-a17.test.tsx`、`tests/test_stack_preview_export_alignment_unit.py` | 已验证（`bb3379c7`、`fe21a98e`、`e7d709ac`、`2805b6b1`） |
| A18 | 导出后关闭源 session 再下载，文件在 TTL 内仍可取得 | `api/routers/converter/generate.py`、`api/session_cleanup.py`、`frontend/src/project/plateExport.ts` | `tests/test_converter_generate_unit.py`（`generated_download_survives_source_session_close`）、`tests/test_plate_layout_export_unit.py`、`scripts/workbench_e2e/`（`sample1`–`sample5`） | 已验证（`c14f8884`、`433ca031`、`0c2d5e4a`） |
| A19 | 独立模型贴图板块导入/选面/放置贴图、与转换页隔离及保存重开导出 | `ModelTextureWorkspacePage.tsx`、`frontend/src/project/{modelTextureRuntime,modelTextureConversion}.ts`、`ModelSurfaceSelector3D.tsx` | `model-texture` 相关单测、`scripts/workbench_e2e/`（`sample5` 含 WebGL 拾取、TTL 与 250 层 Bambu 实切） | 已验证（`a49c8e05`、`65ec70b3`、`3dd3ec10`、`0c2d5e4a`） |

## 2026-11-29：Round 3–4 合并复核与 Antigravity 接手

复核基线为本地 `main` `84140ec1`，候选为 `c1dff512`，包含 Round 3、Round 4、后续工作台改版与整盘 3D 预览。前述各轮验收记录对应记录中标明的版本，P14/P15 已排期、待实施。

- 合并前补齐整盘后台预览的快照恢复边界。重建网格时使用快照绑定宽度，恢复失败时关闭临时会话并显示失败，恢复成功后使用编辑后的预览并等待对应 GLB。带快照的对象进入编辑器时沿用标准恢复路径，确保确认版本和选区正确装载。回归在修复前复现 2 项失败。
- 候选定向后端 285 项、Electron 13 项、前端定向 86 项通过，`tsc -b` 与 Vite 生产构建退出 0。修复后复跑整盘预览、整盘导出和项目工作区 54 项通过，并复核类型检查。这次复核采用定向检查。
- 在候选上用独立设置和输出目录实际运行 5 个桌面样例及 Bambu Studio 切片。样例 1 和 5 通过，样例 2 和 3 在旧「颜色调整」入口查找处超时，样例 4 仍要求旧的顶栏创意入口并断言主工作台无创意控件。11 月 28 日确认的产品入口见计划 §1.4。修复这些脚本后重新验收各自流程。在新版上尚无这三份样例的通过证据。源设置未改写，测试服务已退出。报告位于本地 `.scratch/topaz-handoff-20261129/e2e/workbench_e2e_summary.json`（Codex 镜像检出）。
- Antigravity 自合并后的本地 `main` 接手开发、回归及主题分支提交。先对齐样例 2/3 的「颜色设置 → 打开 2D 选色」和样例 4 的「高级设置」拼图流程，保留局部改色、冷重开、对象隔离、锁定 Z 与切片断言，再接 P15/P14。现有项目与历史草稿的兼容边界由新流程回归覆盖。P08 二校光学精度和实体打印仍待验证。


## 2026-11-29：Round 5A（P15 / A21）与 Round 5B（P14 / A20）交付与验证

本轮从本地 `main`（`aa795612`）出发，按审批通过的 Round 5 执行计划分两批主题分支完成交付与实切回归（均保留于本地主题分支，未推送远程、未合并 `main`）。

### 1. Round 5A：桌面回归对齐 + P15 工艺预设收敛、3MF 基线与右栏「配置」页签

- **分支与提交**：`Samm-Fang/feat/round5a-e2e-and-process-presets`（基于 `main` `aa795612`）
  1. `a3b11c8c` — `test(e2e): align workbench E2E and A15 viewport audit to streamlined workbench UI`
  2. `b0ec4426` — `feat(presets): consolidate P15 process presets, nozzle line-width scaling, and 3MF export baselines`
  3. `b584547c` — `feat(studio): add merged/individual process preset modes and migrate presets into Config tab`
- **关键核实与实现**：
  - **FatCat / Bambu Studio 枚举实测**：在 Bambu Studio `02.09.01.70` 实切二分定位中，`sparse_infill_pattern="line"` 在 100% 填充下返回 `-18`（`Invalid parameter value(s)`）；经对照 `BambuStudio.mo` 与 FatCat SDK 确认，「直线（Rectilinear）」在 Bambu Studio 中为 `"zig-zag"`，FatCat 对 OrcaSlicer 自动映射到 `"rectilinear"`。
  - **Post-compose 基线字段**：`internal_solid_infill_pattern`、`detect_narrow_internal_solid_infill`、`resolution`、`slice_closing_radius`、`initial_layer_flow_ratio`、`min_bead_width`、`min_feature_size` 在 FatCat override API 中标记 `sdk_not_supported`，通过 `core/machine_process_overlay.py`（`POST_COMPOSE_NATIVE_PROCESS_DEFAULTS`）与 `utils/bambu_3mf_writer.py` 在 compose 后写入并经 Bambu Studio 实切 `rc=0` 验收。
  - **预设收敛与 UI**：内置 3 套只读工艺预设（`Balanced Recommended` 默认 / `Precision Slow` / `Fast Draft`）；支持速度（内墙/稀疏填充/内部实心填充 3 合 1 + 独立顶面/外墙/双首层/空移）与线宽（6 合 1 统一线宽 + 独立外墙线宽，`0.4 mm` 默认 `0.45 mm`，其他喷嘴按 `nozzle * 1.125` 自适应）的「合并模式（默认）↔ 独立模式」下拉切换并保留 Mixed 混合态；右栏第 4 页签由「堆叠」更名为「配置（`Config`）」，预设/生效参数/导出前检查上置，原 `ObjectStackTab` 下置到底部。
- **Round 5A 验证证据（对应 `b584547c`）**：
  - 后端：`pytest tests/test_effective_export_params_unit.py` **8/8 passed**（含 37 字段 3MF 1:1 读回核对）；定向后端测试 **118/118 passed**；`pytest -m smoke` **176/176 passed**；`scripts/log_quality_check.py --mode fast` **PASS**。
  - 前端：`tsc -b`、`vite build`、`eslint` **0 errors**；Vitest `effective-export-params-a12.test.tsx` + `studio-stack-tab.test.tsx` 全绿。
  - A15 多视口审计（`.scratch/round5a-a15-v5/a15_viewport_audit.json`）：**8/8 passed**（`all_passed: true`）。
  - 5 样例桌面 E2E + Bambu Studio `02.09.01.70` 实切（`.scratch/round5a-e2e-v2/workbench_e2e_summary.json`）：**5/5 passed**（`all_passed: true`，`repo_user_settings_untouched: true`）。

### 2. Round 5B：P14 图像编辑三视图统一、2D 选色/魔棒迁入、MD3 矢量化视图与可撤销原地替换

- **分支与提交**：`Samm-Fang/feat/round5b-image-editor-three-view`（基于 `b584547c`）
  1. `8cfcf03f` — `feat(project): add atomic reversible replaceObjectAssetWithSvg transaction`
  2. `dd689d64` — `feat(studio): unify three-view Image Editor with 2D Color/Wand and MD3 Vectorizer`
  3. `eda37ba7` — `test(e2e): align Color2D flow and add sample6 A20 three-view E2E regression`
- **关键实现**：
  - **原子可撤销替换**：在 `frontend/src/project/{types,document,workspace}.ts` 实现 `replaceObjectAssetWithSvg`，严格保留原对象 `id`、`placement`、`transform`、`outline`，写入自包含 SVG 资产并切换至 `ModelingMode.VECTOR`，同时在 Undo 快照保留原位图资产与局部编辑检查点；存在局部编辑时需显式确认 `clearLocalEdits: true`。
  - **三视图容器与 2D 选色迁入**：`ImageEditorWorkspacePage.tsx` 升级为三视图分段切换（`像素与几何编辑` | `2D 选色与魔棒` | `图像转矢量`）+ 顶栏 `+ 导入新对象` + 锚定轻量 Popover 确认（未应用像素草稿切换确认与局部编辑替换确认）。`ImageEditorColor2DView.tsx` 承接 `ColorPreview2D` / `PalettePanel` / `ColorQuickReplacePanel` / `LutColorGrid`（无预览时先显示手动「立即匹配颜色」门禁，匹配后实时走既有 `editor_commit` 回执）；移除主工作台 `Color2DOverlay` 悬浮覆盖层与冗余顶栏按钮，右栏颜色页签改为一键跳转至图像编辑 `color2d` 视图。
  - **MD3 矢量化视图与顶栏收敛**：新建 `ImageEditorVectorizerView.tsx` 与按 `${projectId}:${objectId}` 隔离的 `imageEditorVectorizerStore.ts`（含风格预设、SVG 只读保护、原图/SVG/左右分屏同坐标缩放、可取消 `/api/vectorize`、原地替换为 SVG / 另存为新对象 / 下载 SVG）。`TabNavBar.tsx` 移除独立 `vectorizer` 一级页签（顶栏收敛为 7 项），`App.tsx` 保留旧 `vectorizer` 路由自动重定向至 `image-editor` 的矢量化视图。
- **Round 5B 验证证据（对应 `eda37ba7`）**：
  - 前端静态检查与构建：`tsc -b`、`vite build`（2222 modules）、`eslint` 覆盖全部 14 个新增/修改 TS/TSX 文件均 **0 errors**。
  - 前端 Vitest：`project-replace-svg.test.ts`、`image-editor-three-view-a20.test.tsx`、`studio-image-editor.test.ts`、`effective-export-params-a12.test.tsx`、`App.test.tsx`、`layout.test.tsx`、`project-workspace.test.ts` **全部通过**。
  - A15 多视口与深浅主题审计（`.scratch/round5b-a15-v2/a15_viewport_audit.json`）：**8/8 passed**（`all_passed: true`）。
  - 6 样例桌面工作台 E2E + Bambu Studio `02.09.01.70` 实切（新增 `sample6_image_editor_a20.py` 覆盖图像编辑页导入 → View 2 手动匹配门禁 → View 3 `/api/vectorize` → 原地替换 SVG → Undo 回 PNG → Redo 回 SVG → 导出 3MF + Bambu 实切 → 保存冷重开保持 SVG）：
    - `sample1` / `sample2` / `sample4` / `sample5` / `sample6`：**5/5 passed**（`.scratch/round5b-e2e-full6/workbench_e2e_summary.json`，`repo_user_settings_untouched: true`）；
    - `sample3`（补齐冷重开后连续写 `X/Y/旋转` 之间的 `wait_for_workspace_idle` 后复跑）：**passed**（`.scratch/round5b-e2e-sample3-fix/workbench_e2e_summary.json`，`all_passed: true`，`repo_user_settings_untouched: true`），服务均已干净关闭。

### 3. A20–A21 验收追溯增补与已知边界

| ID | 验收场景（`plan.md §18.2`） | 核心实现模块 | 自动化测试 / E2E 证据 | 状态与关键提交 |
| --- | --- | --- | --- | --- |
| A20 | 图像编辑三视图导入 → 2D 选色/魔棒回执 → 矢量化原地替换 → 撤销回 PNG / 重做回 SVG → 3MF 实切与冷重开 | `frontend/src/project/{types,document,workspace}.ts`、`frontend/src/studio/{imageEditorViewStore,imageEditorVectorizerStore}.ts`、`ImageEditor{WorkspacePage,Color2DView,VectorizerView}.tsx`、`TabNavBar.tsx`、`App.tsx` | `project-replace-svg.test.ts`、`image-editor-three-view-a20.test.tsx`、`scripts/workbench_e2e/sample6_image_editor_a20.py`（含 Bambu Studio `02.09.01.70` 实切） | 已验证（`8cfcf03f`、`dd689d64`、`eda37ba7`） |
| A21 | 工艺预设参数收敛（合并/独立切换、喷嘴线宽缩放）、3MF 基线不变式 1:1 读回、右栏「配置」页签重排与实切 | `core/{machine_process_overlay,export_effective_params}.py`、`utils/bambu_3mf_writer.py`、`frontend/src/project/effectiveExportParams.ts`、`frontend/src/studio/{ExportPresetsPanel,EffectiveParamsTable,ObjectInspector}.tsx` | `tests/test_effective_export_params_unit.py`（37 字段 3MF 1:1 读回）、`effective-export-params-a12.test.tsx`、`studio-stack-tab.test.tsx`、`audit_viewport_a15.py`（8/8）、`sample1`–`sample6` Bambu 实切 | 已验证（`a3b11c8c`、`b0ec4426`、`b584547c`） |

- **已知未完成边界**：P08 耗材二校的真实实测梯度样本光学精度校验、Phase 2 图像编辑器高级工具（套索/画笔/曲线）、物理 3D 打印机实体硬件打印验收仍不在本轮交付范围内。
- **AI 协助披露**：本轮由 Antigravity 协调器（实际运行模型族：Antigravity Gemini，精确变体未在运行时暴露）主导规划、前后端实现、E2E 修复与验收；全部测试与实切结论均来自上述实际命令与报告产物。

## 2026-12-01：耗材色域查询与虚拟耗材录入

- 本轮以 Antigravity 已提交的 `489316a6` 为基线。该提交涉及图像编辑、换色候选检索及矢量化。本轮在 `Samm-Fang/feat/material-gamut-and-virtual-filaments` 独立实现，原 Antigravity 工作区与旧 Codex 工作区的在建修改继续保留。
- `POST /api/extractor/material-gamut` 使用正向模型批量穷举，按 8 位 sRGB 去重，再生成既有图表需要的点、范围与 2D 凸包。`POST /api/extractor/virtual-materials` 批量写入标准耗材档案，保留 `virtual_material` 来源字段。产品契约见计划 §12.1。
- 后端 9 文件 **300 passed**。新增用例对照两种基底的逐条配方预测，覆盖同色去重、计算上限、无效批次零写入及编辑后 ZIP 往返。前端定向 6 文件共 **126 passed**，TypeScript 与 Vite 构建通过。全仓库界面静态扫描与基线同为 32 条历史发现。
- Edge 使用隔离耗材库，通过两条虚拟档案录入、失败后重试、库标记、旧叠层视图警告、选择确认与 Esc 焦点恢复、2D／3D 图表、480 px 窄窗口。两种耗材五层得到 32 条配方和 32 个独立预测色。端口 8055／8056 已释放。日志、截图和报告位于独立检出的 `.scratch/material-gamut-checks/`。
- `scripts/benchmark_material_matching.py` 在基线与本轮检出的目标、候选和逐目标固定／动态 ΔE00 一致。两次计时受并行负载影响，只作为观察记录。本轮未做实体 3D 打印或实测 TD 标定。

### 可达色域叠层滑条与 10 层计算

- 叠层数改用共享滑条，范围 1–10 层。穷举上限提高至 1,000 万条，后端按 8 位 sRGB 色值标记是否出现，配方逐批正向计算，图表继续限制为 4,000 点。
- 后端定向 15 项、前端定向 62 项、ESLint、TypeScript 与 Vite 构建通过。隔离样例在 10 层分别穷举 4 种耗材的 1,048,576 条配方和 5 种的 9,765,625 条配方，耗时约 0.73 秒和 5.35 秒。结果为光学模型预测。

### 汇总分支与后续计划

- 已核对 Gemini 各轮本地交付和 GitHub 上的阶段分支均为 `941f97e2` 的祖先。以此为基线汇总到 `SammFang/Samina-Studio`，加入 Antigravity 工作区六个已跟踪源码的 2D 选色快照。快照包含目标颜色 B、耗材可达色候选和配方截面条，原工作区文件保持原样。
- 对快照运行换色、三视图、耗材选色、候选存储与整盘预览的 Vitest 定向回归，共 **53 passed**。六个快照文件的 ESLint 与前端类型检查、Vite 构建通过，另对快照做了反向补丁检查。
- 右栏「全局／对象设置」已列为 R22 / P16 / A22，位于计划第 28 章。本轮只写规划。

## 2026-12-02 Wave 1–3 落地实施与验证记录（基于 `265b0619`，严格隔离 P05/P06）

- **执行分工**：Antigravity Gemini（Neon 负责核心架构、项目解析器与后端物理/API 实现；Hydrogen 负责前端 UI 组件、测试编写与回归执行）。
- **P05 / P06 零冲突守卫**：核对 `git status --short`，所有 P05（`ImageEditor*`、`colorQuickReplace/*`、`ColorPreview2D`、`LutColorGrid`、`MaterialColorPicker`、`PalettePanel`、`SelectionToolPicker`、`api/editor_project.py`、`core/selection_*`）与 P06（`core/color_allocation.py`、`core/image_processing.py`、`core/color_matching_hue_aware.py`、`core/material_recipe_refinement.py`、`core/material_dynamic_solver.py`）保护文件 **0 处改动**。
- **Wave 1（P16 / R22 / A22 右栏全局/对象双视图与参数继承）**：
  - 新增 `frontend/src/project/effectiveObjectParams.ts`（`FIELD_SCOPE_REGISTRY`、17 项可继承参数、`resolveEffectiveObjectParams`、`migrateLegacyProjectScopedSettings`、`buildSetGlobalObjectDefaultsCommand`、`buildSetObjectParameterOverrideCommand`、`buildClearObjectParameterOverrideCommand`、`buildSetPlateViewDisplayCommand`），并接入 `types.ts`、`document.ts`、`converterSettings.ts`、`editorBridge.ts`、`platePreview.ts`、`workspace.ts`。
  - 新增 `frontend/src/studio/InspectorScopePanels.tsx`，升级 `ObjectInspector.tsx`、`ObjectStackTab.tsx`、`StudioWorkspacePage.tsx`、`studio.css`、`translations.ts`：右栏顶部分段切换「全局设置 | 对象设置」，未选对象可直接编辑全局设置，对象设置标注「继承全局 / 对象覆盖」来源徽章并支持单字段与一键全部恢复继承，隐藏全局专属的视图显示（背景色/透明度）、镀层与整盘 Z 计划控件。
  - 验收覆盖：`effective-object-params.test.ts`（7/7）、`p16-inspector-dual-scope.test.tsx`（4/4）、`p16-a22-end-to-end.test.ts`（2/2，含 2 在盘 PNG+SVG + 1 待排对象、Undo/Redo、存档冷重开与旧项目等价迁移）、`effective-export-params-a12.test.tsx`（6/6）。
- **Wave 2（P08 / A11 Kubelka-Munk 二校 v2、只读 1–10 层对比预览与虚拟耗材实测晋升）**：
  - 后端：`core/single_stage/material_td_adapter.py` 新增并注册 `KubelkaMunkSecondaryAdapterV2`（`kubelka_munk_secondary_v2`, `2.0.0`），保留 75% Stage A 实测通道各向异性并按 Fresnel 边界 Kubelka-Munk 模型有界微调，100% 兼容旧版 `td_srgb_constrained_v1`；`core/single_stage/material_versions.py` 新增严格只读的 `preview_secondary_calibration` 与无损版本晋升 `promote_virtual_material_to_measured`（保留同一 `profile_id` 与虚拟 `v1` 历史，支持回滚/重激活）；`api/schemas/single_stage.py` 与 `api/routers/single_stage.py` 新增 `/secondary-calibration/preview` 与 `/promote-measured` 路由。
  - 前端：`frontend/src/api/{types,extractor}.ts` 补齐接口客户端；`MaterialLibraryPanel.tsx` 二校弹窗默认选用 `kubelka_munk_secondary_v2` 并支持提交前预览 1–10 层白/黑底对比色带与 $\Delta E_{00}$；新增 `p08-a11-version-upgrade-e2e.test.ts`（3/3）。
- **Wave 3（P11 / P12 / P07 收口）**：
  - `frontend/src/project/luminaCompatExport.ts` 补齐 4 级差异报告中的 P16 作用域继承展平（`convertible`）、全局视图显示参数与虚拟耗材来源元数据（`mustDrop`）；新增 `p12-persistence-compat-matrix.test.ts`（2/2）。
  - `frontend/src/studio/ModelTextureConversionPanel.tsx` 按选中打印机动态联动 `supported_nozzle_sizes`；新增 `p11-model-texture-device-selector.test.tsx`（2/2）。
- **实际运行命令与结果**：
  - `.\.venv\Scripts\python.exe -m pytest tests/test_p08_km_secondary_v2_and_promotion_unit.py tests/test_material_version_binding_unit.py tests/test_native_svg_adapter_unit.py tests/test_api_errors_unit.py tests/test_structured_logging_unit.py tests/test_logger_unit.py -q` → **116 passed**（exit 0）
  - `.\.venv\Scripts\python.exe -m pytest tests -m smoke -q` → **176 passed**（exit 0）
  - `.\.venv\Scripts\python.exe scripts/log_quality_check.py --mode fast` → **RESULT: PASS**（exit 0）
  - `cd frontend; corepack pnpm build; corepack pnpm lint` → **`tsc -b && vite build` 成功（2229 modules），`eslint` 0 errors**（exit 0）
  - `.\.venv\Scripts\python.exe scripts/run_vitest.py run src/__tests__/effective-object-params.test.ts src/__tests__/p16-inspector-dual-scope.test.tsx src/__tests__/p16-a22-end-to-end.test.ts src/__tests__/effective-export-params-a12.test.tsx src/__tests__/p08-a11-version-upgrade-e2e.test.ts src/__tests__/p12-persistence-compat-matrix.test.ts src/__tests__/p11-model-texture-device-selector.test.tsx` → **7 suites / 26 tests passed**（exit 0）
  - `git diff --check` → **0 errors**（exit 0）
- **边界说明**：
  - 上述 Wave 1–3 改动已分 3 个独立提交落库（Wave 1 `f48aa27a`、Wave 2 `a95c840a`、Wave 3 及本进度记录提交，未推送远程）；
  - Wave 4（P13 终局验收、A01–A22 全链路与 Bambu Studio 实切发布门禁）按规划等待协作者完成 P05 / P06 合流后执行。

### 2026-12-03 · P18 / R24 后端冷启动、资源回收与 Windows 运行时

- 冷启动在 Windows 11 build 26300、AMD64、31.2 GiB RAM、CPython 3.12.13 上测量。采用独立进程和随机回环端口，三次测量及额外一次 import trace。基线从 `ec129f7a` 导出的源码快照运行，最终检查时共享分支 HEAD 为 `f1ada5fc`。两者的后端源码提交差异仅涉及在 worker 内加载的 `core/svg_vectorizer.py`。探针改用短连接超时后，两侧均重新测量。
- `.scratch/cold_start_before.json` 的中位数为 **2.112 s**，`.scratch/cold_start_after.json` 为 **1.793 s**，降低 **15.1%**。启动链延迟加载转换协调器、网格流水线及动态耗材求解器，健康响应新增 `startup_stage` 和 `ready_ms`。
- 使用项目解释器运行 `scripts/check_backend_leaks.py`，十轮真实 API 矢量化及下载均成功。第 1/10 轮父进程 RSS 为 179404800 / 179576832 字节，worker RSS 为 91582464 / 92205056 字节。每轮临时文件仅包含还在 TTL 内的 SVG，数量随轮次从 1 增至 10。临时输入和关闭后的 worker 均为 0，源会话关闭后最终文件字节保持一致。完整采样见 `.scratch/p18-leaks.log`。
- `scripts/build_windows_backend_bundle.py --smoke-isolated --output-dir .scratch/windows-backend-p18` 退出 0。运行时含 11511 个文件，清单在 `.scratch/bundle_manifest.json`。随包 Python 从该目录启动，隔离宿主 Python 环境，`/api/health` 和 `/api/vectorize/defaults` 均返回 200，历时 **4.880 s** 并记录正常关闭。原生 SVG、材料采样自检及 FatCat、neroued 3MF、矢量化扩展导入均成功。详细输出见 `.scratch/p18-verify-bundle.txt` 和 `.scratch/p18-verify-native.txt`。

| 命令（Python 使用 `.\.venv\Scripts\python.exe`） | 退出码 | 结果 |
| --- | --- | --- |
| `scripts/profile_backend_cold_start.py --output .scratch/cold_start_after.json` | 0 | median=1.793s |
| `scripts/build_windows_backend_bundle.py --dry-run` | 0 | 11511 files |
| `-m pytest tests/test_backend_leak_guard_unit.py tests/test_windows_bundle_manifest_unit.py tests/test_api_errors_unit.py tests/test_structured_logging_unit.py tests/test_logger_unit.py -v` | 0 | 37 passed in 9.33s |
| `scripts/log_quality_check.py --mode fast` | 0 | RESULT: PASS |
| `-m pytest tests -m smoke -q` | 0 | 176 passed, 8481 deselected, 1 warning in 45.98s |
| `git diff --check`、`git status --short` | 0 | 无空白错误，文件留在工作树，暂存区为空 |

- 扩展检查 `-m pytest tests/test_worker_pool_unit.py tests/test_converter_generate_unit.py tests/test_health_lut_unit.py tests/test_vectorizer_unit.py tests/test_segmented_glb_unit.py -q` 为 **357 passed, 1 failed**（退出 1）。`TestWorkerVectorize::test_returns_expected_keys` 的形状数断言期望 2，实测 4。相同失败在 `f1ada5fc` 无改动源码快照复现。证据见 `.scratch/p18-verify-contracts.txt` 和 `.scratch/p18-verify-vectorizer-baseline.txt`。
- 初次尝试保留运行目录时，Windows 拒绝重命名；一次重试因自动审批用量限制未执行。最终直接组装至新目录并从该目录执行隔离冒烟成功。完整 A24 仍需干净 Windows 上的 NSIS 和便携 ZIP、窗口首帧、5+ 对象及 2D/3D 资源检查。

## 2026-12-04 · P05 / P06 Windows 测试分支

- 工作树 `.scratch/p05-p06`，分支 `codex/p05-p06-test-build`，基线 `42fb4263`。
- P05 在像素编辑中加入画笔与擦除。笔画按工作图坐标记录，支持冻结选区、笔画级撤销/重做、草稿恢复和一次性应用到对象。应用使用直通 RGBA，保留未涂改像素的透明度与色值。创建 SVG 位图副本期间切换对象或项目会阻止跨对象导入。
- P06 在两种模式中统一整色与蒙版约束的应用顺序，配方预算按实际不同配方计算。非法层数或不可用配方会报错。A08 合成基准使用同一脚本和候选，变更前后预算 4 的眼睛与头发 ΔE00 均为 36.672，灰阶预算 6 的渐变模式均为 0 次反转、阶调方差 1.85，原生 SVG 样例的眼睛与头发 ΔE00 均为 38.255。报告位于分支工作树的 `.scratch/p06-before.json` 和 `.scratch/p06-after.json`。
- 后端定向 pytest 共 210 项通过，覆盖双模式、API、选区、动态匹配、配方优化和 P03 材料分层。Stage A、动态候选缓存、原生 SVG 选区及 Windows 运行时清单的附加检查共 111 项通过。Electron `node --test electron/__tests__/*.test.cjs` 共 124 项通过。需要本机回环的检查已在允许监听的环境重跑，最初受沙箱限制的后台测试进程已停止。
- 前端 `scripts/run_vitest.py` 的 7 个指定测试文件共 98 项通过，详细报告见 `.scratch/p05-p06-release-vitest.json`。应用 TypeScript 检查和 pnpm/Vite 生产构建退出 0，构建仍有动态导入和大 chunk 提示。
- `scripts/build_windows_test_installer.py` 使用 Electron 44.9.3、Python 3.12 和 NSIS，生成工作区根目录下的 `.scratch/p05-p06-release/Samina-Studio-2.0.1-P05-P06-Test-win-x64.exe`（456,311,944 字节）。独立复算 SHA-256 为 `3024f755543c69c1f8bbcc709f316a68c0c61f70361a5d97934fd1e9422b35e6`，与构建产物的校验文件一致，详见 `.scratch/installer-release.log`。
- 用 7-Zip 解开交付安装包，以独立配置和仅含 Windows System32 的 PATH 启动其中的 Electron。工作台渲染就绪 **6.299 s**，`/api/health` 与 `/api/vectorize/defaults` 均为 200。通过 Playwright 导入 PNG，核对画笔、撤销、重做、擦成透明和应用后的实际 RGBA。测试 Electron 与后端已关闭，回环端口 8001 的健康检查已无法连接。记录见 `.scratch/desktop-from-installer.log`。
- 实施范围仍待补足原生 SVG 裁剪、旋转和翻转，以及 P05/P06 合流后从实际局部配方提交到 3MF 的实切复核。本轮未做实体打印或完整 A24 发布验收。

### 项目 README 重写

- 中英文首页改以 Samina 的位图与 SVG 混排、对象编辑、颜色与分层检查、`.samina.json` 和整盘 3MF 为使用主线。源码安装指向 Samina 仓库，Windows 安装说明以本测试分支为范围。上游署名、许可和图片来源保留在末节。
- 两版各核对 16 个已跟踪的本地链接或资源，核验 UTF-8、PowerShell 示例语法、双语安装命令一致性及包管理器版本。暂存差异空白检查通过。本轮仅修改文档。

## 2026-12-04 · 合流 P05/P06 至 `main` 与收口推进（原生 SVG 几何编辑 + 清理废弃 `CreativeCustomPage`）

- **主分支合并与既有改动保护**：
  - 将 `main` 工作区既有未提交变更独立提交保护：`3063087c`（P18 后端冷启动/泄漏验证记录）与 `3b8007ee`（工作台对象预览卡片、文件替换与工具栏直接导入）。
  - 执行 `git merge --no-ff codex/p05-p06-test-build` 合入 `main`（`05f290b9`），完整保留双边 `docs/samina-refactor-progress.md` 与 `frontend/src/i18n/translations.ts` 变更。
- **P05 收口 — 原生 SVG 裁剪、旋转与翻转（`d973b75a`）**：
  - 在 `frontend/src/studio/imageEditorProcessor.ts` 新增纯矢量变换 `transformSvgGeometry` 与 `renderEditedSvgWithMetadata`，按与位图一致的顺序（CW 90/180/270° 旋转 → 水平/垂直翻转 → 归一化裁剪）输出原生 SVG（保留非零 `viewBox`、原始矢量路径与孔洞，裁剪时生成无冲突 `<clipPath>`），并继续严格拒绝向 SVG 写入像素调色/曲线/画笔/选区修改。
  - 在 `frontend/src/project/workspace.ts` 的 `applyImageEdit` 中接通原生 SVG 几何提交、物理尺寸（mm）按旋转与裁剪比例同步更新及项目级撤销/重做；若 SVG 已有局部编辑检查点则强制走 `confirm-clear` 确认策略。
  - 在 `frontend/src/studio/ImageEditorWorkspacePage.tsx` 为 SVG 开放「裁剪与几何」工具、交互式裁剪框、实时矢量预览、前后对比、局部撤销/重做与应用，同时保持像素调色/曲线/色阶/画笔禁用及位图副本保护横幅。
  - 新增 `frontend/src/__tests__/image-editor-svg-geometry.test.tsx` 覆盖纯矢量变换、像素编辑拒绝、UI 裁剪旋转翻转应用与项目撤销恢复。
- **P13 收口 — 清理废弃 `CreativeCustomPage` 与死路由（`bbf2b9c6`）**：
  - 删除 `frontend/src/studio/CreativeCustomPage.tsx` 与 `frontend/src/__tests__/studio-creative-page.test.tsx`，移除 `App.tsx`、`TabNavBar.tsx`、`widgetStore.ts`、`types/widget.ts` 中不可达的 `creative-puzzle`/`creative-relief`/`creative-cloisonne` 路由，保留右栏「高级设置」仍在使用的 `creativeDraftStore.ts`。
- **实跑验证证据（基于最终代码 HEAD `bbf2b9c6`）**：
  - 后端定向：`.\.venv\Scripts\python.exe -m pytest tests/test_color_allocation_modes_unit.py tests/test_editor_project_unit.py tests/test_svg_refactor_baseline.py tests/test_p08_km_secondary_v2_and_promotion_unit.py tests/test_backend_leak_guard_unit.py tests/test_windows_bundle_manifest_unit.py -q --basetemp=.scratch/pytest-postmerge-01` → **100 passed**（exit 0）。
  - 后端 smoke：`.\.venv\Scripts\python.exe -m pytest tests -m smoke -q --basetemp=.scratch/pytest-postmerge-smoke` → **176 passed**（exit 0）。
  - 已知既有基线说明：`tests/test_vectorizer_unit.py::TestWorkerVectorize::test_returns_expected_keys` 在 `42fb4263`（`neroued-vectorizer v0.3`）后仍复现 `assert 4 == 2`（其余 17 项通过），本次未改动其断言。
  - 日志检查：`.\.venv\Scripts\python.exe scripts/log_quality_check.py --mode fast` → **RESULT: PASS**（exit 0）。
  - Electron：`node --test electron/__tests__/*.test.cjs` → **124 passed, 0 failed**（exit 0）。
  - 前端构建与检查：`tsc -b --pretty false` 退出 0；`vite build` 退出 0（2235 modules）；定向 `eslint` 0 errors（`ImageEditorWorkspacePage.tsx:2207` 存 1 条既有 warning）。
  - 前端综合 Vitest（13 文件，报告 `.scratch/postmerge-vitest.json`）：`success=True`，**72/72 passed**（exit 0）。
  - `git diff --check` 退出 0。
- **仍待完成的发布边界**：
  - 从桌面编辑器提交局部配方 → 重算 → 导出 3MF 的 Bambu Studio 实切复核；
  - `A01–A23` 完整终局门禁（`run_full_tests.py` + `log_quality_check.py --mode full`）及干净 Windows 机器上的 A24 双产物（NSIS + 便携 ZIP）冷启动与泄漏验收。

## 2026-12-05 选择性整合 Lumina-Layers

工作区为 `D:/CodePrograms/Samina`，分支为本地 `main`，原 HEAD 为 `3873f496`。实际抓取 `upstream/main` 至 `81bac6dc`，远程 Samina `main` 查询结果为 `42fb4263`。从共同祖先 `1308c06f` 核对了 79 项上游主线提交的范围，并复核所选补丁与 Samina 当前实现的接口差异。以下提交的 `Upstream-commit` 尾注逐一记录来源。

| 本地提交 | 上游范围与落地行为 |
| --- | --- |
| `741e316e` | #322 的工作进程协调目录恢复及回归测试。 |
| `bbe02569` | #303 的孤立像素清理与有界 RGB 计数、#320 的 RGB 打包和提前结束计数、#358 的分块量化和 3MF 封面复用、#361 的稀疏网格边拆分。保留 Samina 的 P06 颜色约束、掩码与物理 Z 逻辑。 |
| `c9e30f15` | #362 的色卡显示网格、材料配方、重置基线和高度身份对齐，测试使用 Samina 的会话关闭接口及既有调色板协议。 |
| `7f5305fc` | #298 的 3D 手势生命周期、#345 的 Vite 6.4.6、#355 的 LUT 异步竞态及缩放输入检查、#359 的浮雕垂直台阶和透明区域处理。 |
| `ee2aae09` | #312 的 30%–180% 界面缩放档位和 125%/175% 迁移、#365 的设备缩略图透明边裁切。设备素材接口新增可选 `trim` 参数。 |

已有实现继续沿用 Samina 的矢量化 0.3 双版本支持、SVG 裁剪旋转、耗材色域和多对象项目流程。#353 的桌面启动修复此前已由 `d56bd552` 引入。本轮暂缓上游便携项目结构、30 层耗材及库迁移、景泰蓝重构、正面朝上导出、FatCat/切片器模板换代、浮雕侧壁耗材着色和上游社区/发行改动。#361 的目录预热重试依赖上游独立 Hook，本轮仅取网格修复。矢量化 0.3 继续兼容旧运行时，未提高最低版本。

- Python 3.12 定向 `pytest`（`--basetemp=.scratch/pytest-upstream-final`）497 通过、6 跳过，退出 0。跳过项需要 POSIX RSS 或可删除已打开的锁文件。测试覆盖栅格和原生 SVG、动态材料、工作进程、日志、色卡 API、3MF 读回、物理边界及关闭源会话后的下载。
- 前端定向 `scripts/run_vitest.py run …` 11 个文件、236 项通过，报告 `.scratch/upstream-20261205-vitest.json`。变更文件 ESLint、固定版本 pnpm 冻结安装及 `corepack pnpm build` 均退出 0。
- `scripts/run_smoke_tests.py` 使用临时 PATH 垫片调用固定的 pnpm 10.33.2，并以 UTF-8 捕获输出，完整门禁退出 0。后端 smoke 176 项通过，前端 smoke 与全局 ESLint 退出 0。全局 ESLint 为 0 错误、124 条警告，完整输出见 `.scratch/upstream-20261205-smoke-final.log`。
- Electron `node --test electron/__tests__/*.test.cjs` 125 项通过，退出 0。使用本机回环环境运行健康探针用例。
- `scripts/log_quality_check.py --mode fast --output .scratch/upstream-20261205-log-audit.json` 为 PASS，退出 0。
- `git diff --check` 和各批次暂存区检查退出 0。
- `profile_stage3.py` 因缺少历史样图 `TCT.jpg` 退出 1，历史性能差异未量化。新网格测试验证了稀疏路径的输出一致性和内存上界。本次未运行 Bambu/Orca 实切、实物打印或全量回归。文件占用已释放，提交仅在本地。

## 2026-12-05 正面朝上、耗材预览及对象编辑

本地 `main` 自 `f20d62e6` 开始，代码提交为 `38a561d2`。上游来源为 #364（`3f25b8eb`）和 #360（`14f3e8a1`）。

- 全局打印结构新增 `Single-sided face-up`。位图、原生 SVG、整盘物理 Z、耗材堆叠及切片层高沿用 Samina 的整数微米计划。朝上模式底板贴打印床，光学层反向铺在其上，正面图案在 XY 上保持可直接观看的方向。
- 浮雕与快速 3D 预览使用已提交配方中的光学层和实际耗材色，并着色底板。侧壁请求由会话、编辑内容版本与底板槽确定；编辑切换期间显示原有预览，完整生成模型使用其导出材质。
- 矢量化参数在项目内共享，结果仍按对象和工作图归属。调色、色阶、曲线和几何设置可继承到其他未编辑对象，笔画、选区和独立历史按对象保留。批量矢量化冻结参数、原位替换可安全转换的位图并保留当前选择，逐个处理成功结果，跳过已有待处理编辑的对象和原生 SVG。
- SVG 可下载及平移缩放，有来源位图时可做分屏对照。回退优先恢复项目内保存的原位图，导入的原生 SVG 可直接栅格化为位图。量化可设置长边与色数上限。原位替换保持物理尺寸，位图源随项目归档保存。
- 排版选中对象在当前画布最后绘制。虚线选框使用圆形控制点，边缘悬停、聚焦或操作时显示尺寸和角度，读数保持水平并留出与选框的间距。

### 验证记录

- Python 3.12 定向 pytest（`.scratch/pytest-dec05-face-up`）143 通过，退出 0，覆盖侧壁传输、真实位图与 SVG 网格、3MF 物理边界及层高范围。扩大回归中 5 项失败已用 `git archive f20d62e6` 的原始源码独立复现。
- Vitest 编辑和预览主回归 161 通过，设置/配方/物理堆叠 110 通过，最终编辑器和选框相关 85 通过。报告为 `.scratch/dec05-editor-orientation-final-vitest.json`、`.scratch/dec05-settings-plan-vitest.json` 与 `.scratch/dec05-final-ui-vitest.json`，套件之间有重叠。
- `corepack pnpm build`、`tsc -b`、`scripts/run_smoke_tests.py` 与 `git diff --check` 均退出 0。Smoke 后端 176 通过，完整 lint 0 错误、123 条警告。
- Bambu Studio CLI 对 P1S 0.4 mm 的两份正面朝上样件切片均退出 0，位图与 SVG 的实际 G-code 层高顺序同为 `0.20 / 0.20 / 0.20 / 0.08 / 0.08 mm`。H2D 双喷头样件虽然生成了 G-code，但被切片器以禁印区域错误 `-102` 拒绝。记录在 `.scratch/dec05-face-up-slices/`。未进行实体打印。
- Chrome DevTools 隔离上下文验证选中对象为最上绘制对象，悬停读取 `99 × 82.5 mm · 19°`，确认读数与虚线不相交。截图 `.scratch/dec05-layout-selection.png`。专用 Vite `127.0.0.1:4199` 已停止，浏览器验证页已关闭。

文件占用已释放，提交仅在本地。

## 2026-12-06 · P18 / R24 前端冷启动、2D/3D 交互渲染与零资源泄漏性能优化

本轮在本地 `main`（基线 `3998855d`）围绕 P18 / R24 / A24 的前端与 Electron 性能瓶颈实施针对性优化，改动保留在工作树未提交、未推送。

### 核心优化项

1. **前端代码分割与首屏冷启动瘦身**：
   - `frontend/src/App.tsx`：将非首屏必需的重型板块与弹窗全部改为 `React.lazy` + `<Suspense>`（含 `Scene3D`、`WidgetWorkspace`、`ImageEditorWorkspacePage`、`CalibrationPanel`、`ExtractorPanel`、`ExtractorCanvas`、`GradientCardGeneratePanel`、`MaterialLibraryPanel`、`MaterialCloudSyncPanel`、`MaterialEntryViews`、`MaterialRecipeViews`、`LutLibraryPanel`、`LutManagerPanel`、`LutCloudSyncPanel`、`LutDetailsPanel`、`LutComparePanel`、`FiveColorQueryPanel`、`SettingsPanel`、`WorkshopPanel`、`BugReportModal`、`AnnouncementDialog`、`ColorcheckerConfirmDialogExtractor`、`NativeMaterialSelectionDialog`）。
   - `frontend/src/components/LutDetailsPanel.tsx`：将 `LabPointCloud3D` 改为 `React.lazy`，消除 Vite 静态+动态导入冲突警告。
   - `frontend/vite.config.ts`：配置 `build.rollupOptions.output.manualChunks`（拆出 `vendor-react`、`vendor-three`、`vendor-motion`、`vendor-cropper`），无循环 chunk 警告。
   - **实测产物瘦身**：主入口 `dist/assets/index-*.js` 从 **4,424.55 kB（gzip 1,265.33 kB）** 降至 **1,857.17 kB（gzip 543.77 kB）**，首屏主包体积缩减 **58.0%**（Three.js `1,072.18 kB`、图像编辑器 `131.36 kB`、`Scene3D` `122.69 kB` 等均独立按需分包）。
   - `frontend/src/components/Scene3D.tsx`：增加 `hasActivatedPreview` 延迟挂载，默认处于 2D 排版视图时不创建 WebGL `<Canvas>`，首次切入 3D 预览后才挂载并在切回 2D 时以 `frameloop="never"` 挂起复用。
   - `frontend/src/App.tsx`（`AppReadiness`）：首次连接后端前采用 250ms 起步、最高 1000ms 的快速退避探测，连接成功后恢复 5000ms 后台心跳。
2. **Electron 冷启动探测优化**：
   - `electron/main.cjs`：`waitForHealth` 与 `waitForPort` 由固定 500ms 轮询升级为自适应快速起步（前 2s 为 100ms、2–5s 为 200ms、之后 500ms），减少后端就绪后的无效等待。
3. **2D 排版画布高频交互优化（5+ 对象 / 大画幅）**：
   - `frontend/src/studio/ProjectLayoutCanvas.tsx`：`Artwork` 以 `React.memo` 隔离（仅依赖 `assetId` / `widthMm` / `heightMm`），拖拽移动其他对象或缩放画布时不触发图片重渲染与 Blob URL 重建；`Intl.NumberFormat`、`objects`、`paintedObjects`、`outOfBounds` 与 `inspectLayout` 全部 `useMemo` 拆依赖，缩放/平移时零碰撞重算；对象拖拽与中键平移 `pointermove` 接入 `requestAnimationFrame` 合帧并在 `pointerup`/`pointercancel`/卸载时准确 flush 或取消。
4. **3D 整盘预览 GLB 缓存淘汰与零资源泄漏硬化**：
   - `frontend/src/project/platePreview.ts`：新增 `registerReleasedPlateGlbListener`，在 `setProjectScope`、`upsertEntry`、`patchEntry`、`removeEntry`、`pruneToObjects`、`resetAll` 六条路径中精确通知已淘汰且不再被 `entries` 或 `converterStore` 引用的 `previewGlbUrl`。
   - `frontend/src/components/PlatePreviewModels.tsx`：注册 `registerReleasedPlateGlbListener((url) => useGLTF.clear(url))`，并在 `useSlabTextures` 卸载清理时同步置空 `img.src`，防止连续切换项目或刷新预览导致 Three.js GLTF 缓存持续累积。

### 验证记录

- 前端生产构建（`node node_modules/vite/bin/vite.js build`）：退出 **0**（2241 modules，0 circular chunk warnings，主包 `4,424.55 kB → 1,857.17 kB`）。
- TypeScript 与 ESLint（`tsc -b --pretty false` + 变更 8 文件 `eslint`）：`tsc=0`、`lint=0`（0 errors，仅 `LutDetailsPanel.tsx` 存 6 条既有 `react-refresh` warning）。
- 前端 Vitest 定向回归（含新增 `perf-leak-regression.test.tsx` 10 轮×6 对象项目切换零 Blob URL/GLB/Session 泄漏与 20 次高频缩放零重建回归，报告 `.scratch/p18-perf-vitest-final.json`）：`success=True`，**71 passed、0 failed、16/16 suites**。
- Electron 全量单测（`node --test electron/__tests__/*.test.cjs`）：退出 **0**，**125 passed、0 failed**。
- `git diff --check`：退出 **0**。
- **未运行项说明**：当前沙箱内 `.venv` 指向工作区外部 Python 运行时，本轮未在沙箱重跑后端 `pytest`（本轮零 Python 代码改动）；干净 Windows 环境下的 NSIS + 便携 ZIP 双产物构建与整机实测冷启动/内存曲线仍为 A24 最终发布门禁待执行项。

### 2026-12-06 追加 · 后端零风险性能优化与 Samina Studio 品牌视觉/贴花落地

1. **后端零算法变动性能优化**：
   - `api/file_bridge.py`：以 `importlib.util.find_spec` 延迟加载 `pillow_heif` 与 `rawpy`（仅在真实解码 HEIC/RAW 时加载 C 扩展，保留 `HAS_HEIF` / `HAS_RAW` / `RAW_DECODE_ERRORS` 契约）；本地回环流式 GLB gzip 压缩级别由 `6` 降至 `3`；`_guess_media_type` 映射表提为模块级常量 `_MEDIA_TYPE_MAP`。
   - `api/app.py`：注册 `GZipMiddleware(minimum_size=1024, compresslevel=4)` 压缩大 JSON/SVG 响应（自动跳过已有 `Content-Encoding` 的流式 GLB）；将 `run_startup_cleanup(feedback_root)` 移入后台 `asyncio.to_thread` 任务，不阻塞冷启动；FastAPI title 更新为 `Samina Studio API`。
   - `core/single_stage/material_files.py`：`_json_clone` 改为针对 JSON 基础类型的递归容器拷贝，避免耗材库缓存命中时重复 `json.loads(json.dumps(...))`。
2. **应用图标、页面 Logo、顶栏贴花与品牌更名**：
   - 应用图标（图二）：替换 `electron/assets/icon.png` 并生成标准 256×256 RGBA ICO 覆盖 `icon.ico` 与 `frontend/public/favicon.ico`。
   - 页面内 Logo（图一）：写入 `frontend/public/samina-logo.png` 与根目录 `logo.png`，替换 `App.tsx`（左上角导航栏与启动等待页）、`AboutDialog.tsx`、`TutorialWelcomeDialog.tsx` 与 `bedPlatformTexture.ts`，并在浅色主题自动反色为炭黑、深色主题保持纯白。
   - 顶部导航栏贴花（图三）：写入 `frontend/public/samina-header-decal.png`，以 `pointer-events-none select-none` 弹性放置在 `<header>` 单行左对齐模式下主导航右侧与右侧工具按钮之间的空白区域（不干扰 `useHeaderNavFit` 宽度测量与窗口拖拽）。
   - 品牌更名：将 `frontend/index.html`、`frontend/src/i18n/translations.ts`、`electron/main.cjs`、`electron/application-menu.cjs`、`electron/splash.html` 及对应测试中的用户可见 `Lumina Studio / Lumina Studio 2` 统一更新为 `Samina Studio`，保留指向原 Lumina Studio 文档与官方问题收集服务的引用。
3. **验证结果**：
   - 前端：`tsc -b --pretty false` 退出 `0`、`vite build` 退出 `0`（2241 modules，主包 `1,857.75 kB`）；Vitest 定向套件（`App.test.tsx`、`layout.test.tsx`、`AboutDialog.test.tsx`、`perf-leak-regression.test.tsx`、`app-tabs.test.tsx`、`health-status.property.test.tsx` + 复跑 `bedPlatformTexture.test.ts`）全部通过（0 failed）。
   - Electron：`node --test electron/__tests__/*.test.cjs` **125 passed, 0 failed**（退出 `0`）。
   - 后端：定向 `pytest`（6 文件）**295 passed**；`pytest -m smoke` 175 passed + 更新 `tests/test_api_app_unit.py` title 断言后 `test_api_app_unit.py` **18 passed**；`scripts/log_quality_check.py --mode fast` **RESULT: PASS**；`scripts/profile_backend_cold_start.py` 中位数 **1.795 s**（`.scratch/cold_start_p18_opt2.json`）。
   - `git diff --check` 退出 `0`。

## 2026-12-09：#383 / #390、可打印掐丝及 30 层叠色

公开 Samina `main` 基线 `c569f3d9`。只移植 Lumina #383、#390、#286 的相关改动，不引入 #387，不替换 Samina 自研矢量化或整盘排版，不动上游 PR #369。

- **#383：** 合包优先使用明确料槽映射；分开保留真实底板、丝线等辅助耗材；GEOS 联合失败时才启用修复。原生 SVG 隔离重试仅处理非渲染元数据并保留画布及未知元素，兼容锁定的 `lumina-svg-core 0.3.4`。真实 P1S 双分件样例核对了两类底板及七个料槽，Bambu Studio 02.09.02.65 切片成功且无盘面告警。宽回归中的 20% 底板填充和对象层范围断言也在原基线复现。
- **#390 与掐丝：** 兼容 `manifold3d 3.5.5` 和 `4.0.0`，不改默认依赖选型。掐丝取实际色块边界，GLB 与 3MF 使用同一根丝网格，缺失有效丝线报错；高保真、像素以及将 SVG 按高保真输入的运行路径已验证。原生矢量与 5 色扩展直接给出兼容性提示，不新增自定义丝图。两份由 Samina 生成的原始 X2D 0.4 mm 3MF 在官方切片器以 0.08 mm 层高通过，独立 Wire 料槽有正的模型耗材、所有部件均封闭且体积为正；未实际打印。
- **#286 与滑条：** 保留 10 层默认限制和不变的低层求解/缓存契约；解锁可到 30。固定、动态上下限和模型贴图的滑条采用对数拖动，方向键及文本输入保留整数精度。深层明确设置随配方恢复，旧配方不隐式解锁。原生 SVG 的固定 30 与动态 29–30 完成真实 HTTP 预览、3MF 生成及关闭源会话后下载；X2D 0.2 mm / 0.04 mm 切片成功、无盘面告警。30 指光学叠色层，底板另计。0.4 mm H2D / 0.04 mm 样例被其切片器路径检查拒绝，未作为可打印验证。

## 2026-12-10 后端并发与整盘导出

基线 `8356d7ea`，分支 `Samm-Fang/perf/backend-parallel-export`。原 checkout 的 Git 引用写入受限，因此从该提交建立独立本地 checkout。落盘与合包用同一个受版本管理的变更集，工作区共享索引由原协作者继续管理。

- 普通桌面的默认上限为 4，大核数机器可随有效逻辑 CPU 数扩展到 8。使用 `LUMINA_MAX_WORKERS=8` 可在 16 逻辑核机器启用八进程。worker 按活跃任务数分配 OpenCV 线程。大批量 KDTree 色彩查询使用现有的自适应并行预算，量化缓存采用加锁发布。
- 整盘导出复用每个对象的一次 3MF 源解析，跳过整盘响应不使用的配方和 3D 预览，并在后台线程完成解析、合包和告警读回。单件位图与原生 SVG 导出的磁盘文件名加入唯一后缀，文件名解析兼容旧格式。网格只有一个六连通分量时跳过分量间接触计数。
- `LUMINA_OPENCL_BILATERAL=1` 为至少 100 万像素的位图双边滤波启用实验性 GPU 路径，驱动不可用或执行失败时回退 CPU。默认采用 CPU。本机 RTX 4080 SUPER 的 2048 × 2048 照片样本中，两者有 26 个通道值相差 1，最高差值为 1。传输计入时间，热态 84.47 → 10.31 ms，首次 OpenCL 调用 918 ms。网格构建与 3MF 编码仍在 CPU 执行。

### 验证

- `profile_stage3.py --image test_images/photo.jpg --lut lut-preset/Custom/lumina_lut.json --width-mm 90 --skip-markdown` 对原提交与当前分支分别跑三次。最终串行测量的热态中位数 17.49 → 17.05 s，`check_perf_regression.py` 的冷、热门禁均通过。曾在并行执行测试时出现性能门禁失败，最终结果采用无并行测试的复测。当前测量与仓库历史基线是不同样本。
- 用同一对源 3MF、同样的布局和目标切片器测合包阶段，预读、槽位对齐、写包热态中位数 2.147 → 1.308 s。通过 ZIP 检查，构建变换和八份网格 XML 一致。整盘 API 回归读回世界坐标、源槽位、原生 SVG 与位图混排，也验证了关闭源会话后下载。
- 8 张 40 mm 位图同时交给真实进程池，比较原基线 4 worker 和当前分支 8 worker。第二、三批的中位总耗时 5.19 → 3.01 s，中位排队 1.28 s → 2.3 ms，匹配像素 SHA-256 与各耗材网格顶点和面数量一致。首批量化未命中时为 25.94 → 38.52 s，S02 单项剖析显示 OpenCV K-Means 占主要开销，因此 16 逻辑核保留 4 worker 的默认值。最终默认配置复测冷、热分别为 25.81 s、5.27 s。
- 定向后端两组共 714 项通过，另有 7 项 worker 容量与启动检查通过。已有的 10 个生成断言失败可在 `8356d7ea` 复现，涉及底板填充和批量 SVG 尺寸。worker 日志断言重复记录也在基线复现。普通 Windows loopback `socketpair` 在测试环境卡住，涉及 ASGI 的定向测试使用临时进程内事件循环适配，业务生成和 3MF 读回仍执行实际代码。适配后的后端 smoke 为 175 通过、6 个拼图稀疏填充断言失败，6 项均在基线复现。最后复核 36 项导出和启动检查、43 项调度和容量检查通过。未运行前端 smoke 与真实切片器实切。

## 2026-12-10 GPU 量化与网格计数

从 `670d5e94` 继续在 `Samm-Fang/perf/backend-parallel-export` 上开发。使用系统 OpenCL GPU 驱动与 OpenCL C 1.2 内核。运行时按进程复用编译结果，每个任务独立拥有命令队列与缓冲区。默认使用 CPU，驱动或内核失败时回退原实现。

- `LUMINA_OPENCL_COMPUTE=1` 同时启用非 LUT 约束的位图 RGB K-Means 和网格斜向接触计数。可通过 `LUMINA_OPENCL_KMEANS`、`LUMINA_OPENCL_MESH_CONTACTS` 单独覆盖。此前双边滤波继续使用 `LUMINA_OPENCL_BILATERAL`。
- 至少 65,536 个有效像素、8 至 256 色的非约束量化可用 GPU。距离、像素分类、簇统计和大图回填在 GPU 执行。小样本初始化、中心更新和候选选择在 CPU 执行。CPU 和 GPU 使用不同的缓存键，回退不会把 CPU 输出当作 GPU 输出缓存。透明区域和 30 层耗材光学模型沿用原路径。
- 网格阶段对 200 万到 1600 万体素的六连通标签统计边和点接触，内核逐平面处理非均匀 Z 层宽。顶点、面、连通分量与 3MF 编码仍使用原路径。GPU 统计具有整数等价性。
- RTX 4080 SUPER 的 588 万体素样本加入设备传输后约 94.4 → 3.4 ms，并与 CPU 的边、点计数逐项一致。实际网格集成测试对比的顶点、索引面和统计也一致。

### 验证

- RTX 4080 SUPER 实测 400 × 400 照片、64 色、每次清量化缓存，CPU 用 4 线程。原量化为 12.475 s，GPU 首次 1.103 s、后续中位 0.300 s。以原图为目标的 RGB 重建平方误差约 +0.11%，两套调色板会选出不同的色值。
- 同一 4 worker 进程池并发提交 8 件 40 mm 位图，首批完整导出 25.60 → 9.22 s，后两批缓存命中后的中位 5.24 → 5.53 s。CPU、GPU 各自跨 worker 指纹一致。48 个 3MF 均通过 ZIP CRC 检查，两版样本的料槽与世界坐标范围一致。
- `profile_stage3.py` 对 90 mm 照片样本跑三次，使用 `check_perf_regression.py` 检查。CPU 路径的热态门禁通过，冷态 Python 峰值内存样本 242.98 → 311.17 MiB 触发 WARN。首轮 GPU 量测遇到本轮源码变更后的 Numba 重新编译，复测前后保留其磁盘缓存。复测启用 GPU 后，整个导出首轮 22.43 → 23.11 s，热态中位 17.17 → 19.93 s，S07 14.14 → 16.76 s 触发 WARN。GPU 调色板改变了该样本后续的网格工作量。需要固定既有的色彩分配时可单独开启整数接触计数。
- 定向回归 135 通过、3 跳过。1 项 S07 日志条数断言失败在 `8356d7ea` 同样复现。日志和 API 错误单测 21 通过，预览与生成的 fast 日志门禁通过。ASGI 测试使用临时进程内事件循环适配。此次检查了真实 3MF 读回与校验，未做切片器实切。


## 2026-12-13：独立审查，工程保存与整盘生成

基线 `50ee6e6`（Samina Studio v2.0.1-samina.5），源码截止 `5b9ca42`。范围是工程数据、整盘生成、耗材预检与模型贴图；未替换独立矢量化、移植上游实现或重写单件几何管线。

### 已复现与修复

- **工程保存 / 恢复**。打开 B 在恢复设备配置时出错，会使仍显示的 A 借用 B 的保存目标。路径绑定现在随文档提交；另存为成功但旧桥未回传文件元数据时，下一次保存重新询问。Electron 在临时文件同步完成之后、替换之前核对哈希与修改时间，覆盖写入期间的外部修改；这不是文件系统级比较交换。只有贴图模型、没有图片对象和历史的工程也写恢复点。
- **导出有效性**。对象任务和整盘下载共用生成输入定义，独立参数覆盖、颜色编辑一并纳入，排除未提交工具草稿。仅任务状态、选择或保存标记变化时跳过全盘序列化。验证了单独改某一非活动对象的覆盖值后，旧链接失效，下一次导出实际提交 17 色。
- **整盘事务**。预检对每个对象只冻结一次；提交工作前、工作完成后以及合包前后核对内容和选区版本。排队中发生编辑或合包过程中发生变化时，整盘作废，拒绝发布过期结果。取消后停止分发，等在途工作交还临时文件再清理。临时源会话关闭不撤销已生成的最终下载。
- **预检 / 布局**。共享设备校验通过后，只在本次请求内复用完全相同、已经成功的原生耗材校验。键包含设备档案和有序完整原生请求；同名异色仍单独校验。将画布、槽位、空间变换和合包移到 `plate_layout.py`，用类型化对象代替多层字典；每件解析一次画布。路由保留快照、调度、清理和下载登记。
- **贴图生成**。未传填充率时，用贴图所需的实心底板而非普通对象的 96%；显式 20% 或 96% 仍返回 422。两项画布测试明确传前端已有的实心参数，另加省略、显式实心、显式稀疏用例。

### 复核与边界

- Python 3.12.16、CPU。独立基线与候选运行 `python -m pytest -q`，文件范围为 `tests/test_{*plate*,*puzzle*,*3mf*,*samina*,*worker*,*export*,*project*,*generate*}.py`（同一文件只统计一次）。基线 1,376 项 / 65 失败；候选 1,385 项 / 62 失败，没有新增失败名。转绿 3 项包含 1 项默认实心修复、2 项上述测试前提改正。未将其描述为三项各自独立的产品修复。
- `python scripts/run_vitest.py run --maxWorkers=3`：基线 4,406 项 / 24 失败；候选 4,411 项 / 25 失败，其中 24 项与基线相同，另有一项云端材料侧栏找不到列表项，单文件复跑 28/28 通过。另一次 4 worker 并行负载下多出 3 个界面失败，相关两文件单 worker 复测 84/84。变更涉及的六个前端文件 ESLint 通过，`cd frontend && corepack pnpm build` 通过，有既有大分包提示。Electron `node --test electron/__tests__/*.test.cjs` 133/133。真实磁盘上的中文文件名双对象 .sami 验证原地保存、外部冲突、另存为、重新打开和零残余暂存文件；非 Windows 安装器验证。
- `python scripts/run_smoke_tests.py`：两版均为后端 175 通过、6 失败，均为同一组拼图实物配置断言（20% 全局/局部语义），脚本在此停止。其余遗留失败包括拼图/旧测试 LUT、批量图形尺寸与旧 UI 断言，未以放宽断言掩盖。
- 两版使用 `python api_server.py` 和实际进程池，分别并发导出两盘同名 PNG + 原生 SVG（第二物体转 35°，另一盘整体平移 10 mm），关闭源会话后再下载。ZIP 完整，网格顶点与三角面哈希、变换、四色、挤出机分配、警告逐项相同。候选样件经 Bambu Studio P1S 0.4 mm、0.08 mm 层高切片，退出 0，9 层，四个料槽均有耗材用量。未实打、未验证 GPU。
- 四件同材质 20×10 mm 合成件，FastAPI TestClient、真实几何与写盘、进程池替换为进程内调用，预热两次后计时七次。提取布局模块之前的生成请求中位数 2161.13 → 1288.54 ms（约 -40%），不含下载与切片。最终源码固定同一颗 CPU 并反转顺序，基线 2100.93 ms → 候选 1324.95 ms（约 -37%）。四件相同输入的材料校验由 5 次变成 1 次。另用四个 12 MiB 受控数组、替代几何和合包，仅记录累计快照复制量 96 → 48 MiB，并非进程峰值内存。仓库未附默认 TCT.jpg，改用 `scripts/profile_stage3.py --image test_images/simple_shapes.png --lut lut-preset/bambulab/bambulab_pla_basic_rybw.npy --width-mm 60` 输出到隔离位置，经 `scripts/check_perf_regression.py` 对照。共享多核首轮 WARN，两次复跑出现 FAIL；固定同一 CPU 正反序分别 1.594 → 1.559 s、1.491 → 1.499 s，均通过。此栅格单件脚本载入的 110 个项目 Python 文件逐个哈希相同，未测到整盘路由，不据此推断单件或并行端普遍提速。
- **待决策**：`3d6a861` 已改为全局实心、较粗底层单独调填充。复核锁定 0.08 / 0.20 mm 的 3MF 时，15% 与 96% 分别只出现在粗层区间，前端仍会阻止带稀疏参数的锁定 Z 导出。OrcaSlicer A1 mini 0.2 mm 关闭底板层高修改器，设置 25% 后无高度范围并保持全局 100%。是否要允许仅改变填充而不改变层高，需要独立产品决策；本次不改变现有物理输出原则。
