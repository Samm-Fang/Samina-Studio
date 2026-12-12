# Samina Studio 重构实施计划

> **文档定位与当前基线（2026-12-02 对齐更新）**：本文为 Samina Studio 的**现行单一权威实施计划**。当前活动分支为 `Samm-Fang/feat/virtual-materials-gamut-redesign`（HEAD `adfd6b74`，工作目录 `D:/CodePrograms/Samina`，公开仓库 `Samm-Fang/Samina-Studio`，上游 `lumina-layer-studio/Lumina-Layers`，前端包版本 `2.0.1`）。
>
> **当前全盘状态**：
> - **已完成并经自动化/实切验证**：`P00–P04`（基础架构、状态事务、桌面三栏外壳与统一 Z 计划）、`P07`（8 阶段原生 SVG 可靠性）、`P08`（材料版本绑定 + `kubelka_munk_secondary_v2` 物理二校 + 1–10 层对比预览）、`P09–P10`（真实整体/分层/3D 整盘预览、分离预设与单盘 3MF 导出）、`P11`（工作台高级设置收拢、独立模型贴图与大画幅分块）、`P12`（完整持久化、原子恢复与 Lumina 4 级兼容导出）、`P14`（图像编辑三视图与原地可撤销矢量化替换，A20）、`P15`（工艺预设收敛与右栏「配置」页签重排，A21）、`P16`（右栏「全局设置 / 对象设置」双视图与参数继承，A22）及 `P17`（Kubelka-Munk 虚拟耗材、只读 TD 拟合对比、4 视图可达色域与虚拟→实测无损晋升，A23）。
> - **协作者进行中（保护红线）**：`P05`（图像编辑 Phase 2 增强与局部改色）与 `P06`（颜色分配双模式），当前分支严禁触碰其核心文件，待合流后统一收口。
> - **后续待执行阶段**：`P13`（待 P05/P06 合流后执行 `A01–A23` 终局门禁、Bambu Studio 实切与死代码清理，含移除废弃 `CreativeCustomPage`）→ `P18`（发布前 Electron Windows 双产物打包与冷启动/渲染性能冲刺，A24）。
> - 实际运行命令、测试统计与验证证据统一记录在 [实施记录](docs/samina-refactor-progress.md)。

## 0. 后续 agent 必须先读

### 0.1 执行顺序与规则级别

1. 读当前任务指令、本文件、根 `AGENTS.md` 和 `CONTEXT-MAP.md`。
2. 检查当前分支、工作区改动和 HEAD；基线不同则先核对涉及模块，不能机械使用本文旧行号。
3. 找到本次任务对应的阶段、前置依赖、产品要求 ID、验收项。
4. 读涉及模块的上下文文档、实现和测试，再修改代码。
5. 每次提交只完成能独立评审的步骤；通过对应检查后再进入后续步骤。
6. 报告真实结果、未完成项和阻塞。禁止虚构命令、测试结果、截图验证、切片成功或兼容性。

本文中的“必须”“禁止”是执行约束。“执行默认”是为落地给出的默认方案，可以在不改变产品语义的情况下调整；调整须记下原因和验证结果。“需要核实”是事实调查任务，不等于可以随意猜测。

优先级：最新用户明确要求 > 本文已确认产品行为 > 原仓库针对具体模块的技术契约 > 本文建议结构和执行默认。若产品需求与已有技术契约冲突，保留用户意图，设计明确迁移路径；不要偷偷删除旧契约，也不要以“重构应保留行为”为由拒绝修复用户已明确要求改变的行为。

### 0.2 绝对禁止的捷径

- 不把现有静态原型整页复制成产品，也不把示例按钮、CSS 滤镜、假 SVG 图层当成真实业务实现。
- 不以“导入多张图片”为理由进入丧失对象编辑能力的批处理模式。
- 不靠增加大量 `min-height`、页面滚动或隐藏溢出内容来掩盖布局问题。
- 不再把图像编辑塞回工作台右侧窄属性栏或小弹窗。
- 不在每个页面挂载时重置项目、重新创建空作品或覆盖本地配置。
- 不把目标颜色、输入原图颜色、耗材显示色、预测打印色当作同一个字段。
- 不用面积阈值统一删掉小色块，不把细 SVG 结构或失败几何改成透明，不无条件填洞。
- 不让单对象的增层、局部配方或创作工具绕过全盘 Z 层计划。
- 不把“所有对象共享配方库”解释为“所有像素必须使用同一组材料堆叠”。
- 不让旧异步请求写入另一个对象、另一个项目或新版本内容。
- 不靠重发未知结果的 undo/redo 请求恢复状态。
- 不只保存预览 PNG、会话 ID、临时文件路径或前端控件值，却声称保存了可编辑项目。
- 不静默舍弃导入字段、重写未知 3MF 元数据或覆盖完整 Samina 项目做兼容导出。
- 不为方便而一次升级全部依赖、重写 SVG 引擎、替换状态管理库或引入第二套几何权威数据。
- 不删除原项目许可证、第三方声明或来源归属；新增依赖先核实实际版本和许可证。
- 不执行未获当前任务授权的强制推送、发布、清库或覆盖他人改动。

### 0.3 “完成”的最低定义

每项功能必须覆盖：用户入口 → 真实状态变化 → 业务结果 → 预览一致 → 撤销/重做 → 保存/恢复 → 错误反馈 → 有证据的验收。适用项缺失时标记“部分完成”。

只要仍依赖硬编码示例结果、操作不进入真实历史、重启丢失、多个对象串值、导出与预览不同，均不能标记完成。

### 0.4 Codex 与 Antigravity Gemini 共享工作区协作

#### 当前工作位置与协作保护边界（2026-12-02 对齐）

- **主工作目录与分支**：`D:/CodePrograms/Samina`，分支 `Samm-Fang/feat/virtual-materials-gamut-redesign`（HEAD `adfd6b74`，已落库 Wave 1 `f48aa27a`、Wave 2 `a95c840a`、Wave 3 `adfd6b74`，未推送远程）。
- **分工与暂存区**：日常开发、验收和主题分支提交由 Antigravity 主责；Codex / Topaz 按 Samm 指派参与独立复审、专项排查与指定任务。未跟踪的 `.agents/` 继续保留，不纳入提交。
- **P05 / P06 协作者保护红线（Zero-Conflict Guardrails）**：在协作者完成 P05 / P06 合流前，严禁修改以下核心文件（仅只读消费稳定接口）：
  - **P05 保护区**：`frontend/src/studio/{ImageEditorWorkspacePage,ImageEditorColor2DView,ImageEditorObjectSidebar,ImageEditorVectorizerView}.tsx`、`frontend/src/components/colorQuickReplace/*`、`frontend/src/components/sections/{ColorPreview2D,LutColorGrid,MaterialColorPicker,PalettePanel,SelectionToolPicker}.tsx`、`api/editor_project.py`、`core/selection_*`。
  - **P06 保护区**：`core/{color_allocation,image_processing,color_matching_hue_aware,material_recipe_refinement,material_dynamic_solver}.py`。
- **Wave 4（P13）与 P18 准入条件**：待协作者合流 P05 / P06 分支后执行 `P13`（`A01–A23` 全链路 + Bambu 实切 + 清理废弃 `CreativeCustomPage`），随后执行 `P18`（Electron 双产物打包与性能冲刺，`A24`）。

#### 2026-12-09 选择性上游整合（单独验收分支）

- 在 Samina 当前公开基线选择性移植 Lumina #383、#390；保留 Samina 矢量化与整盘布局路径；#387 由 Samm 的独立方案处理，不移植。
- 验收掐丝模式的设置、预览与实体网格输出，使用真实 3MF 读回及 Bambu Studio X2D 切片核对。未验收的输入、组合及实体试打不能标成通过。
- 移植 #286 的耗材档案 30 层叠色。默认上限 10，解锁后至 30；固定层数和动态层数使用对数拖动，键盘与数字输入仍逐层精确设置。保持原有较浅层配方和叠色顺序；验证 30 层预览、生成、存续及恢复。
- 本次为隔离的 Samina topic branch，未动 Windows 共享工作区或 Lumina PR #369。分工：#383（拼图、矢量联合、SVG 适配与子进程清理），#390／掐丝（几何兼容、点阵丝网与 UI），#286／对数滑条（耗材候选、请求、前端设置）。重叠的 store 和翻译只在统一整合阶段解决，计划与实施记录由整合者维护。

#### 当前任务与文件交接表
此表记录协作意图，不提供自动互斥锁。开工前先核对最新 diff，再登记精确文件；同文件写入和共享 Git 操作必须串行。未登记的脏文件不等于可覆盖，双方都可主动选择无冲突任务，不需要为正常分工再次询问 Samm。

| 执行者 | 当前任务 | 当前占用文件 | 状态与交接条件 |
| --- | --- | --- | --- |
| 独立审查 | A13 原地保存与工程切换事务 | `frontend/src/{project/workspace,__tests__/project-workspace.test}.ts`、`electron/{generated-file-save,__tests__/generated-file-save.test}.cjs` | 已完成隔离审查，验证及基线失败见实施记录；文件占用释放。 |
| 独立审查 | 整盘同参数原生耗材校验复用 | `core/export_material_selection.py`、`api/routers/converter/{export_materials,generate}.py`、`tests/test_plate_layout_export_unit.py` | 已完成隔离审查，验证及基线失败见实施记录；文件占用释放。 |
| 独立审查 | 整盘下载有效性与贴图工程恢复 | `frontend/src/project/{document,store,plateExport,workspace}.ts`、`frontend/src/__tests__/project-{workspace,plate-export}.test.ts` | 已完成隔离审查，验证及基线失败见实施记录；文件占用释放。 |
| 独立审查 | 模型贴图省略密度默认值兼容 | `api/routers/converter/generate.py`、`tests/test_{model_surface_generate,converter_generate}_unit.py` | 已完成隔离审查，验证及基线失败见实施记录；文件占用释放。 |
| 独立审查 | P10/A18 整盘快照一致性、取消清理及布局拆分 | `api/routers/converter/{generate,plate_layout}.py`、`tests/test_plate_layout_export_unit.py`、`plan.md`、`docs/samina-refactor-progress.md` | 已完成隔离审查，验证及基线失败见实施记录；文件占用释放。 |
| Codex | 验证并扩展 GPU 计算至位图量化、网格热点 | `core/opencl_compute.py`、`core/pipeline/processing_ops/{gpu_kmeans,kmeans_quantizer}.py`、`core/{gpu_mesh_contacts,layered_meshing}.py`、`tests/test_gpu_compute_unit.py`、`plan.md`、`docs/samina-refactor-progress.md` | 已在 `670d5e94` 之后完成独立性能分支上的 OpenCL 实现与验证，具体成绩和限制见实施记录。文件占用释放。 |
| Codex | 后端并发预算、位图量化与整盘导出 | `config.py`, `api/worker_pool.py`, `api/routers/converter/generate.py`, `core/converter.py`, `core/{task_parallelism,layered_meshing,naming}.py`, `core/pipeline/{coordinator,s09_export_3mf,s11_glb_preview,vector_branch}.py`, `core/pipeline/processing_ops/{bilateral_filter,kmeans_quantizer}.py`, `utils/merged_bambu_3mf_writer.py`, `tests/{test_backend_throughput_unit,test_plate_layout_export_unit,test_s09_export_3mf_unit,test_vector_cover_and_glb_naming_unit,test_worker_pool_unit,test_pipeline_bambu_base_layer_ctx_unit,test_plate_z_pipeline_unit,test_stack_preview_export_alignment_unit,test_vector_matched_rgb_overrides_unit}.py`, `plan.md`, `docs/samina-refactor-progress.md` | 已在基于 `8356d7ea` 的本地分支 `Samm-Fang/perf/backend-parallel-export` 验证。原 checkout 的 Git 引用写入受限，采用独立 checkout。命令、性能和基线失败见实施记录。文件占用释放。 |
| Codex | 解除上游 Lumina-Layers PR #369 与 `main` `81bac6dc` 的合并冲突与预览类型构建错误 | PR 分支 `Samm-Fang/feat/multi-object-plate-layout` 的 `utils/bambu_3mf_writer.py`、`utils/merged_bambu_3mf_writer.py`、`frontend/src/components/PlatePreviewModels.tsx`，本地 `plan.md`、`docs/samina-refactor-progress.md` | 使用隔离快照验证；本地共享源码和 Git 暂存区由原协作者继续管理。 |
| Codex / Topaz | 正面朝上导出、实际耗材预览、批量矢量化与排版选框（P05/P09/P10/P14） | `38a561d2` 的精确文件清单，及 `plan.md`、`docs/samina-refactor-progress.md` | 已落本地 `main`。位图与原生 SVG 的 P1S 实切、前后端测试及浏览器选框检查见实施记录，文件占用已释放。 |
| Antigravity Gemini | P18/R24 前端冷启动代码分割、Electron 自适应健康探测、2D 排版画布 RAF/memo 优化与 3D GLB 缓存零泄漏硬化 | `frontend/vite.config.ts`、`frontend/src/App.tsx`、`frontend/src/components/{LutDetailsPanel,Scene3D,PlatePreviewModels}.tsx`、`frontend/src/project/platePreview.ts`、`frontend/src/studio/ProjectLayoutCanvas.tsx`、`electron/main.cjs`、`frontend/src/__tests__/{perf-leak-regression,app-tabs}.test.tsx`、`plan.md`、`docs/samina-refactor-progress.md` | 本地 `main` 工作树已验证（Vite 主包 `4.42 MB → 1.86 MB` 降 58%、`tsc=0`、`eslint=0`、Vitest 71/71、Electron 125/125、`git diff --check` 0 错），未提交、未推送；文件占用已释放。仍待干净 Windows A24 双产物与整机实测验收。 |
| Codex / Topaz | 在本地 `main` 选择性整合 Lumina-Layers，覆盖 P09/A17 预览和 A18 下载生命周期的相关回归 | `741e316e`、`bbe02569`、`c9e30f15`、`7f5305fc`、`ee2aae09` 的文件清单，及 `plan.md`、`docs/samina-refactor-progress.md` | 上游核对到 `81bac6dc`，五项代码提交已入本地 `main`。测试与未采纳项见实施记录，文件占用已释放。 |
| Antigravity Gemini (Neon) | 合流 `codex/p05-p06-test-build` 至 `main`（`05f290b9`）、补齐 P05 原生 SVG 裁剪/旋转/翻转（`d973b75a`）、清理废弃 `CreativeCustomPage` 与死路由（`bbf2b9c6`）及合流后前后端/Electron 回归验证 | `frontend/src/studio/{imageEditorProcessor.ts,ImageEditorWorkspacePage.tsx}`、`frontend/src/project/workspace.ts`、`frontend/src/__tests__/image-editor-svg-geometry.test.tsx`、`frontend/src/{App.tsx,components/widget/TabNavBar.tsx,stores/widgetStore.ts,types/widget.ts}`（移除 `CreativeCustomPage.tsx` 与 `studio-creative-page.test.tsx`）、`plan.md`、`docs/samina-refactor-progress.md` | 已分独立提交落库 `main`（未推送远程），文件占用全部释放。后端定向 100 passed + smoke 176 passed + 日志 fast PASS、Electron 124/124、前端 `tsc -b` + `vite build` + `eslint` 0 errors + 13 文件 Vitest（72 passed）。仍待桌面局部配方提交→3MF 实切复核、完整 `A01–A23` 门禁与干净 Windows A24 双产物验收。 |
| Codex / Topaz | 按 Samina Studio 当前源码重写中英文 README | `codex/p05-p06-test-build`，基线 `a4e4e2d2`，`README.md`、`README_CN.md`、`plan.md`、`docs/samina-refactor-progress.md` | 已随 `codex/p05-p06-test-build` 合并至 `main`（`05f290b9`），文件占用已释放。 |
| Codex / Topaz | P05（R10/R11、A04/A05）、P06（R07/R11、A08）及 Windows 测试安装包 | `codex/p05-p06-test-build`，独立工作树，基线 `42fb4263`；P06 `07dbb4a9`、P05 `f3bcf21c`、安装包与 README `60c4af2e`，文件清单见对应提交 | 已合并至 `main`（`05f290b9`），文件占用已释放。原生 SVG 几何编辑已由 `d973b75a` 补齐；仍待局部配方→3MF 实切复核与 A24 发布验收。 |
| Topaz | P18/R24 后端专项 | `api/{app,errors,file_bridge,worker_pool}.py`、`api/routers/{health,vectorizer}.py`、`api/routers/converter/{async_glb,generate,preview,puzzle,replace}.py`、`api/schemas/responses.py`、`api/workers/vectorizer_workers.py`、`core/material_dynamic_replacement.py`、`core/single_stage/material_calibration.py`、`scripts/{profile_backend_cold_start,check_backend_leaks,build_windows_backend_bundle}.py`、`tests/{test_backend_leak_guard_unit,test_windows_bundle_manifest_unit}.py`、`plan.md`、`docs/samina-refactor-progress.md` | 后端三阶段门禁已验证，文件占用释放，待主控复审。额外矢量化断言失败已在 HEAD 基线复现，详见进度记录。 |
| Codex / Topaz & Antigravity Gemini | P02/P10 整盘已确认输入快照、显式 `plate_z_boundaries_um` 全链路透传、整盘多对象独立会话生成与 `write_layout` 合包导出、工作台右栏第 5 页签「堆叠」/ 顶部「创意中心」下拉定制页 / 独立「图像编辑」板块 | `frontend/src/project/{editorBridge,store,workspace,plateExport}.ts`、`core/plate_z_plan.py`、`core/converter.py`、`core/pipeline/stages/s06_voxel_building.py`、`api/schemas/converter.py`、`api/routers/converter/{generation_params,generate}.py`、`api/workers/converter_workers.py`、`utils/{merged_bambu_3mf_writer,slicer_3mf_writer}.py`、`frontend/src/studio/{ObjectInspector,ObjectStackTab,CreativeCustomPage,imageEditorProcessor,ImageEditorWorkspacePage}.tsx`、`frontend/src/components/widget/TabNavBar.tsx`、`frontend/src/App.tsx` 及对应单测文件 | 已在分支 `Samm-Fang/feat/project-refactor-continuation` 分 4 个独立提交落库（`850ba888`、`3ff1e1ab`、`c14f8884`、`1d517f3f`）并完成后端 Pytest（169 passed）与前端 Vitest（52 passed）、`tsc -b`、`eslint` 验证；文件占用已释放 |
| Codex / Topaz | 写入本轮共目录协作规则 | 根及仓库 `AGENTS.md`、`plan.md` | 已写入并核对，文档写入占用释放 |
| Antigravity Gemini | 安装项目级 Agent Skills（8 项开源与领域规范） | `.agents/skills/*/SKILL.md`（8 个目录）、`plan.md`（§0.4 本表更新） | 已写入并完成 UTF-8 / frontmatter / `git diff --check` 校验；文件写入占用已释放 |
| Antigravity Gemini | 复现三项问题修复（Bug 1 解锁宽高+旋转与省略层计划回退、Bug 2 创意草稿/自动恢复隔离、Bug 3 整盘拼图 422 预检）、工作台「堆叠」共享 Z 计划 UI、PNG+SVG 混排端到端 `.3mf`+Bambu Studio 切片与 `2e34650b` 健康检查核查 | 代码已提交为 `4f011748`、`a7d0ca80`、`aee30a82`、`04d63ea6`，本文档提交收尾 `plan.md` 与 `docs/samina-refactor-progress.md` | 已交付可独立评审提交与完整验证证据，文件占用已全部释放；待 review HEAD 移交 Codex / Topaz 复审并决定合并至 `main` 前是否处理 5 项既有全量 Vitest 基线失败与 `start_all.py` 启动竞态 |
| Codex / Topaz | 复审 `183a8ddf`，补齐同源耗材槽、单件锁定 Z 和前端回归 | 代码与测试提交 `665a0b75`、`616c0156`、`bdbe000c`；复审证据见实施记录 | 独立检出完成针对性回归及保存项目重开、3MF 读回和 Bambu 实切，原协作工作区无需移交文件 |
| Antigravity Gemini | 第二轮五步交付：统一工作台导出入口（P04/P10）、整盘预设冻结解析与同源 PNG/SVG 共享槽位（P10）、裁剪与 90° 旋转原子工作图/遮罩迁移事务（P02/P05）、堆叠/预览/导出物理 Z 与归属对齐（P09）、第三波独立复审加固及两份桌面工作台 E2E + Bambu Studio 实切验收 | 分支 `Samm-Fang/feat/studio-unified-export-transactions`（基于 `main` `5575bc62`）：代码与测试提交 `a6bca04e`、`c7adc929`、`40a3306b`、`51f77dee`、`bb3379c7`、`fe21a98e`、`3676f682`、`2805b6b1`，本文档提交收尾 `plan.md` 与 `docs/samina-refactor-progress.md` | 全部 5 步交付与同 HEAD（`2805b6b1`）回归（后端 347+176、前端 364、`tsc`/`vite`/`eslint`/日志 fast 全绿）及两份样例 3MF 读回 + Bambu Studio 02.09.01.70 实切全绿；文件占用已全部释放，待 Topaz 独立复审并合并 `main` |
| Codex / Topaz | 独立复审第二轮交付，修复清除配方覆盖会误清既有区域颜色编辑 | `api/routers/converter/replace.py`、`tests/test_stack_preview_export_alignment_unit.py`、`frontend/src/components/ui/{PreviewHoverInspector.tsx,previewHoverInspectorUtils.ts,__tests__/PreviewHoverInspector.test.tsx}`、`plan.md`、`docs/samina-refactor-progress.md` | 补齐三处回归，最终代码 `8c4c29bb` 已完成定向、全量前端与双项目切片复核。后端全量仍有旧基线失败，详见进度记录。文件占用已释放 |
| Antigravity Gemini (Swarm Round 3) | 第三轮三步并行交付：Step 1 编辑与恢复事务（P02/P05/P12：清除配方覆盖精确保留局部换色、丢回执与保存失败硬化、三份桌面工作台可重复回归）、Step 2 矢量可靠性（P07：8 阶段最早丢失定位、多尺寸 3MF 读回+实切与透明边缘统一尺寸契约）、Step 3 双颜色分配模式（P06）与校准版本绑定/可插拔 TD 适配器（P08）及第三波独立复审加固 | 分支 `Samm-Fang/feat/round3-transactions-vector-color`（基于 `main` `84140ec1`）：代码与测试提交 `a2133f6f`、`98482acd`、`1399bed2`、`01497ea9`、`534b3a4c`、`82154e84`、`b5fdb2c9`、`b3ed631b`、`433ca031`，本文档提交收尾 `plan.md` 与 `docs/samina-refactor-progress.md` | 全部三步交付、独立复审加固与最终代码 HEAD（`433ca031`）验证已落库：后端定向 589 + smoke 176 + TTL + 日志 fast 全绿，Electron 8/8，前端 `tsc`/`vite build`/`eslint` 0 错 0 警 + Vitest 299/299，P07 8 阶段 `20/40/80/120 mm × 0.4/0.2 mm` 8/8 含 Bambu Studio 实切全绿，P06 双模式对比基准通过，三份桌面工作台 E2E（含 `pytest -m release`）与 Bambu Studio 02.09.01.70 实切全绿；P08 二校光学精度待实测梯度样本验收、未做实体 3D 打印；文件占用已全部释放，移交 Topaz 独立复审并合并 `main` |
| Antigravity Gemini (Neon + Hydrogen Round 4) | 第四轮交付：Step 1 真实整体/分层预览（P09/A17）与分离预设/单一有效参数解析器（P10/A12）、Step 2 双向 Lumina 兼容/独立配置/原子磁盘恢复与 256 MiB 历史预算（P12/A13·A14 §15.2–15.5）、Step 3 创意草稿持久化/大画幅原生矢量分块/模型贴图收口（P11/A10·A16·A19）、Step 4 多视口主题验收（P03/A15）与 Wave 3 双独立复审加固 | 分支 `Samm-Fang/feat/round4-preview-presets-compat-p11`（基于 Round 3 HEAD `dde17019`）；最终代码 HEAD `0c2d5e4afdbe654cedf8e2d0c11dc4af9b6c35d5`（`0c2d5e4a`）；5 个代码提交链：`48d2effd` → `e7d709ac` → `08455eba` → `3dd3ec1` → `0c2d5e4a`；收尾文档：`docs/samina-refactor-progress.md` 与 `plan.md` §0.4 | `completed (released)` — 全部验收与同 HEAD（`0c2d5e4a`）回归（后端定向 123 + smoke 176 + 日志 fast PASS + Electron 13/13 + P07 8-stage 8/8 + 前端 `tsc`/`vite build`/`eslint` 0 错 + Vitest 52 suites / 198 tests + A15 多视口 8/8 + 5 样例桌面 E2E 含 Bambu Studio 实切 5/5）全绿；文件占用已全部释放（未推送远程、未合并 `main`），交接发布 |

| Codex / Topaz | Round 3–4 合并抽查与协作交接 | `AGENTS.md`、`plan.md`、`docs/samina-refactor-progress.md`、`frontend/src/project/{plateExport,platePreview}.ts`、`frontend/src/__tests__/plate-preview-3d.test.tsx` | 本次合并抽查结束，文件占用释放。Antigravity 接手开发、验收和暂存区协调，剩余验证见实施记录末节 |
| Antigravity Gemini | Round 5A（Phase 5.0 桌面回归对齐 + P15/R21/A21 工艺预设收敛、3MF 导出基线与右栏「配置」页签重排）与 Round 5B（P14/R20/A20 原子可撤销 `replaceObjectAssetWithSvg`、图像编辑三视图统一、`Color2D` 迁入、MD3 矢量化视图与顶栏 7 项收敛） | 分支 `Samm-Fang/feat/round5a-e2e-and-process-presets`（`a3b11c8c`、`b0ec4426`、`b584547c`）与 `Samm-Fang/feat/round5b-image-editor-three-view`（`8cfcf03f`、`dd689d64`、`eda37ba7`）；收尾文档：`plan.md`、`docs/samina-refactor-progress.md` | `completed (released)` — Round 5A（后端定向 118 + smoke 176 + 日志 fast PASS + 37 字段 3MF 1:1 读回 + 前端构建/Lint/Vitest + A15 8/8 + 5 样例桌面 E2E 含 Bambu Studio 02.09.01.70 实切 5/5）与 Round 5B（`tsc`/`vite build`/`eslint` 0 错 + A20/项目替换/布局/App Vitest 全绿 + A15 8/8 + 6 样例桌面 E2E 含新增 `sample6` A20 与 Bambu Studio 实切 6/6）全绿；文件占用已全部释放（未推送远程、未合并 `main`） |

| Codex / Topaz | 耗材管理配方查询双视图与色域穷举、耗材录入双视图与批量虚拟档案 | 独立分支 `Samm-Fang/feat/material-gamut-and-virtual-filaments`（基线 `489316a6`）。`api/{routers/single_stage,schemas/single_stage,schemas/responses}.py`、`core/material_cache_visualization.py`、`core/single_stage/{material_library,material_runs}.py`、`frontend/src/{App.tsx,api/{extractor,types}.ts,i18n/translations.ts,components/{MaterialToolsViews,MaterialGamutPanel,VirtualMaterialEntryPanel,MaterialRecipeQueryPanel,MaterialLibraryPanel,ui/MaterialPickerDialog}.tsx}`、对应测试与本文档、实施记录 | 独立分支交付，文件占用已释放。共享工作区及其未提交改动独立保留。 |
| Codex / Topaz | 汇总 Gemini 各轮提交、2D 选色工作树快照与耗材功能，规划右栏双视图 | `SammFang/Samina-Studio`，基于 `941f97e2`。快照涉及 `frontend/src/components/colorQuickReplace/{ColorQuickReplacePanel,SimilarRecipeList,TargetColorPanel}.tsx`、`frontend/src/components/sections/{LutColorGrid,MaterialColorPicker}.tsx`、`frontend/src/studio/ImageEditorColor2DView.tsx`；规划和证据见 `plan.md` 与实施记录 | 原共享工作区完整保留，P16 待实施。 |
| Antigravity Gemini (Neon + Hydrogen) | Wave 1 (P16/R22/A22 右栏全局/对象双视图与参数继承)、Wave 2 (P08/A11 `kubelka_munk_secondary_v2` 物理二校、只读 1–10 层对比预览与虚拟耗材实测晋升)、Wave 3 (P11 模型贴图独立设备/喷嘴联动与 P12 持久化/Lumina 兼容 4 级差异报告矩阵) | 基于 `265b0619`（分支 `Samm-Fang/feat/virtual-materials-gamut-redesign`，严格绕开 P05/P06 保护区）：`frontend/src/project/{types,effectiveObjectParams,document,converterSettings,editorBridge,platePreview,workspace,luminaCompatExport}.ts`、`frontend/src/studio/{InspectorScopePanels,ObjectInspector,ObjectStackTab,StudioWorkspacePage,ModelTextureConversionPanel}.tsx`、`frontend/src/studio/studio.css`、`frontend/src/api/{types,extractor}.ts`、`frontend/src/components/MaterialLibraryPanel.tsx`、`frontend/src/i18n/translations.ts`、`core/single_stage/{material_td_adapter,material_versions,material_library}.py`、`api/{schemas,routers}/single_stage.py` 及 8 个新增/对齐测试文件 | 已分 3 个独立提交落库（Wave 1 `f48aa27a`、Wave 2 `a95c840a`、Wave 3 及本文档提交），全部自动化验证全绿（`tsc -b && vite build` 0 错、`eslint` 0 错、前端 7 套 Vitest 全绿、后端定向 116 passed + smoke 176 passed + 日志 fast PASS、`git diff --check` 0 错）；文件占用已全部释放；Wave 4 (P13) 待协作者合流 P05/P06 后执行。 |

本轮仅更新协作文档，`git diff --check` 无错误；三份在建源码的更新前后 SHA-256 一致，未纳入文档提交。根 `AGENTS.md` 写入后恢复原只读属性。未重新运行业务测试，也未把此前测试记录当作本轮新增验证。根目录两份入口文档不在子仓库 Git 范围内；本轮仓库提交范围为 `AGENTS.md` 与 `plan.md`，包含保留并审查的既有阶段进度补充。

2026-11-17 接入时的候选工作（历史记录）：

1. 收尾整盘输入快照回归：确认编辑屏障、盘外对象排除、完整资产与检查点、迟到更新拒绝和旧快照保留；已有三份代码先验证后提交。
2. 接通 `plate_z_boundaries_um` 在请求 schema、API 校验、worker 和真实生成间的传递。平面核心已存在，不将其误当作全链路已接通。
3. 逐对象建立独立新预览会话并恢复编辑检查点，保留局部改色和配方；使用快照生成并合包到 `write_layout`。核对材料版本/全局槽位、物理 Z、源局部原点、中心锚点旋转、旧结果标记及最终下载 TTL。
4. 按前端范例推进界面及专用页；创意中心保持“下拉选择 → 对应定制页”，模型贴图保持独立板块。原型参考为 `C:/Users/Samm Fang/.codex/visualizations/2026/11/05/01a1ac28-ea27-7942-891e-61a4883e59fd/samina-studio-overview.html`，只读对照，不能整页复制替代业务。
5. 补真实浏览器手势、整盘多对象生成/保存恢复和目标切片器检查；达到对应 Axx 验收节点再通知 Samm，保留软件检查与实物验收的证据边界。

#### 共享 Git、运行服务与交接

- 默认由 Antigravity 统一操作暂存区并按验证节点提交。子 agent 交接未暂存改动、文件和实际验证证据。需要换人提交时明确转交职责，同一 index 由一名协调者操作。
- 提交前重读 HEAD、工作树和完整暂存差异，仅暂存本任务明确文件/已审查片段；禁止用 `git add .`、`git add -A` 顺带提交对方代码。不 reset、clean、stash、丢弃或 amend 对方成果来清理工作区，不仅凭 lock 文件存在就删除它。共享分支出现新提交时先核对再续写；发布/推送另按用户授权。
- 同一文件不并行写入，包含共享计划、翻译和测试文件。发现新改动先读差异，保留意图并交接，不能覆盖再要求对方补回。API/schema/项目格式有变化时同步字段、语义、兼容和调用方，不按前后端倾向单方面决定接口。
- 服务启动/停止前检查实际监听、进程身份及负责人，适用时复用已有服务；重启前协调正在进行的验收及所需代码版本，只停止自己任务启动且已核对归属的进程。浏览器用独立 profile，测试/报告/临时目录按任务区分，保留旧证据。
- 交接至少写明：任务与 Rxx/Axx、文件范围、接口变化、已执行检查及结果、未完成项、可接续动作、文件占用是否释放。当前分工维护在本表，验证证据维护在 `docs/samina-refactor-progress.md`，串行更新共享文档；不因对方计划实施就写成已完成。

## 1. 产品目标与范围

### 1.1 主目标

将 Lumina 2.x 的图像到多材料 FDM 模型流程改为桌面优先、对象独立、状态连续、可检查配色、可检查分层、可恢复编辑的 Samina Studio。

核心工作流：创建/打开项目 → 导入位图或 SVG → 必要时编辑图像 → 选择全盘材料与层计划 → 匹配颜色 → 独立调整对象、描边和局部颜色 → 排版 → 检查预测颜色与分层 → 选择导出预设 → 导出单盘 3MF。

### 1.2 已确认边界

| ID | 要求 | 不允许误解为 |
| --- | --- | --- |
| R01 | Windows 桌面主目标；浏览器最低限度兼容，成本高时可放弃；不做手机适配 | 为网页/手机重构主工作流 |
| R02 | 单项目只有一个活动打印盘，可有盘外待排对象 | 多盘管理、跨盘拖放 |
| R03 | 位图和 SVG 同时是一等对象 | SVG 必须转 PNG 才可进入项目 |
| R04 | 对象尺寸、位置、旋转、描边、颜色编辑独立，复制后可独立修改 | 一份全局 converter 参数套所有对象 |
| R05 | 全盘共享材料与合法层计划；同一 Z 区间遵循相同层边界 | 全模型只能一个层高，或所有区域只能同色 |
| R06 | 厂商/仪器色值与 TD 二校，沿用成熟梯度卡流程 | 肉眼校准或重做梯度卡系统 |
| R07 | 色块/色相覆盖优先与渐变优先两种重构模式 | 把原算法换个名字就算完成 |
| R08 | 保留 SVG 原始有效几何、真实孔洞；不可打印细节提示 | 自动删小块、填洞、粗化后不说明 |
| R09 | 设备、耗材、工艺预设可组合切换，并检查最终 3MF 参数 | 下拉选项变了但导出不变 |
| R10 | 独立图像编辑板块，支持更完整但有边界的编辑 | 右栏滤镜面板或一个小对话框 |
| R11 | 颜色魔棒和配方魔棒并存，选区目标明确 | 只能凭配方名称猜颜色 |
| R12 | 页面切换、对象切换、保存重开、重启和恢复均有状态契约 | 仅 localStorage 保存几个开关 |
| R13 | 尽量导入 Lumina；另外导出有损兼容副本并列出差异 | 要求 Lumina 能打开所有 Samina 原生项目 |
| R14 | 固定桌面窗口；区域内滚动；保存导出固定可达 | 内容把整个页面撑高 |
| R15 | 沿用现有 Lumina 分层预览窗口逻辑，并增加整体预测色 | 用另一套不一致的示例预览取代原窗口 |
| R16 | 外轮廓、全局透明镀层、挂件环、磁铁槽、拼图、浮雕、掐丝等创作附加功能统一收拢至主工作台右栏「高级设置」折叠卡片（透明镀层仅在全局视图开关，其余按对象独立管理）；正式废弃旧版顶栏创意中心下拉与独立定制页 | 在顶栏保留冗余创意中心入口、把透明镀层下放为单对象绕过整盘 Z 高度，或让对象间串用创意功能参数 |
| R17 | MD3 语义与深浅主题，高密度，品牌色克制 | 大面积红粉底、手机式大留白 |
| R18 | 创意工坊保留独立板块；大画幅分块独立于趣味创作工具 | 所有功能堆进同一创意菜单 |
| R19 | 模型贴图拥有独立导航板块和操作页面，与图像转换工作台分开 | 在图像转换页堆模型控件、作为创意下拉中的普通工具，或切页后丢模型/UV/相机状态 |
| R20 | 「图像转矢量」与原颜色设置中的「2D 选色/魔棒编辑」统一并入「图像编辑」形成三视图（像素与几何编辑 / 2D 选色与魔棒 / 图像转矢量），重做图像转矢量前端与图像编辑三栏 MD3 风格一致；图像编辑支持「导入新对象」，选中位图对象转矢量预览满意后支持「原地替换为 SVG（保留位置/尺寸/姿态，可撤销）」 | 保留独立顶级「图像转矢量」导航页、继续在工作台颜色页签弹独立全屏覆盖层（`Color2DOverlay`）、直接塞入旧卡片页、用全局 store 覆盖当前对象，或不可撤销地破坏原位图 |
| R21 | 工艺预设速度与线宽收敛（内墙/稀疏填充/内部实心填充/顶面速度四合一；默认/首层填充/内墙/顶面/稀疏填充/内部实心填充线宽统一设置且外墙线宽独立；支持 Arachne `min_feature_size`），固化全套导出预设基线默认值与切片不变式；右栏预设相关板块迁入原「堆叠」页签，页签按钮更名为「配置」，原堆叠展示下移至最底部 | 保留拆散的 4 个内部/顶面速度输入框、把外墙线宽锁死与内部线宽相同、仅改 UI 默认值而 3MF 导出不生效，或删除原堆叠信息 |
| R22 | 项目工作台右栏可切换「全局设置」与「对象设置」；全局参数按作用域下传每个对象，全局专属字段在对象设置中隐藏 | 只拆 UI、下游仍读取当前对象共享状态，或让对象绕过整盘层计划 |
| R23 | 基于 Fresnel 边界 Kubelka-Munk 模型的虚拟耗材录入、只读 TD 拟合对比、4 视图可达色域与目标色探测，以及与 P08 统一的物理二校（`kubelka_munk_secondary_v2`）与虚拟→实测无损晋升（保留同一 `profile_id` 与版本回滚） | 用无物理依据的各向同性常数近似代替 Kubelka-Munk、把只读对比写脏实测档案，或晋升实测时破坏旧项目版本绑定 |
| R24 | Electron Windows 双产物打包分发（NSIS 安装包 + 免安装便携版 ZIP，内置自包含 Python 3.12 运行时与原生 SVG/3MF 依赖），满足冷启动（首帧 ≤ 1.5s，后台就绪 ≤ 5s）及大画幅/5+ 对象流畅交互与 10 次连续切换零 WebGL/Blob/子进程泄漏 | 要求终端用户手工配置 Python/Rust/Node 环境、冷启动白屏卡死无反馈，或切项目/预览持续泄漏 GPU 与内存 |

### 1.3 非目标

本次不建立云协作、多人实时编辑、移动端、跨盘管理、完整专业绘画软件、AI 图像生成平台或新的切片器。不得以“以后可能需要”为由先建设这些系统。

浏览器路径若有确定的额外成本，可明确列出不支持项并保留可行的基础打开/查看能力；不能损坏桌面流程来迁就浏览器。

### 1.4 历次讨论中已被覆盖的旧方案

- “轻量图片编辑弹窗”已被“独立图像编辑板块”覆盖。
- 2026-11-08：“创作工具选中后拆分左栏、下半部显示参数”已被“创意中心下拉进入功能定制页”覆盖；不再实施该上下分区。
- 2026-11-08：“模型贴图属于创意工具并与图像转换共用页面”已被“模型贴图独立板块”覆盖。
- 2026-11-28 / 2026-12-02 定案：“顶栏独立创意中心下拉 → 独立定制操作页（`CreativeCustomPage`）”已被“主工作台右栏「高级设置」折叠卡片（透明镀层全局化 + 其余附加功能按对象独立）”正式覆盖，废弃代码纳入 P13 清理清单；“独立顶级「图像转矢量」页面”与“工作台颜色设置内弹窗/覆盖层式「打开 2D 选色/魔棒编辑」”已由“并入「图像编辑」三视图 + 可撤销原地 SVG 替换（R20/P14）”覆盖（详见第 26 章）。
- 2026-11-29：“预设板块置于右栏「预览」页签、第 4 页签仅名「堆叠」”将由“第 4 页签更名为「配置」并上置预设/生效参数/导出前检查、下置原堆叠内容，同时收敛工艺预设速度/线宽并固化导出默认基线（R21/P15）”覆盖（详见第 27 章）。
- “堆叠和预览在同页”已被“右栏分开页签”覆盖。
- 顶部产品标题与主导航合成一行；项目标题与项目工具合成下一行。
- 保存/导出不再占用顶部独立行，位于右栏固定底部。
- 图像编辑允许修改工作图，只要撤销可靠；不要求每个像素操作都保留复杂非破坏滤镜栈。
- “统一层数和配方”的目的在于一致 Z 切片计划，保证擦料塔相关约束；不强行消除区域配方差异。

## 2. 代码事实与必读入口

以下是调查入口，不是必须保留的文件结构。重构后同步更新导航文档。以符号搜索为准，不依赖行号。

| 领域 | 入口 | 实现前必须理解 |
| --- | --- | --- |
| 原有大状态库 | `frontend/src/stores/converter/store.ts`、`types.ts` | 单 session、导入与批处理状态重置路径 |
| 批处理参数 | converter 的 `requests.ts`、`generationActions.ts` | 共享参数如何传给多个文件 |
| 后端批处理 | `api/routers/converter/generate.py`、`api/workers/converter_workers.py` | `worker_batch_convert_item`、动态层数及结果归属 |
| 自动排版 | `core/batch_layout/layout_helper.py` | 现有 shelf 排列不是完整对象编辑模型 |
| 图像匹配 | `core/image_processing.py`、`core/pipeline/processing_ops/lut_color_matcher.py`、`core/color_matching_hue_aware.py` | 已有色相感知路径；问题不能归结为“完全没用色相” |
| 矢量 | `core/vector_engine.py`、`native/lumina-svg-core` | 源域、工作域、打印域和原生几何职责 |
| 几何契约 | `docs/context/vector-geometry/CONTEXT.md`、`COORDINATE_CONTRACT.md` | 精度、分区所有权、孔洞、缓存版本 |
| 二校 | `core/single_stage/material_library.py`、`material_calibration.py`、`core/material_color_solver.py` | 显示 RGB 与预测参数 E/k 区别 |
| 旧 TD | `config.py`、`core/calibration.py` | 旧 heuristic 不等于新档案预测模型 |
| 编辑事务 | `docs/context/editor/CONTEXT.md`、`api/editor_commit.py`、`api/selection_state.py` | 操作回执、内容版本、选区版本、不可重放语义 |
| 二维预览 | `frontend/src/components/sections/ColorPreview2D.tsx` | 当前内容、图层来源键、像素采样与选区 |
| 分层浮窗 | `frontend/src/components/ui/LayerMaskViewerDialog.tsx` | 切层、窗口大小、缩放平移、悬停取色 |
| 悬停信息 | `frontend/src/components/ui/PreviewHoverInspector.tsx` | 像素坐标、表面色和分层色展示 |
| 预设导出 | `docs/3mf-metadata-export.md`、`utils/slicer_3mf_writer.py`、`utils/fatcat_metadata.py` | FatCat 与 writer 的所有权，单次写包 |
| 状态持久化 | 搜索 `settingsStore.ts`、`widgetStore.ts` | 已有持久化和后端同步；不能假设完全不存在 |
| 创意工坊 | `docs/context/workshop/CONTEXT.md`、`frontend/src/workshop/`、`core/workshop/` | SDK、模块包、存储、权限和图片交接 |
| 模型表面 | `docs/context/model-surface/CONTEXT.md` | UV、姿态、相机切换与 pocket 几何 |
| 桌面 | `electron/`、`docs/desktop-electron.md`、`docs/runtime-support.md` | 文件能力、生命周期、后端进程和原生依赖 |

已观察到的关键事实：多图导入路径会进入批处理状态，并清理单图 session/preview/layerImages 等状态；批处理组织会复用一组参数。重构必须取消“多图 = 降级编辑”的产品语义，但旧批处理接口是否复用为内部 worker，是技术选择。

基线前端使用 React 19、Zustand、Three.js、CropperJS 1.x；包管理器锁定 pnpm。不要依据本文版本描述擅自升级，读取当时锁文件。

## 3. 信息架构与窗口契约

### 3.1 顶级板块

固定主导航（现行 7 项收敛结构）：项目工作台（图像转换） / 图像编辑（三视图：像素与几何 / 2D 选色与魔棒 / 图像转矢量） / 模型贴图 / 耗材与校准（含虚拟耗材、TD 拟合对比与 4 视图可达色域） / LUT 管理 / 创意工坊 / 设置。模型贴图与创意工坊保持独立顶级板块；原顶级 `vectorizer` 路由保留兼容重定向至图像编辑矢量化视图；已移除顶栏独立「创意中心」下拉。保持最后访问的功能页和当前项目上下文，板块切换不等于关闭项目。

工作台工具栏：项目名、导入、自动排版、大画幅分块、撤销/重做。只允许有明确功能的入口；无用解释性标签删除。未实现功能在开发阶段必须明确禁用，不能表现为成功。

### 3.2 工作台三栏

**左栏：** 当前盘对象列表、复制/移出盘、可折叠待排对象、导入折叠区与全盘颜色来源（LUT / 耗材档案 / 槽位 / 堆叠参数）。

**中央：** 单盘排版画布与 3D 预览分段切换（`排版 | 3D 预览`），支持选择/变换控件、适合窗口与实时整盘预览。左键点击对象选中；不得只有自动排版而没有手动摆放。

**右栏（P15 / P16 现行结构）：** 顶部提供「全局设置 | 对象设置」分段作用域切换器，下接五个页签：**核心设置 / 高级设置 / 颜色 / 配置 / 预览**；底部固定「预览 / 保存项目 / 导出 3MF」操作区，与内部滚动内容彻底分离：
- **全局设置**：无需选中对象即可编辑整盘共享设置（视图背景色与预览透明度、全盘透明镀层、导出设备与工艺预设、整盘物理 Z 计划）以及适用于所有对象的可继承默认值。
- **对象设置**：绑定当前对象，展示对象独有字段（变换、挂件环/磁铁槽/拼图/浮雕/掐丝等）与可继承字段的来源徽章（`继承全局` / `对象覆盖` + 一键 `恢复继承`），隐藏全局专属控件（视图颜色/透明度、镀层、整盘 Z 计划）；未选对象时显示选择引导。
- **配置页签**：上方承载导出预设、生效参数来源表与导出前检查，最下方承载原「堆叠」物理层结构检查。

### 3.3 高级设置附加功能与独立模型贴图

外轮廓、全局透明镀层、挂件环、磁铁槽、拼图、浮雕、掐丝等创作附加功能统一以高密度 MD3 折叠卡片收拢在主工作台右栏「高级设置」页签（透明镀层仅在全局视图开关，其余均按对象独立存储与持久化；废弃的 `CreativeCustomPage.tsx` 独立页壳纳入 P13 清理）。

模型贴图从独立主导航进入独立操作页，不与图像转换共用画布和参数面板。页面拥有模型导入、表面/UV 选择、图像放置、姿态、相机、独立设备/切片器/喷嘴选择器、预览及生成所需的定制控件。共享底层算法、项目资产或公共组件是允许的，不能因此重新混用页面或状态所有权。

模型、表面选择、UV、姿态、贴图来源、局部草稿与相机状态必须在离开/返回、保存/重开与恢复后保持各自语义；图像转换中的对象切换不能覆盖模型贴图内容。模型贴图输出与全盘/导出流程的交接必须显式，不隐式修改当前二维对象。

拼图、浮雕、掐丝等已有算法优先复用并继续遵守统一 Z 计划与对象隔离契约；模型贴图继续遵守现有 UV/模型选择、坐标、pocket 几何及事务契约。

### 3.4 高度、溢出与窗口

产品根布局绑定桌面内容视口高度，不绑定内容高度。建议结构：根 `height:100%/100dvh` + 纵向 flex；头/尾 `flex:none`；主体 `flex:1;min-height:0`。网格可伸缩行使用 `minmax(0,1fr)`；可伸缩列使用 `minmax(0,1fr)`。这只是实现手段，验收以行为为准。

| 区域 | 允许滚动 | 必须固定/不被撑高 |
| --- | --- | --- |
| 外层应用窗口 | 不允许作品内容引起页面滚动 | 标题、导航、工作区总体边界 |
| 左栏对象/全盘参数 | 区域内纵向滚动 | 工作台侧栏边界 |
| 创意中心功能页 | 定制参数区内部滚动 | 功能标题、返回/应用按钮、专用画布 |
| 模型贴图独立页 | 模型/表面列表与参数区内部滚动 | 模型视图、关键操作与独立板块边界 |
| 右栏对象属性 | 参数内容内滚动 | 保存/导出；尽量固定标题/页签 |
| 主画布 | 平移/缩放画布，不扩大 DOM 高度 | 画布工具与状态条 |
| 图像编辑 | 工具与设置区各自滚动 | 大画布框架、顶部应用按钮 |
| 分层预览浮窗 | 内容限制在窗内；画布缩放平移 | 标题栏、关窗、当前模式 |
| 保存/导出/兼容对话框 | 对话框正文滚动 | 确认/取消始终可达 |
| 耗材与设置 | 各面板内部滚动 | 主应用导航和窗口高度 |

禁止仅用根 `overflow:hidden` 将不可达按钮裁掉。实际测试必须滚动到最后一个参数，且操作成功。长文件名、错误信息、32 层以上列表、很多对象和系统缩放都不能撑高根窗口。

执行默认：重点验收 1280×720、1440×900、1920×1080，以及约 1032×650 的紧凑窗口；Windows 100%/125%/150% 缩放。尺寸均记录实际 CSS 视口与系统缩放，不把截图像素当逻辑宽高。若确定最小可用窗口，Electron 明确设置；不开发手机版堆叠布局。

### 3.5 文案与信息密度

- 保留字段名、单位、对象名、实际状态、必要错误与影响说明。
- 删除“此处可以……”“这个区域用于……”等重复导航文字。
- 低频帮助放入 ⓘ 提示，支持鼠标悬停和键盘聚焦；不能只靠 hover 传达阻止操作的错误。
- 不把错误、数据丢失风险、未保存状态、兼容导出舍弃项藏在提示里。
- 控件默认紧凑；不通过缩小正文到难读程度实现密度。
- 相同字段在不同页面使用同一中文名、单位与格式；常规 UI 字符串进入现有 i18n。

## 4. 主题与视觉

品牌色：赤红 `#e6442c`、粉色 `#d99484`；辅助蓝 `#99b2c9`；其他辅助色使用低饱和莫兰迪色系。遵循 Material Design 3 的语义颜色、表面层级、交互状态与可访问性，做桌面高密度适配，不机械使用移动端尺寸。

- 页面主体用中性色。红用于品牌标记及少量关键行动；禁止大面积鲜红背景和到处红色描边。
- 粉、蓝作为次级点缀与状态辅助，不靠每个控件随机着色区分类别。
- 深浅主题采用语义 token；普通控件不得散落硬编码明暗颜色。
- 作品原色、耗材色和预测颜色不随主题变色；主题仅影响 UI。不要给画布作品整体反色。
- 危险、错误、选中、焦点须有文字/形状辅助，不能只靠红绿区别。
- 深浅切换不重置项目、相机、选择或草稿；记住偏好，并可选择跟随系统。
- 保存/导出键状态与未保存/忙碌状态清楚，不能以颜色变化代替真实状态文本。

临时底纹：透明底铅笔笔触，一根中段纵向切成薄片的苇管笔，背后大字「サミナ」，宽高约 2.5:1。放主工作台大画布右下角，低透明度、不接收指针、不遮挡选择框、不随导出进入模型/封面/原图。资源可独立替换，后续由 Samm 手绘。原型中深色主题对底纹单独做视觉适配；这不能扩散到作品图像。

## 5. 项目、对象与数据所有权

### 5.1 逻辑实体

以下是语义模型，文件名和具体类型名可合理调整，归属不可随意混用。

| 实体 | 持久内容 | 禁止包含的权威内容 |
| --- | --- | --- |
| ProjectDocument | projectId、schemaVersion、对象、资产索引、单盘、库版本引用、预设、历史检查点 | 仅存组件 local state |
| PlatePlan | 设备/床尺寸、材料槽位、合法配方库引用、Z 层计划、导出意图 | 每对象私自覆盖的全局层高 |
| ObjectDocument | objectId、sourceId、名称、类型、在盘/待排、变换、描边、改色约束、工具参数 | 单个全局 imageFile 替换全部对象 |
| SourceAsset | 原始位图/SVG、内容哈希、原始尺寸/视口、格式、来源信息 | 预览图冒充原始资产 |
| WorkingImage | 当前工作图或可重建编辑表示、版本、来源映射 | 隐式覆盖共享原始素材 |
| LocalColorEdit | 稳定 mask/区域定位、目标色或配方约束、启用状态、来源版本 | 临时选区引用作为唯一持久依据 |
| MaterialProfileVersion | 原始校准数据、色值/TD 来源、模型参数、版本与适配器版本 | 修改名称时暗中改预测结果 |
| DerivedArtifacts | preview/layers/mesh、输入指纹、状态与诊断 | 持久项目的唯一真实内容 |
| ViewState | 当前板块/对象/子页、相机、缩放、面板位置与宽度 | 作品参数的另一套副本 |
| RuntimeSession | 后端 session、任务、回执、取消标记、临时文件 | 跨重启直接复用的持久身份 |

### 5.2 身份与不可变输入

- projectId/objectId/sourceId 独立且稳定，不以数组索引、文件名、DOM 顺序或当前选中项代替。
- 同名文件可同时存在。源资产可按哈希去重；**去重不等于共享可变编辑状态**。
- 复制对象产生新 objectId；可以共享只读源资产，工作图采用写时复制或等价隔离。
- 复制后编辑、撤销、删除副本不得影响原对象；各自局部 mask 和工具草稿独立。
- 移出打印盘保留对象与编辑，进入待排列表；删除对象才删除项目引用，且可撤销。
- 待排对象不参与当前盘碰撞、导出几何和对象计数，但仍被项目保存。
- 一个失败对象不清空其他对象。每对象可显示 ready/dirty/processing/failed 等状态。

### 5.3 Store 拆分原则

建议按项目文档、对象编辑、材料库、预设、UI 状态、任务队列分模块；Zustand 可继续使用。拆分目的在于明确所有权，不在于把大文件机械切成多个循环依赖文件。

组件负责显示与短暂交互草稿；用户提交后进入统一命令/操作入口。API 编排不写在渲染函数里。不得多个 store 各维护一份互相同步的作品真相。

迁移期间可保留旧 converter store 的适配层，但新对象模型必须能明确投影到旧服务；不能长期让“当前对象”读写一组全局参数而没有身份隔离。

## 6. 单盘 Z 计划、材料与配方

### 6.1 核心不变量

**同一打印盘在相同物理 Z 位置上，所有有实体的对象遵循同一个层边界序列。** 某个对象在某高度没有实体是允许的；不能让同高度的一件按 0.08 mm 切，另一件按 0.20 mm 切。

允许底板区间 0.20 mm、颜色区间 0.08 mm。示例：边界 `[0,0.2,0.4,0.6,0.68,0.76,0.84,0.92,1.00,1.08]`。这是示例，不是所有项目的固定数值。

必须显式表达各 Z 区间和边界，不能只比较“总层数相等”或“总高度相等”。相同层数不同层高依然违规；相同总高度不同边界依然违规。

### 6.2 数值和验证

- 使用明确单位 mm，避免二进制浮点累加造成不同边界。可用十进制、整数微米或受控精度表示，统一序列化与比较规则。
- 厚度不是层高整数倍时，不可默默 `round()` 后改变几何。显示可选的合法邻近值或要求修正；确认后的值必须与 UI、预览、3MF 一致。
- 禁止 0/负层高、非有限数值、反向/重复边界；最大层数与资源预算由实际引擎限制决定并验证。
- 朝上/朝下需明确层顺序、基础面和视觉方向，不只倒序显示标签。
- 对象配方需映射到全盘材料 slot 与 Z 层段；缺材料、失效配方、非法增层阻止应用/生成，并给出对象和区域位置。
- 修改全盘计划是一个事务：先验证所有对象 → 显示影响 → 提交一次 → 使受影响派生结果失效 → 可整体撤销。
- 不允许计划修改一半对象成功、一半沿用旧层结构却看起来 ready。

### 6.3 配方语义

共享的是材料池、允许的配方库/组合和层结构约束。不同对象/不同区域允许选择不同合法材料序列，以产生不同颜色。

已有局部配方增层必须经全盘计划验证。能表达的方案投影到统一边界；不能表达则明确提示调整全盘计划或换配方。不得绕过检查“先导出让切片器处理”。

擦料塔可用性不能仅由本应用理论判断。验收必须包含目标切片器实际打开与切片，记录设备/喷嘴/材料槽位/工艺及版本。

## 7. Layout 对象编辑

### 7.1 基本操作

- 位图、SVG 混排在同一盘，参数入口一致。
- 点击列表或画布同步选择同一 objectId；取消选中不删除内容。
- 拖动位置、拖边/角修改尺寸、数值输入尺寸/坐标、旋转、锁定宽高比。
- 明确盘坐标原点、X/Y 方向、对象锚点和旋转中心；渲染、碰撞和导出用同一变换定义。
- 执行默认：对象位置以对象局部几何约定锚点表达，UI 明示；确定后不得不同格式用不同锚点。
- 数值显示精度与内部精度分离；不能来回点击导致尺寸漂移。
- 拖动期间可快速显示预览，松手提交一个历史步骤。不得每个 pointermove 都写磁盘/生成模型。
- 对象旁控件随对象移动，在边界处翻转或钳制到画布内；不能撑开画布。
- 描边改变对象有效包围盒后重新检查盘边界与重叠，但不自动移动对象。

### 7.2 自动排版

自动排版是用户明确触发、可撤销的一次操作。修改颜色、材料、图像亮度或打开页面不触发自动重排。

输入包含对象有效轮廓/边界、尺寸、旋转许可、盘边界、间距与固定对象状态（若暴露固定功能）。失败说明哪些对象放不下，保留旧布局；不可偷偷缩小对象或移入不存在的新盘。

执行默认：先保守实现不改变尺寸的二维排布；优化算法不是本次前置重点。不得把“自动”作为手动编辑功能缺失的补丁。

### 7.3 复制、待排与大画幅

- 复制偏移一个可见小距离；放不下时留为明确待排状态或提示，不越界隐藏。
- 复制共享只读源、独立变换/描边/颜色编辑/创作工具草稿。
- 大画幅分块是独立工作流：选择对象、分块尺寸/行列、接缝与关联 → 生成关联对象 → 待排列表 → 放入当前盘。
- 不建立跨盘模型。分批可作为排布辅助，活动打印盘仍只有一个。
- 分块保留原来源和分块局部坐标映射；修改/撤销分块不能破坏源对象。
- 对 SVG，分块必须在可靠几何域中执行，不通过低分辨率截图裁切冒充原生矢量分块。

## 8. 独立图像编辑板块

### 8.1 最终布局

顶部：当前对象、撤销/重做、前后对比、返回工作台、应用。
左侧：工具选择。
中央：大画布、透明背景指示、缩放/平移/适合窗口。
右侧：所选图像工具的设置，允许内部滚动。
底部：紧凑状态/历史，不常驻大段解释。

这是专用编辑工作区中的右侧工具设置，不是将整个图片编辑功能再次塞进工作台对象右栏。

### 8.2 功能分级

**首批必须实际可用：** 裁剪、旋转、翻转、伽马、亮度、对比度、饱和度、基本色相/色温调整、前后对比、撤销/重做、应用到当前对象。

**增强批次：** 选区（矩形、套索、魔棒）、选区加减/反选、选区内调整、简单画笔/擦除、色阶/曲线。用户已要求独立且更完整的图像编辑；原型里的增强工具是能力方向，不代表允许用假按钮作为交付。若分批，未完成入口禁用并明确列为未交付。

不引入完整图层合成、复杂笔刷生态或专业摄影资产管理，除非后续明确要求。

### 8.3 图像与撤销

- 原始 source 保留只读；工作图可以破坏性修改。破坏性指改变工作图像素，不指覆盖用户原文件或别的副本。
- 编辑板块维护每对象草稿与局部编辑历史，切页不丢。
- 应用前关闭/返回不自动丢弃草稿；显式提供丢弃草稿。
- 执行默认：一次“应用”形成项目级历史事件，包含前后工作图/编辑状态；编辑板块内部步骤使用局部历史。界面明确当前撤销作用域，不双重撤销同一动作。
- 拖动同一滑杆合并为一个历史动作；数值输入确认后一个动作；一次画笔从按下到抬起一个动作；无变化不新增历史。
- 应用工作图后，使依赖它的匹配、预览、几何失效；不得错误地将已失效模型继续标为最新。
- 撤销应用恢复工作图、局部颜色编辑映射、派生状态以及必要版本，不仅恢复滑杆。
- 原图/工作图/匹配结果前后对比要标明比较对象，不能把原图与不同版本预览混在一起。

### 8.4 Alpha、颜色和尺寸

- 保留透明度，不能在裁剪/调色后默认铺白背景。
- 明确 sRGB 编码、线性光计算、gamma 方向和参数范围；前后端同参数应得同结果。用灰阶和颜色测试图验证，不靠 CSS `brightness()` 冒充 gamma。
- 考虑 EXIF 方向和颜色配置读取；无法识别的颜色空间有确定转换/提示策略。
- 像素尺寸与毫米尺寸是两个概念。裁剪改变像素范围时，明确物理尺寸锚定规则。
- 执行默认：裁剪保留像素到物理尺度，物理外框随裁剪范围变化；另设“保持输出尺寸”显式选项时必须重采样/重算比例并提示。不得悄悄拉伸。
- 调色不移动选区；裁剪/旋转/翻转按同一几何变换映射 mask；插值/重采样使用定义好的 mask 策略，避免产生错误区域归属。

### 8.5 SVG 进入图像编辑

这是必须明确处理的格式边界。默认保留 SVG 源和矢量权威几何。

- 可精确表达的几何变换（裁剪、旋转、翻转）优先保留矢量语义和坐标映射。
- 填色调整若能保持矢量填充/区域身份，使用相应方式，不默认截图。
- 像素画笔、擦除等无法可靠回写 SVG 的操作，必须显式进入“位图工作副本”或先禁用并解释原因；不可静默光栅化覆盖 SVG。
- 执行默认：提供“创建位图副本编辑”，用户确定输出像素尺寸，产生独立对象并保留原 SVG；之后以位图管线处理。
- 位图副本的编辑完成不能假装仍有可编辑的原生 SVG 路径。保存格式与对象类型如实记录。

### 8.6 复用开源组件

先使用现有 CropperJS/react-cropper 完成几何编辑。调色/画笔可评估 Fabric 等成熟开源模块；完整嵌入 TOAST UI 之类编辑器要比较包体、React 兼容、历史集成、维护状态与许可证。此处是调查方向，不是批准安装某个最新版。

选型须输出简短记录：候选实际版本、许可证、所需能力、是否重复 canvas/history、增加包体、典型大图内存、撤销和透明度行为。不要为普通裁剪调色先写一套自制图像编辑框架；也不要为了“缝合”引入无法控制项目状态的独立大应用。

### 8.7 双视图扩展：并入「图像转矢量」与原地替换（R20 / P14，规划待实施）

图像编辑板块将在后续迭代（P14）升级为双视图工作区：**「像素与几何编辑」** 与 **「图像转矢量」**，并同步引入「导入新对象」能力，使选中位图对象后可直接完成矢量化预览与**可撤销的原地 SVG 替换**（保留原位置、物理尺寸、旋转与描边，自动衔接原生 SVG 管线）。完整交互契约、状态/历史事务与最佳落实时机见 **第 26 章**。

## 9. 魔棒、局部颜色与配方编辑

### 9.1 两种明确模式

颜色魔棒：在预览中选择区域 → 输入/拾取预期目标色 → 局部重新匹配 → 展示目标色与预测色差异。

配方魔棒：选择区域 → 从全盘合法配方库选具体堆叠 → 查看预测结果 → 应用。不能允许不满足 Z 计划的局部层数。

默认选当前连通区域；用户可显式切换“对象内所有同色”。无论哪种都不跨对象。矩形/画笔等辅助选区遵循同一选区文档，不新增另一份互不一致的 mask。

### 9.2 选区与局部约束

- mask 绑定 objectId/sourceRevision/坐标域。按应用时保存，不依赖后来变化的临时选区。
- 支持替换、添加、减去、反选、清空；明确容差单位及适用颜色空间。
- 点击产生即时视觉反馈，但权威选区等待服务端确认；不自行伪造 revision。
- 调整匹配模式、材料版本或 gamma 后，已应用的目标色/配方约束继续存在；派生结果重新计算。
- 重新导入另一张图是换源操作；旧 mask 不可盲目套用，必须明确迁移或清除并可撤销。
- 几何变换可映射的局部约束必须映射；不可映射时提示受影响项，不能静默改为全图。
- 多项局部约束重叠采用确定顺序：执行默认按用户应用顺序后者覆盖前者，原约束不删除，可关闭/重排（若暴露重排）。保存顺序。
- 目标色约束与指定配方冲突时，后应用的约束在重叠区生效，UI 展示实际生效项；不得同时显示两个都生效。
- 超出实际可实现色域显示预测色和差异，不显示“匹配成功”等于色值完全一致。

### 9.3 编辑事务与并发

延续现有 `operation_id`、`editor_content_revision`、`selection_revision` 和 commit receipt 契约。前端提交内容前同步占位，同一 session 内串行；依赖选区的编辑等待选区确认。

| 结果 | 正确行为 |
| --- | --- |
| committed + 完整结果 | 投影业务结果、同步版本、释放屏障 |
| failed 且未发布 | 恢复旧状态、保留可理解错误 |
| pending/unknown/响应丢失 | 查询同 operation 回执；保留草稿，阻止依赖操作 |
| committed 但投影缺失 | 补同步，不只改 revision 就放行 |
| 用户切页/切对象 | 确认原操作归属，不把响应写入当前对象 |
| 派生 GLB 失败 | 内容提交仍成立，标记预览失败，不回滚已提交颜色 |

撤销/重做也属于有身份的内容操作。请求取消不等于服务端没提交。服务端发布后失败不能伪报已回滚。

## 10. 颜色分配与匹配重构

### 10.1 分开四个概念

1. 原图颜色/区域：输入内容。
2. 目标颜色：用户期望，可能来自编辑。
3. 候选可实现颜色及配方：材料、TD/校准、合法层计划决定。
4. 预测匹配颜色：选定配方通过预测模型得到的输出。

“K-means 色数”“输出不同配方/颜色预算”“耗材槽位数”不是同一参数。现有量化滑杆不能直接重命名为材料数量。

### 10.2 两种模式

| 模式 | 优先目标 | 典型行为 |
| --- | --- | --- |
| 色块细节优先（色相范围优先） | 保住重要区域的可区分性和色相覆盖 | 小面积蓝眼睛不能仅因面积小被橙红头发渐变挤掉 |
| 颜色渐变优先 | 平滑表现主要渐变的顺序与层次 | 连续明暗/色相过渡优先，避免阶调倒置和大段塌缩 |

两种模式都遵守用户局部约束，都需要重新设计/评估，不是将现有不明确行为拆成两个标签。

### 10.3 必须分析的数据

匹配前区分区域面积、连通性、局部边界对比、色相/明度分布、近边缘抗锯齿梯度、真正的小细节和连续大渐变。面积只能是特征之一。

不能把所有低饱和色当噪声：黑轮廓、灰色主体、皮肤阴影可能重要。不能把所有窄区域当噪声：眼睛、线稿和小字可能是主要内容。

抗锯齿产生的中间色可以降低配色预算优先级，但不能通过删除对应几何达成。颜色合并与几何删除是不同操作。

### 10.4 推荐算法组织（允许有证据地替换）

1. 保留源几何与 alpha，建立区域/采样特征。
2. 生成合法可实现候选色及稳定 recipeId，绑定材料版本和 Z 计划。
3. 处理用户显式目标色/配方约束。
4. 细节模式先分配代表性区域/色相族及关键边界对比，再用剩余预算补渐变。
5. 渐变模式针对连续区域优化色序/明度序和重建误差，抑制量化噪声造成的预算浪费。
6. 对候选不足导致的冲突输出诊断，而非宣称所有细节必然保留。
7. 发布预测颜色、区域映射、合法配方与诊断，使用统一结果供预览、局部编辑和导出消费。

具体颜色空间、距离和权重通过测试图与现有实现对比确定。已有 LCH 色相感知路径要评估复用。不得无理由把复杂模型改成 RGB 最近邻，也不得凭空宣称某个距离指标保证视觉效果。

### 10.5 不可能约束与可解释性

颜色预算小于必须区分的区域数时，不可能全部给独立颜色。显示预算冲突和受影响区域，允许增加预算/材料、换模式或用户指定优先目标。禁止死循环重试或偷偷增色超预算。

执行默认：细节模式可对用户魔棒明确编辑的区域给更高优先级；这不允许突破指定配方、层计划或材料限制。

### 10.6 验收图集

- 橙红渐变头发、肉色皮肤、蓝色小眼睛、黑描边角色；多档预算比较两模式。
- 纯灰阶连续渐变：检查明度序、阶调塌缩和边缘噪点。
- 彩虹/跨色相渐变：检查色相覆盖与连续性。
- 小字、小图标、细线、孤立小色块：不能全部当噪声。
- 半透明边缘、抗锯齿、模糊边缘：不抢占主要语义区域预算。
- 稀有材料色、近似同色、极小候选集合、无合法配方：明确降级和失败。

评价记录：每重要区域是否可区分、相邻区域对比变化、色差分布、渐变顺序、输出实际色数/配方数、运行时间。不能只报告全图平均误差。建立旧基线后再设性能/质量门槛，不制造历史数据。

## 11. SVG / 矢量转换重构（独立交付项）

> 本章是核心要求，不能并入“顺手修几个 bug”，不能在前端完成后遗忘。用户明确报告细小矢量细节被转为透明，造成破面与穿孔。必须贯穿源 SVG 到最终网格验证。

### 11.1 必须区分的三种情况

| 情况 | 正确处理 |
| --- | --- |
| 源 SVG 的真实孔洞/未绘制区域 | 保留为空，不擅自填实 |
| 有效细小色块/细线/窄连接在转换中丢失 | 视为转换缺陷，定位并修复，不归咎于“细节太小” |
| 几何保留但当前喷嘴/工艺不可打印 | 保留原几何，定位提示；不能静默改形 |

“无法打印”与“无法构造有效网格”不同：前者允许保留并警告，后者需明确失败和诊断，不能输出损坏模型假装成功。

### 11.2 不变量

- 原始 SVG 字节、视口/viewBox、源 bbox、单位、源到 mm 比例必须可追溯。
- 遵守现有 source / integer working / integer print / output 坐标域契约。
- 所有共享边界使用同一打印网格、节点化和所有权规则；不在各区域独立浮点 round 后期待无缝。
- 保留绘制顺序、fill rule、孔洞嵌套、裁剪关系和支持范围内的透明语义。
- 不将打印尺寸反推为新的源几何权威；缩放往返不能逐次损失细节。
- 所有颜色/配方合并保持几何覆盖域，除非用户显式执行擦除、裁剪等内容操作。
- 描边、分块、辅助结构不得把基础可见色区的有效几何误删。
- 几何缓存键包含源内容、坐标契约、原生扩展版本/摘要及所有实际影响几何的选项。
- 不因一次异常偷偷换网格精度、跑旧后端或删除失败区域后重试。

### 11.3 必查管线

按阶段保存可选诊断（开发模式，不污染正常产品 UI）：

1. SVG 解析后的路径、区域、绘制顺序与透明区域。
2. 变换/裁剪/描边后的权威工作域几何。
3. 色区与 recipe 关联、颜色合并前后覆盖区域。
4. 投影到打印整数网格后的分区与所有权。
5. run/material 分组联合后的轮廓与孔洞。
6. 三角化前后面域、边界与面积。
7. Z 挤出、辅助模型合并后的网格。
8. 3MF 写出后重新读取的对象/材料/几何。

定位“透明化”发生在哪一步，用同一份最小 SVG 复现。不能只修改最终渲染 alpha 来掩盖模型已缺面。

### 11.4 调查清单

- 面积/长度阈值、dust 清理、buffer(0)、简化、轮廓过滤是否删除正面积区域。
- alpha 阈值是否把有效填色变成透明。
- color/label 索引是否在量化或配方映射后失配。
- 内外环方向、evenodd/nonzero、嵌套变换是否错误。
- point-touch/shared-edge 情况是否在 union 中形成自接触多边形并被清理掉。
- 坐标量化是否让短边/窄连接落在不一致网格。
- 三角化失败是否被 catch 后返回空区域。
- “底板轮廓”是否错误依赖打孔/磁铁腔等辅助背板，而非源 alpha/色区。
- 多对象共用 native/cache 结果时是否丢失 source domain 或材料 owner。
- 线程/进程恢复、deepcopy、序列化是否丢失精度元信息。

### 11.5 必须保留的现有技术边界

现有打印投影 `project_print_regions` / `resolve_vector_writer_grid_mm` 及坐标契约是调查基线。原生 `BuildFilledFaces`、paint order 所有权、真实未着色孔洞回查等逻辑不能被简单替换为每色独立 buffer/union。

如必须变更原生模块，先补最小失败用例，再说明旧契约哪一部分失效、如何更新缓存 schema 和进程传输。不得仅改 Python 包装而未验证实际加载的 native 版本。

### 11.6 回归样例矩阵

| 样例 | 验证目标 |
| --- | --- |
| 极小独立三角形/小圆色块 | 正面积细节不消失 |
| 很细的长线、短线、尖角 | 不被面积过滤统删 |
| 两大块之间窄连接 | 连接关系不意外断裂 |
| 紧邻不同色块共享边 | 无缝隙、重叠和颜色 owner 串位 |
| 点接触、短边接触 | 不因修复几何吞掉一个区域 |
| 有意孔洞、环中环、多层嵌套 | 真实孔洞和填充规则正确 |
| 自交路径及支持的 fill rule | 有确定行为；不支持则明确诊断 |
| 负坐标、半网格位置、大/小尺度 | 舍入与源比例一致 |
| 多级 transform/clipPath | 解析与后续编辑坐标一致 |
| stroke 转几何、圆角/尖角/端点 | 宽度/拐角与最终模型一致 |
| 不同不透明度、透明背景 | 不把有效不透明结构误认为孔洞 |
| 色区合并、局部目标色/配方覆盖 | 改色不改变几何覆盖域 |
| 缩放→描边→分块→导出 | 全链路保持坐标与接缝 |
| SVG + PNG 混排、复制再编辑 | 独立对象与缓存正确 |

每个样例至少检查区域/孔洞/连通关系、分区覆盖差、边界一致性、网格有效性，以及最终可见模型。允许的数值容差来自明确打印网格与表示精度，不能随失败样例随意放大。

### 11.7 用户反馈

给出对象、区域位置、问题类型和当前尺寸/工艺相关依据；可在预览定位问题。默认保留原始几何。任何未来“修复/加粗/填充”必须是显式可撤销操作，显示前后差异，不属于本章默认转换行为。

### 11.8 完成门槛

不能仅凭截图像原图就通过。至少有一个原先能复现细节丢失的最小案例，证明解析、分区、三角化、网格、3MF 全链路修复；真实孔洞样例同时保持正确；不同尺寸与混合对象回归通过。

## 12. 耗材档案二校

### 12.1 用户入口

耗材与校准 → 选耗材 → 参数二校。输入：色值、TD（单位 mm）、数据来源（厂商/仪器）、可选仪器/批次/备注。色值优先提供 sRGB HEX/RGB 输入与颜色选择器；与现有颜色逻辑一致，不强迫用户理解内部模型。

现有梯度卡打印、测量、提取流程保留。不要添加肉眼“差不多”校准。

### 12.2 数据意义

- 耗材显示色与预测用的校准色分字段或有明确角色。
- 原始测量、原校准版本保留，二校生成新版本。
- 已有项目引用确定版本，库中新版本不静默改变旧项目；用户可预览影响并升级。
- 修改名称/备注不触发预测模型重拟合；修改有效二校参数才使依赖匹配失效。
- 原始 TD 与来源始终保存，不只保存换算后的 E/k。

### 12.3 TD 适配约束

现有档案模型具有 RGB 通道参数，单个 TD 标量和一个显示色不天然唯一决定全部通道参数。禁止拍脑袋设置 `k=常数/TD` 并声称物理正确；旧代码中的 TD heuristic 也不能未经验证直接移植。

任务步骤：核对现有预测公式、数据意义及测量条件 → 明确二校参数作用 → 设计可版本化适配器 → 以真实梯度/不同厚度/不同底色样本验证 → 保存适配器版本和诊断。

若数据不足以唯一估计，使用清楚记录的受限模型/保留原参数部分，并报告近似来源；不能假造测量精度。执行默认优先在已有有效档案上做二校，不把不足数据悄悄升级为高置信度新物理档案。

### 12.4 验收

- 合法 HEX/RGB/TD 可保存，非法/负值/非有限数据被拒绝；0 的语义明确，默认不接受无物理定义的 0 TD。
- 新版本实际影响匹配预测，而不只是色卡 UI 变色。
- 原版本可恢复，项目重开绑定不变。
- 无需 TD 的旧档案继续工作；不能要求所有旧用户重建档案。
- 色卡档案、项目文件、兼容导出对新字段都有明确处理。

### 12.1 耗材录入与可达色域

- 「配方查询」提供「叠层配方」和「可达色域」。色域查询的输入是耗材集合、叠层数、层高与白／黑基底。显式查询时穷举从基底到表面的全部有序配方，按 8 位 sRGB 去重，使用同一结果集生成 CIELAB 2D／3D、RGB 投影、色相与亮度／饱和度图。
- 查询默认五层、0.08 mm、白基底，叠层数用滑条在 1–10 层间调整。每次支持最多 64 种耗材与 1,000 万条配方，可穷举 5 种耗材的 10 层组合。色数、坐标范围与 2D 凸包使用全量结果，图表超过 4,000 个散点时均匀抽样并标注预览点数。
- 「耗材录入」包括梯度卡提取和批量虚拟耗材。虚拟档案需要 HEX 和正数 TD（mm），名称可选。档案记录原始输入、估算模型和零次实测，沿用耗材库、版本、ZIP 和配方求解流程。在选择虚拟耗材时提示预测可能与实际印色有偏差。
- 虚拟档案使用中性吸收估算 `neutral_attenuation_v1`。线性 sRGB 初始化 `E`，三通道用相同的 `ln(10)/TD`，表示在输入距离处保留 10% 的基底差值。该约定专用于虚拟档案，梯度卡拟合和实测档案的二校路径沿用既有契约。

## 13. 预览体系

### 13.1 共用结果源

二维整体预览、分层图像、堆叠列表、3D 网格和导出必须来自同一已确认内容快照及材料/层计划版本。允许不同生成耗时，不允许把旧结果标为当前。

每个派生结果携带 projectId/objectId、内容版本、选区版本（实际相关时）、工作图指纹、材料版本、Z 计划版本、匹配/几何配置指纹。缓存可只使用真正相关字段，但不能遗漏依赖。

### 13.2 保留 Lumina 的窗口逻辑

复用或有测试地改造 `LayerMaskViewerDialog` / `CanvasPreviewSurface` / `PreviewHoverInspector` 的能力：上一层/下一层、层索引、缩放、平移、重置、透明背景、像素坐标与颜色取样，以及现有可用的放大检查。

在**同一现有形式的窗口**增加模式：整体预测色 / 分层。右栏预览页提供缩略图和打开该窗口入口。不要另建一套与现有组件脱节的 fake preview。

### 13.3 整体预测色

- 显示已匹配配方合成的预计颜色，不是原图、用户目标色或材料显示色的直接填充。
- 整体模式不显示无意义的逐层按钮/滑杆；回分层恢复上次层号。
- 切换模式保留相机缩放/平移，除非源尺寸改变后必须重新拟合；显式重置按钮可回到适合窗口。
- 鼠标悬停显示该预览实际像素值；若显示目标色与预测色，必须各自标注。
- 对 alpha 孔洞显示透明，不以背景色当成打印材料。
- 加载、过期、失败、尚未匹配有明确状态；不能把原图冒充预测结果填空。

### 13.4 分层与堆叠

分层预览是当前层材料/几何真实结果，不能整张对象染一个颜色冒充每层数据。显示实际层号、Z 区间/高度、材料颜色，并与统一计划一致。

堆叠页展示当前点/区域的完整材料序列；层很多时滚动或虚拟列表，**不能只显示前 8 层而隐藏其余层**。无选区时明确采样点或对象摘要，不能随便显示一个配方当全对象配方。

### 13.5 并发和故障

旧任务完成只更新其原始对象的适用版本，不跳选对象、不抢页面焦点。材料改变后所有关联对象标为需要重算；任何旧预测图不得覆盖新结果。失败可重试，成功结果不能在失败清理里一起删掉。

## 14. 导出预设与 3MF

### 14.1 预设结构

设备预设（设备/喷嘴/盘尺寸/目标切片器）、耗材预设（材料身份/槽位/相关打印参数）、工艺预设（明确可支持参数）分开保存，允许保存常用组合。

预设有稳定 ID/版本；内置预设只读，用户编辑另存副本或显式覆盖自己的预设。切换预设前处理未保存调整，不能直接丢弃。

### 14.2 生效规则

必须建立单一参数解析器，UI 展示和 exporter 使用同一结果。

执行默认优先级：引擎/设备硬约束 → 项目 Z 计划与明确产品参数 → 用户合法覆盖 → 所选工艺/耗材/设备默认 → 引擎默认。硬约束是校验或阻止，不是无提示偷偷改值。每字段应标明来源与覆盖情况。

特别是层高：工艺预设不能私自覆盖对象已生成几何所依赖的全盘 Z 计划。存在冲突时要求重建计划或换预设。

### 14.3 导出前检查

检查盘外/重叠（按产品可导出规则区分 warning/error）、对象生成状态、有效几何、材料映射、配方合法性、统一层计划、预设兼容、未确认操作和过期缓存。

导出捕获不可变全盘快照。生成过程中后续编辑不改变该次包；完成后说明结果对应的快照，若当前项目已变化，不把旧结果标成最新。

### 14.4 原有边界必须保留

Samina 负责几何、排版、设备/材料选择事实与明确工艺意图；FatCat 负责原生切片器元数据合成；`neroued-3mf` 单次最终写包。使用公开入口，不读取 FatCat 私有包文件，不在写完包后乱改 ZIP。

保留未知 native project settings；材料 slot 不能都映射模板第 0 行，底板通道不能假定 0，名称不能只识别英文。LUT 格式和真实 keyed recipe 必须保留。

### 14.5 验收

- 至少两个明显不同工艺预设，导出包内对应字段实际不同，来源与界面一致。
- 多对象物理尺寸/位置/旋转/描边与 Layout 一致。
- 材料映射、区域配方和层边界一致；切片器打开后无丢对象/丢颜色。
- 最终文件在源 session 关闭或切换后仍可下载直到 TTL 到期。
- Bambu Studio 为重点验证对象，已有 OrcaSlicer 支持路径不无意破坏；记录实际测试的软件版本。未经运行不得声称都支持擦料塔。

## 15. 状态继承、配置持久化与恢复

### 15.1 状态作用域矩阵

| 状态 | 对象切换 | 页面切换 | 项目保存/重开 | 应用重启 |
| --- | --- | --- | --- | --- |
| 对象变换/描边/颜色约束 | 每对象独立 | 保留 | 保留 | 恢复已存或恢复副本 |
| 图像编辑草稿 | 每对象保留 | 保留 | 保存为显式草稿状态 | 恢复副本保留 |
| 全盘材料/Z 计划 | 全盘共用 | 保留 | 保留 | 保留 |
| 活动对象/页签/相机 | 按工作区记录 | 恢复 | 项目视图状态保留 | 恢复上次工作 |
| 创意功能参数/定制页草稿 | 每对象/功能保留 | 保留并恢复功能页 | 保留 | 保留 |
| 模型贴图工作区 | 与图像转换对象状态隔离 | 保留模型/UV/姿态/贴图/相机 | 保存可恢复来源与配置 | 恢复模型贴图工作区 |
| 当前选区 | 每对象持有 | 保留 | 可恢复快照 | 以确认快照恢复 |
| 最近撤销历史 | 按明确作用域 | 保留 | 有界检查点/日志 | 有界恢复 |
| 主题/语言/面板偏好 | 应用级 | 保留 | 不被项目强制覆盖 | 保留 |
| 设备/材料/工艺用户预设 | 应用库+项目版本引用 | 保留 | 必要引用/快照可移植 | 保留 |
| session/临时 URL | 不串用 | 可复用有效 session | 不作为权威保存 | 重建 |
| 正在运行任务 | 绑定原对象 | 继续或显式取消 | 不序列化进程句柄 | 标记中断，恢复可重建输入 |

### 15.2 显式保存与自动恢复

- “保存项目”写用户选择的项目文件，成功后标记对应版本已保存。
- 自动恢复写独立恢复区，不悄悄覆盖用户文件。
- 恢复与保存都有原子写入：临时文件 → 校验 → 原子替换/版本指针；保留最后完整快照。
- 保存等待相关内容/选区提交确认，再捕获一致快照；unknown 操作时提示同步，不保存混合版本。
- 磁盘满、无权限、文件锁、序列化错误不得显示已保存；dirty 保留。
- 同一个文件外部改变时提供冲突处理，禁止直接覆盖。
- 启动默认恢复上次项目/工作区；有异常恢复副本时说明时间和来源，允许恢复/忽略，不静默用旧文件覆盖新恢复数据。

### 15.3 历史预算（执行默认）

近期撤销恢复采用有界历史：起始目标最多 100 个有效操作或 256 MiB 历史资产预算，先到者生效；大操作至少保留当前完整状态，预算不足时明确说明历史裁剪。此数字是可调初始工程预算，不是已验证性能结论，也不覆盖现有单快照安全上限。

滑杆合并、笔画合并、共享只读资产和压缩检查点降低占用。不能无限保存整图副本直到内存耗尽；也不能为了预算静默丢掉当前编辑。

历史截断提示不需每次弹窗，可在历史面板说明最早可恢复步骤。撤销、重做、截断后的保存与恢复均需测试。

### 15.4 配置迁移

Samina 使用独立用户配置命名空间，不覆盖 Lumina 的目录/键。支持主动导入旧设置，记录版本并迁移。缺失/部分旧配置使用安全默认；未知字段能保存则保留，不能处理的列诊断。

设置需要区分应用偏好、项目文档和资产库；禁止一个大 localStorage JSON 成为全部持久化方案。Electron 通过受控文件服务保存真实资产；renderer 不随意获得任意文件系统权限。

### 15.5 崩溃恢复验收

在导入、调色提交、修改全盘计划、保存写临时文件、导出进行中等边界模拟中断。重启后只恢复一致状态，不出现半个对象、错配材料或新参数配旧网格。损坏恢复文件有可理解错误并可回到最后有效版本。

## 16. 项目格式与 Lumina 兼容

### 16.1 Samina 原生项目

定义带 schemaVersion 的可迁移文档，包含源资产、工作图/编辑数据、对象身份与变换、局部约束/选区、材料校准版本、全盘计划、预设引用/必要快照、待排/分块关系、工具草稿和视图状态。

可用容器+manifest+资产目录，也可在已有项目格式上合理扩展；在实施格式任务中确定扩展名/编码，不让每个模块自行决定。禁止 pickle 和旧临时路径成为交换格式。

现有 v5 `asset.primary` 与 `asset.editor` 逻辑、SHA/尺寸校验、安全解压上限应复用或显式迁移；不要重新发明弱校验导入器。

### 16.2 读取 Lumina

识别实际支持的文件类型/schema/版本；源资产与已有编辑快照优先恢复。单对象映射为单个 ObjectDocument，多文件转换为独立对象。无法可靠恢复的字段逐项说明，不能用默认值冒充已恢复。

旧 recipe/LUT/材料身份映射保持稳定。原始文件不改，迁移后另存 Samina 项目。尚未支持的版本给明确错误，而非以空项目“成功打开”。

### 16.3 兼容导出

额外入口“导出 Lumina 兼容副本”，先选择明确目标格式/版本，再显示：可无损保留 / 可转换 / 必须舍弃 / 无法导出。

不能预先声称 Lumina 单对象格式支持 Samina 全盘所有对象。若目标只能单对象，执行默认提供当前对象导出或逐对象文件打包，并列出全盘布局/跨对象关系不能保留的事实；禁止偷偷合并为截图。

确认差异后生成新文件；原 Samina 文件、当前文档和历史不变。用户取消不产生降级修改。舍弃项清单应可随导出保存为报告。

### 16.4 格式安全

校验大小、解压大小、路径穿越、哈希、引用完整性、数组形状、材料索引和未知枚举。损坏 mask 不能自动扩成全图。输入文件不得执行脚本、外部 SVG 资源或任意模块代码。

## 17. 计算、缓存与任务生命周期

### 17.1 失效矩阵

| 变化 | 应失效 | 不应无故失效 |
| --- | --- | --- |
| 对象位置/盘内旋转 | 全盘布局检查、导出场景 | 局部配色与源像素内容（几何依赖另判） |
| 尺寸/描边 | 对象几何、打印性检查、布局有效性、相关预览 | 原始资产 |
| 工作图像素/裁剪 | 匹配、局部映射校验、几何、所有相关派生物 | 其他独立对象 |
| 局部目标色/配方 | 受影响区域/对象匹配和分层/模型 | 无关对象的源与编辑 |
| 全盘材料/校准版本 | 所有关联对象配色/分层/模型 | 布局位置、原图 |
| Z 计划 | 所有关联层配方/模型/导出校验 | 原始源和用户目标色 |
| 工艺预设非几何字段 | 导出配置与有效值 | 不相关源、选区、配色 |
| 主题/导航/面板宽度 | UI | 任意业务结果 |

必须用实际依赖调整此表，不能机械只按字段名决定。例如尺寸改变若影响细节分析/抗锯齿，相关匹配缓存也需失效。

### 17.2 任务规则

- 重 CPU 任务在 worker；入口顶级可 picklable，进程间传可序列化参数/文件引用。
- 每任务有输入快照与归属，完成时校验依赖指纹；取消是合作式状态，不假定进程已停止。
- 同对象内容编辑串行；不同对象可有界并发，不为了速度启动无上限 worker。
- 缓存区分可重算预览与最终下载；source session 销毁不能提前删除最终下载。
- 日志记录 objectId、operationId、版本与阶段，不记录不必要的用户文件内容。
- 复用结构化日志和领域错误映射；不要在 core 抛 HTTPException。

## 18. 测试、性能与证据

### 18.1 分层验证

1. 单元/属性测试：不变量、合法性、版本和坐标。
2. 集成测试：实际 API、worker、缓存、事务、持久化与文件。
3. 前端交互测试：多对象状态、导航、草稿、弹窗/分区和旧响应。
4. 端到端桌面检查：完整操作、保存重启、导出切片。
5. 视觉检查：深浅主题、高密度、窗口高度、长文本/滚动和真实图像。

测试应针对用户可观察行为和失败路径，不只断言组件存在、函数被调用或快照字符串相等。图像/几何测试需有源样例、可解释指标和容差依据。

### 18.2 跨功能关键场景

| ID | 场景 | 必须满足 |
| --- | --- | --- |
| A01 | 导入 2 PNG + 1 SVG，逐个改尺寸/描边/颜色 | 三者独立且都能编辑 |
| A02 | 复制对象，改副本并撤销 | 原对象源、mask、结果不变 |
| A03 | A 正在匹配，切 B 并编辑，再收到 A 结果 | B 不被覆盖，A 状态可追溯 |
| A04 | 多页切换后返回编辑 | 对象、选区、相机、工具草稿保留 |
| A05 | 保存/重启，含局部配方和编辑草稿 | 可继续编辑，不只看到截图 |
| A06 | 统一计划含 0.20/0.08 两区，多对象导出 | Z 边界一致，真实切片验证 |
| A07 | 当前计划不允许的局部增层 | 提示并阻止，其他对象不损坏 |
| A08 | 角色小蓝眼睛 + 渐变头发，有限预算 | 细节模式保住可分辨区域；预算不足有说明 |
| A09 | SVG 微细结构与真实孔洞同图 | 前者保留，后者不填 |
| A10 | SVG 缩放、描边、分块、改色后导出 | 无新增破面/孔洞，坐标一致 |
| A11 | 二校 TD/色值后重算、撤销版本选择 | 预测实际变更，旧项目版本不被替换 |
| A12 | 两种导出预设切换 | 生效表和 3MF 内容一致 |
| A13 | 文件保存失败/损坏恢复/丢回执 | 不伪成功，不丢已提交内容 |
| A14 | 兼容导出确认/取消 | 原项目不变，损失清单真实 |
| A15 | 32+ 层、很多对象、长错误、小窗口 | 根页面不增高，最后内容可滚动访问 |
| A16 | 在工作台右栏「高级设置」折叠卡片中分别配置拼图/浮雕/掐丝/挂件环/磁铁槽（透明镀层仅在全局视图开关），切对象/切页/返回与保存重开 | 各对象附加功能参数独立持久化不串值；全局透明镀层仅在全局视图生效；大画幅与模型贴图/创意工坊各自保持独立边界 |
| A17 | 整体预测色/分层切换、缩放/取色 | 同快照，值真实，窗口内操作 |
| A18 | 导出后关闭源 session 再下载 | 文件在 TTL 内仍可取得 |
| A19 | 独立进入模型贴图，导入模型、选表面并放置贴图，再切图像转换、返回及保存重开 | 独立页面与控件；模型/UV/姿态/贴图/相机保留，两个板块互不覆盖；真实预览/生成与原几何契约一致 |
| A20 | 在图像编辑页导入或选中位图对象 → 在「2D 选色与魔棒」视图执行局部选区/改色并确认回执、返回工作台生效；在「图像转矢量」视图调参转换并分屏预览 → 点击「替换为 SVG」→ 撤销/重做 → 保存重开 | 2D 选色/魔棒编辑在图像编辑页内完成且与工作台会话/回执/3D 预览完全同步；原位图被生成的 SVG 原地替换（位置/物理尺寸/旋转/描边一致且进入原生 SVG 管线）；撤销完整恢复原位图与局部编辑快照、重做无损切回 SVG；保存重开不依赖临时 API URL |
| A21 | 打开右栏「配置」页签查看预设/生效参数/堆叠顺序，修改合并速度（内墙/稀疏/实心/顶面联动）、统一线宽与独立外墙线宽及 Arachne `min_feature_size`，导出 3MF 并在切片器/读取器核对 | 「配置」页签上方承载预设与生效参数、底部展示原堆叠内容，「预览」页签不再堆砌预设面板；导出 3MF 内 4 项速度值恒等、非外墙线宽恒等且外墙线宽独立、默认与固定切片不变式（单调线、1 底 0 顶壳、关闭狭窄内部实心填充识别、100% 直线稀疏填充、1 墙、分辨率 `0.0`、间隙闭合半径 `0.04`、默认线宽 `0.45`、首层流量 `1.1`、速度 `50/100/50/500`）与 UI 生效表 1:1 一致 |
| A22 | 两个在盘对象（PNG、SVG）加一个待排对象，切换右栏作用域，改全局设置与一个可覆盖字段，切对象、取消选择、撤销重做并冷重开，核对预览及最终导出 | 全局值下传所有对象的有效输入；受控对象覆盖只影响该对象，恢复继承后追随全局；对象视图隐藏视图颜色、视图透明度及整盘层设置的可编辑控件；既有共享 Z 契约保持一致 |
| A23 | 批量录入虚拟耗材（Hex + TD，Fresnel 边界 Kubelka-Munk 模型）→ 执行只读 TD 拟合对比 → 在 4 视图可达色域工作台探测目标色 → 使用 `kubelka_munk_secondary_v2` 预览 1–10 层对比色带并提交二校 → 将虚拟耗材无损晋升为实测 Stage A 版本并回滚/升级旧项目 | 只读对比与二校预览零落盘修改；虚拟耗材与实测耗材共用同一 `material_profile_id` 晋升且旧项目版本绑定不崩可手动升级/撤销；4 视图可达色域与前向物理模型一致 |
| A24 | 在干净 Windows 环境安装 NSIS 包及解压便携版 ZIP（无预装 Python/Node），测量冷启动首帧与后台就绪耗时；加载 5+ 对象整盘及大画幅图验证 2D/3D 流畅交互，并连续切换项目/预览 10 次核查资源释放 | 双产物零外部依赖可独立启动；冷启动首帧 ≤ 1.5s、后台服务就绪可交互 ≤ 5s（带阶段反馈无白屏）；5+ 对象与大画幅交互流畅，连续 10 次切换无 WebGL 上下文/Blob URL/后台子进程泄漏 |

### 18.3 性能原则

记录基线机器、输入尺寸、对象数、图层数、材料数、冷/热缓存、阶段耗时、峰值内存和结果大小。性能目标不得脱离输入规模。

拖动/选中/滑杆交互不等待完整网格生成；重运算去抖或提交后触发，有进度与取消。大图缩略交互可用较低分辨率，但最终结果必须明确切换到全质量，不能把低分辨率结果偷偷导出。

SVG 小细节测试不能为性能让步被删除。若成本高，优化缓存/分区/worker，不篡改几何正确性标准。

### 18.4 仓库验证命令

使用当前仓库要求的 Python 3.12 和 pnpm 锁定版本。依赖缺失时明确说明，不随意用系统其他版本测试后声称等价。

- 后端针对性 `python -m pytest <实际相关测试路径>`。
- 前端非 watch 测试 `python scripts/run_vitest.py <实际相关参数>`，不要猜测不存在的测试文件。
- `frontend/` 下 `pnpm build`、`pnpm lint`。
- 需要 smoke 时 `python scripts/run_smoke_tests.py`。
- 触及广泛管线/用户明确要求全回归时 `python scripts/run_full_tests.py`。
- 日志/异常改动遵守根 AGENTS 的专门检查。
- 性能改动使用现有 profiling/regression 工具，并保留真实可重复数据。

每阶段报告命令、结果、人工步骤、未测项；失败不能由删测试/放宽容差/关闭 lint 草率解决。文档本身不要求运行应用测试。

## 19. 分阶段实施任务

### P00：基线、样例与执行边界（已完成核心基线）

- [x] 建立独立主题分支，保留用户工作区改动。
- [x] 核对 HEAD、依赖锁文件、启动/测试说明；记录实际可用环境。
- [x] 整理需求 ID 与模块映射，补现有单对象/多对象/矢量/导出行为样例。
- [x] 创建最小 SVG 细节丢失复现集及颜色对比样例（`case_001_detail_contract.svg`、`audit_svg_8stage.py`）；后续按需持续接纳真实用户 SVG 坏例。
- [x] 记录旧项目格式、校准档案、LUT、3MF 样本和许可来源。
- [x] 将本计划的“必须”与当前根 AGENTS 做窄范围衔接；保留原有 editor/geometry/export 技术约束。

### P01：项目文档与对象身份（已完成）

- [x] 定义 schema、单盘、对象、源资产、工作图、编辑约束、材料版本和派生结果身份。
- [x] 完成既有单图状态的适配，不破坏原编辑回执。
- [x] 多图导入创建独立对象，不清空其他对象。
- [x] 复制、移出盘、删除和恢复实现正确所有权。
- [x] 定义原生项目格式（`samina-project-archive` v1）与迁移边界，保留源资产。

### P02：操作队列、版本、历史与保存基础（已完成）

- [x] 为请求/结果增加项目和对象归属，建立明确输入快照（`PlateEditorSnapshot` / `capturePlateInputs`）。
- [x] 接入已有 operation receipts、内容/选区 revision 和串行屏障（`editorBridge.ts`）。
- [x] 定义项目历史（256 MiB 预算）与图像草稿历史作用域，实现无变化不记历史。
- [x] 原子保存、IndexedDB + 磁盘原子自动恢复、schema 迁移与异常恢复。
- [x] 旧响应、丢响应、切页、切对象、取消与重试测试（A03/A04/A05/A13）。

### P03：桌面外壳与独立页面（已完成）

- [x] 紧凑标题/导航（7 项顶级板块）与项目工具栏。
- [x] 三栏工作台、右栏双视图五页签、固定底部预览/保存/导出。
- [x] 独立图像编辑（三视图）、模型贴图、耗材与校准、LUT 管理、创意工坊和设置的路由/状态。
- [x] 创意附加功能收拢至右栏「高级设置」折叠卡片；模型贴图独立导航和工作区。
- [x] 内部滚动、可调整侧栏、各专用页的固定关键操作。
- [x] MD3 语义主题 token、深浅主题、i18n、键盘焦点、ⓘ 帮助与 A15 多视口验收（8/8）。
- [x] 临时底纹以独立资源接入，可替换且不进入输出。

### P04：全盘计划与真 Layout（已完成）

- [x] 统一 Z 序列（`core/plate_z_plan.py` 整数微米边界）、材料 slot/配方合法性验证。
- [x] 对象手动拖动、尺寸、位置、旋转和宽高比。
- [x] 独立描边、有效包围盒、越界/重叠检查。
- [x] 自动排版作为显式可撤销操作（`arrangeCommand`）。
- [x] 全盘设置事务、受影响对象失效与撤销。
- [x] 待排对象和复制行为全链路（A01/A02/A06/A07）。

### P05：图像编辑与局部改色（协作者开发中 — 保护红线）

> 状态：基础三视图（P14）与编辑回执/裁剪旋转遮罩迁移事务已落地；Phase 2 高级工具与局部改色增强由协作者独立推进，合流前严禁修改其核心文件。

- [x] 完成组件选型记录，复用现有裁剪能力与三视图工作区。
- [x] 首批图像工具真实运算、alpha/颜色空间与裁剪/旋转后遮罩映射事务。
- [x] 草稿、应用、局部/项目历史和换页恢复。
- [ ] 协作者合流：颜色魔棒/配方魔棒深度增强、稳定 mask 与局部约束收口。
- [x] SVG 原生裁剪、旋转和翻转（`d973b75a`：`transformSvgGeometry` / `renderEditedSvgWithMetadata` 矢量直通 `<clipPath>` 与非零 `viewBox` 保留，支持交互裁剪、局部/项目撤销，同时继续拒绝向 SVG 静默写入像素/色阶/画笔改动）。现有显式位图副本保留原 SVG，转换过程中切换对象或项目会取消导入。
- [x] 增强选区、画笔/擦除、色阶/曲线（Phase 2 高级工具）。画笔和擦除沿用工作图草稿、冻结选区与局部撤销链。

### P06：颜色分配两种模式（协作者开发中 — 保护红线）

> 状态：初版双模式基线与对比测试已存在；协作者正在独立深化核心分配算法，合流前严禁修改 `core/{color_allocation,image_processing,color_matching_hue_aware,material_recipe_refinement,material_dynamic_solver}.py`。

- [ ] 协作者合流：区分量化数、配方预算、材料数和候选可实现色并对齐最终接口。
- [ ] 协作者合流：细节/色相覆盖优先与渐变优先双模式最终验收（A08）。
- [ ] 协作者合流：局部目标/配方约束优先级、预算冲突诊断与性能基线复核。

测试分支已对两种模式重跑 A08 合成图集。局部蒙版与整色约束按应用顺序覆盖，配方预算按不同配方计数，越出当前层计划的指定配方会报错。合流后仍需从桌面编辑器提交局部配方，重算并核对 3MF。

### P07：矢量转换可靠性（已完成自动化与 Bambu 实切基线）

- [x] 对每个丢细节样例建立 8 阶段最早丢失定位门禁（`audit_svg_8stage.py`）。
- [x] 修复工作域→打印分区→三角化→网格契约并保留真孔洞、移除静默丢弃路径。
- [x] 验证描边、缩放、改色合并、大画幅分块和 PNG+SVG 混排（`20/40/80/120 mm × 0.4/0.2 mm` 8/8 含 Bambu 实切通过）。
- [x] 原生扩展/缓存变更同步版本与恢复逻辑，提供不可打印细节定位提示且默认不改变几何。
- [x] 最终 3MF 重新读取检查与真实切片样例（A09/A10）；持续按需接纳真实用户新增 SVG 坏例。

### P08：材料二校与版本绑定（已完成软件闭环 — 见 P17 光学统一）

- [x] 明确 TD 与颜色输入的数据意义和来源（`SecondaryCalibrationInput` 严格校验）。
- [x] 新校准版本、回退、项目引用（`pinnedSnapshot` / `opticalFingerprint`）和导入旧档案。
- [x] 实现可插拔版本化预测适配器：保留 `td_srgb_constrained_v1` 兼容并升级物理二校 `kubelka_munk_secondary_v2`（`a95c840a`），二校弹窗支持提交前只读预览 1–10 层白/黑底对比色带与 $\Delta E_{00}$。
- [x] 二校变更与虚拟耗材实测晋升触发关联对象重算，原版本项目不被悄改，支持手动升级与单步撤销（A11）。
- [x] 原有梯度卡路径回归通过（注：真实实体 3D 硬件打印校准精度验收留待实物打印环节）。

### P09：真实整体/分层预览（已完成）

- [x] 复用现有预览窗口/画布能力，接入对象身份与快照（`platePreview.ts`）。
- [x] 增加整体预测色模式与 3D 整盘预览。
- [x] 真实逐层材料图像、完整堆叠列表、悬停取色（`ObjectStackTab` / `LayerMaskViewerDialog` / `PreviewHoverInspector`）。
- [x] 模式切换保留相机，旧结果/失败状态正确。
- [x] 缩略图、全屏/浮窗、导出前检查使用一致数据（A17）。

### P10：预设与单盘导出（已完成）

- [x] 设备/材料/工艺预设与组合，用户覆盖和来源表（`ExportPresetsPanel` / `EffectiveParamsTable`）。
- [x] 单一有效参数解析器与冲突校验（`core/effective_export_params.py` + `effectiveExportParams.ts`）。
- [x] 不可变全盘快照、布局（12 项绝对变换锁定）/材料/Z 计划写入（`MergedSlicer3MFWriter.write_layout`）。
- [x] 保持 FatCat 与 writer 边界、未知字段和下载 TTL（A18）。
- [x] Bambu Studio 实切和擦料塔场景检查（A06/A12/A18）。

### P11：高级设置收拢、独立模型贴图与大画幅集成（已完成）

- [x] 拼图/浮雕/掐丝/挂件环/磁铁槽/外轮廓统一收拢至右栏「高级设置」折叠卡片（透明镀层全盘全局化；废弃旧版 `CreativeCustomPage` 独立页，纳入 P13 清理）。
- [x] 模型贴图独立导航板块与工作区，接通模型/UV/姿态/贴图/相机持久状态、独立设备/切片器/喷嘴联动选择器（`adfd6b74`）及独立预览生成（A19）。
- [x] 参数每对象独立，应用有历史，产生几何符合统一计划。
- [x] 大画幅原生矢量分块、源关联、待排、撤销与 SVG 接缝验证（A10/A16）。
- [x] 创意工坊独立模块交接保留，返回工作台不丢状态。

### P12：完整持久化与兼容（已完成）

- [x] 全部字段（含 P16 全局/对象覆盖、视图显示、P08 二校与虚拟耗材快照）/资产/256 MiB 历史预算/schema round-trip（`adfd6b74`）。
- [x] Lumina 迁移矩阵与损坏文件/截断恢复测试。
- [x] 兼容导出目标版本、4 级损失清单（`lossless / convertible / mustDrop / unexportable`）、取消/确认与只读副本保护（A14）。
- [x] 换机/移动文件后打开，资产不依赖旧绝对路径。
- [x] 配置命名空间、旧设置导入、预设/校准版本恢复与原子磁盘失败恢复（A05/A13）。

### P13：整体验收与清理（Wave 4 — 待 P05 / P06 合流后执行）

依赖协作者合流 P05 / P06 分支后统一执行，作为 P18 发布打包前的最终功能与质量门禁。

- [x] 合流 P05 / P06（`codex/p05-p06-test-build` 已合并至 `main` `05f290b9`），将 P16 有效参数解析器平滑对接新版 P06 双模式求解器与 P05 Phase 2 编辑工作流。
- [ ] `A01–A23` 完整自动化 + 桌面端到端证据表（含 Bambu Studio 实切与 `run_full_tests.py` + `log_quality_check.py --mode full`）。
- [ ] 两种主题、多桌面尺寸/Windows DPI 缩放（A15）、长内容和大图性能复核。
- [x] 清理已废弃旧 UI 与死分支：彻底移除废弃的 `CreativeCustomPage.tsx` 独立页路由与孤立草稿壳（`bbf2b9c6`，仅保留右栏「高级设置」真实用到的参数与工具逻辑）。
- [ ] 更新 `README.md`、`AGENTS.md`、`CONTEXT-MAP.md` 与新增格式/算法说明。
- [ ] 检查许可证、素材归属、敏感数据、缓存/日志误入库；明确标注实物打印验证边界。

退出门槛：实际端到端桌面工作流、持久化和切片器证据齐全，方可进入 P18 发布打包冲刺。

### P14：图像编辑三视图统一（像素编辑 / 2D 选色与魔棒 / 图像转矢量）与可撤销原地矢量化替换（Round 5B 已完成软件与实切验收）

前置依赖：P01/P02 资产与历史事务、P05 图像编辑工作区、P07 原生 SVG 管线及 2026-11-28 全站 MD3 视觉统一均已就绪；已于 2026-11-29 在分支 `Samm-Fang/feat/round5b-image-editor-three-view`（`8cfcf03f`、`dd689d64`、`eda37ba7`）实施并完成 A20 全链路及 6 样例 E2E（含 Bambu Studio `02.09.01.70` 实切）验收。详细设计与实施记录见第 26 章与实施记录末节。

- [x] 项目核心层新增原子可撤销命令 `replaceObjectAssetWithSvg`：保留原对象身份、位置/物理尺寸/旋转/描边，写入 SVG 项目资产并保留原位图资产与局部编辑快照供 Undo/Redo，确保 `.samina.json` 保存重开与磁盘恢复自包含。
- [x] `ImageEditorWorkspacePage` 接入顶部三视图分段切换（`像素与几何编辑` | `2D 选色与魔棒` | `图像转矢量`）及 `+ 导入新对象` 入口（含空项目引导与拖放导入）。
- [x] 将原工作台颜色页签与视口顶栏的「打开 2D 选色/魔棒编辑」（`Color2DOverlay` + `ColorPreview2D`）整体迁入图像编辑页第 2 视图（`2D 选色与魔棒`），沿用既有 `editor_commit` 确认回执与 `selectionDocument` / 局部配色覆盖契约；原工作台颜色设置页签仅保留轻量「前往图像编辑 · 2D 选色/魔棒」跳转入口（切至 `image-editor` 并激活对应视图），移除悬浮全屏覆盖层。
- [x] 重做图像转矢量前端（`ImageEditorVectorizerView`），完全对齐图像编辑页高密度 MD3 三栏布局（参数滑块/开关、进度与取消、原图/SVG 同坐标缩放平移与分屏对比、SVG 对象保护提示）。
- [x] 接通「替换为 SVG」（原地替换，可撤销）与「另存为新对象 / 下载 SVG」操作；处理未应用像素草稿提示与切页状态保留。
- [x] 顶栏导航移除独立 `vectorizer` 一级页签（保留兼容路由重定向至 `image-editor` 的矢量化视图），完成 A20 全链路自动化与 Bambu 实切回归验收。

退出门槛：A20 全链路（位图导入 → 2D 选色/魔棒局部改色回执同步 → 矢量化预览 → 原地替换 → 撤销回位图 → 重做回 SVG → 切回工作台预览/导出 3MF → 保存重开）验证通过，且不破坏既有图像编辑与 SVG 管线回归。

### P15：工艺预设与导出基线收敛及右栏「配置」页签重排（Round 5A 已完成软件与实切验收）

前置依赖：P10 单一有效参数解析器（`core/export_effective_params.py` + `frontend/src/project/effectiveExportParams.ts`）与 `core/machine_process_overlay.py` 均已落库；已于 2026-11-29 在分支 `Samm-Fang/feat/round5a-e2e-and-process-presets`（`a3b11c8c`、`b0ec4426`、`b584547c`）实施并完成 37 字段 3MF 1:1 读回、A21 与 5 样例 E2E（含 Bambu Studio `02.09.01.70` 实切）验收。详细设计与核实结果见第 27 章与实施记录末节。

- [x] 核实 FatCat / Bambu Studio / OrcaSlicer / PrusaSlicer 中直线稀疏填充（实测 Bambu Studio `02.09.01.70` 拒绝 `"line"` 返回 `-18`，`"直线"` 对应 `"zig-zag"` 且 FatCat 自动映射到 Orca `"rectilinear"`）、单调线顶/底/实心填充图案、`detect_narrow_internal_solid_infill`、`resolution`、`slice_closing_radius`、`top_surface_speed` 及 7 项线宽键的精确原生字段与枚举值。
- [x] 更新 `core/machine_process_overlay.py`、`core/export_effective_params.py`、`utils/bambu_3mf_writer.py` 及前端镜像 `frontend/src/project/effectiveExportParams.ts`：落地内墙/填充三合一 + 独立顶面速度（并支持合并/独立模式下拉切换与 Mixed 保留）、统一线宽 + 独立外墙线宽（`0.4 mm -> 0.45 mm`、非 0.4 喷嘴按 `nozzle * 1.125` 安全缩放）、Arachne `min_feature_size` 可配置、全套新默认参数及导出硬基线不变式，并保持旧用户预设/旧 `.samina.json` 兼容迁移。
- [x] 更新 `ExportPresetsPanel.tsx` 与 `EffectiveParamsTable.tsx`：提供合并/独立模式下拉切换的速度/线宽、双独立首层速度、首层流量、空移速度、Arachne 最小线宽/最小特征尺寸编辑控件与来源展示。
- [x] 调整 `ObjectInspector.tsx` 与 `translations.ts`：将预设、生效参数与导出前检查板块从 `预览` 页签迁入原 `堆叠` 页签，页签按钮更名为「配置」（`Config`），原 `ObjectStackTab` 展示内容移至「配置」页签最下方；完成 A21 单元测试、3MF 字段读回与 Bambu Studio 实切验收。

退出门槛：A21 全链路（UI 控件 → 单一有效参数解析器 → 3MF `project_settings` 读回 → Bambu Studio 实切核对）与既有 A12/A15 回归全部通过。

### P16：项目对象右栏的全局与对象设置（已完成自动化与浏览器预览验证）

已于 2026-12-02（`f48aa27a`）落地并保持现行控件结构，详见第 28 章。

- [x] 梳理现有字段，定义全局专属、可继承并允许对象覆盖、对象独有三个作用域（`effectiveObjectParams.ts`）。
- [x] 接通有效参数解析、右栏双视图（`InspectorScopePanels.tsx` / `ObjectInspector.tsx`）、保存与撤销，并验证各对象的下游请求。
- [x] 完成 A22（2 在盘 PNG+SVG + 1 待排对象）及已有 A12、A15、A17 回归与本地浏览器视觉复核。

### P17：Kubelka-Munk 虚拟耗材、4 视图可达色域与实测晋升闭环（已完成）

已于 2026-12-01 至 2026-12-02（`265b0619`、`a95c840a`）落地并通过全套后端与前端自动化验证，详见第 29 章。

- [x] 落地基于 Fresnel 边界 Kubelka-Munk 模型的虚拟耗材光学估算与批量录入（`virtual_material_optics.py`、`VirtualMaterialEntryPanel.tsx`）。
- [x] 落地只读 TD 拟合对比与 4 视图可达色域工作台/目标色探测（`MaterialGamutPanel.tsx`、`material_cache_visualization.py`）。
- [x] 统一 P08 物理二校适配器 `kubelka_munk_secondary_v2`、提交前 1–10 层对比色带预览与虚拟→实测无损晋升（`promote_virtual_material_to_measured`），通过 A11 / A23 回归。

### P18：Electron 桌面双产物打包分发与冷启动/渲染性能冲刺（待实施 — 排在 P13 之后）

前置依赖：`P13` 完成 P05/P06 合流、死代码清理与 `A01–A23` 终局验收后执行，作为正式发布前最后一道打包与性能门禁，详见第 30 章。

- [ ] 构建 Windows 双产物发布管线：NSIS 安装包 + 免安装便携版 ZIP，内置自包含 Python 3.12 运行时与原生 SVG（Rust）/ FatCat 3MF 依赖，干净机器零环境配置可启动。
- [ ] 冷启动优化与阶段反馈：窗口首帧 ≤ 1.5s，后台服务就绪可交互 ≤ 5s（带明确启动进度提示，无白屏卡死）。
- [ ] 大画幅与单盘 5+ 对象 2D/3D 预览帧率及内存预算优化，建立连续 10 次项目/预览切换自动化回归，确保零 WebGL 上下文 / Blob URL / 后台子进程泄漏。
- [ ] 完成 A24 验收并记录实测机器配置、冷启动耗时与内存曲线。

## 20. 每次任务交接格式

后续 agent 在阶段结束时写简短交接记录，至少包含：

1. 当前阶段/子任务及对应 Rxx/Axx。
2. 变更文件与行为，哪些入口现在真实可用。
3. 数据模型/API/schema 是否变化及迁移方式。
4. 实际执行的测试/命令/人工流程和结果。
5. 未运行检查、原因、残留风险和下一步前置条件。
6. 当前工作区/分支状态，是否存在用户未提交改动。

不得写“后续自行处理”代替已授权范围内必须完成的逻辑。遇到事实不明，先查代码/测试/文档；只有确实改变用户产品选择、不可恢复丢数据或超出授权时才询问。

## 21. 需要实施时核实的事实，不得当成已确定结论

- 具体 TD 到现有多通道参数的适配公式与有效数据条件。
- SVG 细节丢失在当前基线上的最小复现和根因；本计划描述用户报告及必须验证的路径，不预断某一个函数有 bug。
- 图像编辑库实际版本、维护状态、包体和性能；候选不等于最终选型。
- Lumina 各项目/分享卡版本的确切可导入、可导出字段矩阵。
- 目标切片器对选定机器/工艺/可变层计划及擦料塔的实际兼容表现。
- 实际可用的最大层数、大图/多对象资源限制；原型中的输入范围不是引擎保证。
- 任何新增参数的默认值：优先沿用合法现有默认；有新产品含义则使用本文标记的执行默认，并集中配置和记录。

这些核实任务不得阻止独立阶段推进，也不得被省略。若核实结果改变核心语义，报告具体影响，不静默缩减需求。

## 22. 本计划与当前原型的关系

Samm 已认可的前端范例位于 `C:/Users/Samm Fang/.codex/visualizations/2026/11/05/01a1ac28-ea27-7942-891e-61a4883e59fd/samina-studio-overview.html`（2026-11-08 已核实文件存在）。后续实施直接打开此文件作为参考，不另行猜测原型位置。

已评审的前端范例用于确认导航、三栏、图像编辑独立页面、右栏堆叠/预览分离、窗口内滚动、深浅主题和底纹位置。实施界面时必须直接查看范例并逐项对照，不能只读文字说明。2026-11-08 已废止范例中的左下创作工具分区：以创意中心下拉进入定制页、模型贴图独立板块的新要求为准。P03 已接入新三栏外壳，旧 Widget 入口用于高级兼容；已接入外壳不等于最终布局和全部功能已验收。

原型不具有真实色彩预测、三角化、TD 换算、3MF 写出、持久化项目或完整图片编辑能力。示例人物/叶片/花朵、层色、配方、数字和 CSS 图像调整均不能成为产品算法、字段默认或性能基线。

实现以本文契约、真实仓库代码与可验证结果为准。原型可以继续随 Samm 的反馈调整，但不能用界面调整偷偷改变对象独立性、Z 计划、几何保真、状态恢复等核心约束。

## 23. 实现时必须落地的状态转移与结果核对

### 23.1 对象派生状态

建议状态：`unprepared → dirty → queued → processing → ready`，失败进入 `failed`；任务过期进入 `stale` 或重新 `dirty`。状态名称可调整，语义必须明确。

- 新导入对象有源资产，不代表已经有合法配色/模型。
- 修改依赖参数：保留可供对照的旧结果，但标为过期；新结果未确认前不能导出为当前版本。
- 开始任务：捕获输入快照并记录任务归属，不读取未来可变的全局选中对象。
- 成功：先核对输入指纹，再原子发布对应对象结果；不匹配则不发布为最新。
- 失败：保留源数据、参数、用户编辑和错误，不把失败对象变为默认空对象。
- 重试：只在输入仍适用时复用任务输入；若已变化则使用新的任务身份。
- 删除对象后回来的结果：释放任务资源，不复活对象。撤销删除是否复用旧结果由指纹判断。

### 23.2 示例操作：改一个对象描边

1. 读当前 objectId 和已确认版本，建立临时描边草稿。
2. 输入合法数值，显示局部预览；其他对象值不变。
3. 确认后提交该对象命令，记录历史和依赖失效。
4. 检查改变后的有效几何、盘边界和重叠；不自动挪动对象。
5. 生成新预览/网格，核对版本后发布。
6. 保存并重开，宽度、几何与对象身份一致。
7. 撤销恢复原宽度及相关状态；不能只恢复输入框。
8. 在 SVG 细线/孔洞样例执行同样操作，证明描边未吞掉源几何。

### 23.3 示例操作：全盘材料版本升级

1. 用户在耗材板块生成新校准版本，旧项目仍引用旧版本。
2. 用户主动将当前盘升级，显示哪些对象需要重匹配。
3. 在一个事务内变更版本引用并使相关派生物失效，保存旧引用供撤销。
4. 保留对象位置、源图、用户目标色、局部配方约束及草稿。
5. 某配方在新材料库下不可用时列出对象/区域，不静默换另一配方。
6. 重算结果只有在新材料版本与当前对象版本一致时发布。
7. 撤销升级恢复旧引用和合法性状态，不能把旧预测结果误标为新版本计算结果。

### 23.4 示例操作：多对象导出

1. 等待所有相关已提交编辑确认；unknown 时停止并提供同步入口。
2. 捕获当前盘对象集合、每对象内容版本、材料版本、统一 Z 计划与有效预设。
3. 排除待排对象，校验对象状态与几何；列出明确阻止项。
4. 使用快照生成包；生成期间用户可继续编辑时，后续编辑不混入本次包。
5. 逐项核对输出对象数、物理变换、材料槽、层边界与预设字段。
6. 注册最终文件 TTL；切对象/关闭源 session 后下载仍可用。
7. 如当前项目已变化，结果标为“来自先前版本”，不给“当前已最新导出”的假状态。

### 23.5 需求到阶段的覆盖核对

| 需求 | 主要阶段 | 关键验收 |
| --- | --- | --- |
| R01/R14/R17 桌面布局、主题、内部滚动 | P03/P13 | A15，深浅与系统缩放检查 |
| R02/R03/R04 单盘和独立对象 | P01/P04 | A01/A02/A03 |
| R05 统一层计划 | P04/P10 | A06/A07 |
| R06 二校 | P08 | A11 |
| R07 两种匹配模式 | P06 | A08 与专项图集 |
| R08 矢量几何 | P00/P07/P10 | A09/A10，11.8 完成门槛 |
| R09 预设 | P10 | A12/A18 |
| R10 独立图像编辑 | P03/P05 | A04/A05 与像素/alpha 验证 |
| R11 颜色/配方魔棒 | P02/P05/P06 | 局部 mask、回执与重匹配测试 |
| R12 状态和恢复 | P02/P12 | A03/A04/A05/A13 |
| R13 Lumina 兼容 | P12 | A14 与版本矩阵 |
| R15 预览 | P09 | A17 |
| R16/R18 高级设置附加功能、工坊与分块 | P03/P11/P13 | A10/A16 与现有模块回归（废弃 `CreativeCustomPage` 在 P13 清理） |
| R19 独立模型贴图板块 | P03/P11/P12 | A04/A05/A19 与模型表面几何回归 |
| R20 图像编辑三视图与原地矢量化替换 | P14（已完成） | A20，原地替换/撤销重做/保存重开/3MF 导出回归 |
| R21 工艺预设参数收敛、导出不变式与右栏「配置」页签 | P15（已完成） | A21，前后端生效表与 3MF 字段 1:1 对齐及 Bambu 实切回归 |
| R22 右栏全局设置、对象设置与参数继承 | P16（已完成） | A22，作用域、下游有效参数、撤销和冷重开 |
| R23 Kubelka-Munk 虚拟耗材、4 视图可达色域与实测晋升 | P08/P17（已完成） | A11/A23，只读对比、KM v2 二校 1–10 层预览与无损晋升回滚 |
| R24 Electron 双产物打包分发与冷启动/渲染性能 | P18（排在 P13 后） | A24，NSIS + 便携 ZIP 零依赖启动、≤1.5s/5s 冷启动、零泄漏 |

## 24. 验证与勾选边界

任何阶段勾选（`[x]`）必须对应真实可复现的命令、测试统计、截图或切片器输出记录（统一归档于 [实施记录](docs/samina-refactor-progress.md)）。未实测项（含真实 3D 硬件实体打印验收与尚未合流的 P05/P06 协作者分支）继续保持明确边界说明，不得以文档自评或静态评审替代运行证据。

## 25. 颜色匹配专项优化实施记录（2026-11-07）

### 25.1 本次授权与边界

- 先做不改变求解结果的性能优化，再优化固定和动态耗材档案配色。
- 保留黑底、白底梯度卡、采样与 Stage A 拟合流程；不修改档案字段、已有 `E/k/C0`、TD 含义、默认层数或层高。
- 本次修改配方搜索和临时结果复用，不迁移耗材数据，不引入新的光学模型，不实现本文其他重构阶段。
- 原目录仅有未跟踪的本文，已保留其内容。在独立分支 `Samm-Fang/perf/material-color-matching` 实施；没有推送、发布或合并到原目录的 `main`。

### 25.2 已实现行为

1. **结果不变的候选优化。** `material_candidate_cache.py` 将初始填充的 Lab 桶计数批量化；`material_dynamic_solver.py` 用精确 RGB 键批量分组，并恢复颜色首次出现顺序、最短深度及其首次配方、最大层数可达标记。整数输入不再先复制为浮点大数组。对照基准中候选配方和去重输出 SHA-256 均与原提交一致，因此现有光学候选缓存不需要作废。
2. **共享的目标色精修。** 新增 `core/material_recipe_refinement.py`：沿用完整 Bottom-to-Top 叠层预测，以原配方和两条按实际 `E/k` 预测选出的纯材料尾部作为起点，每轮考察单层及相邻两层同材料替换，最多三轮；通过前缀/后缀变换批量评估全部所选材料，不依赖显示 RGB 截断材料子集。最后用原正向模型重新模拟，只接受严格更低的 CIEDE2000 色差。
3. **固定层数入口。** 位图 P03 与原生 SVG 的 `MaterialVectorMatcher` 在旧缓存匹配、跨层保底后执行同一精修。精修不会替换已经精确匹配的存档颜色；固定路径原有 `delta_e` 字段继续表示 CIE76，不把 CIEDE2000 悄悄塞入旧字段。显式色相保护开启时，还要求既有 LCH 加权距离不变差。
4. **动态层数入口。** 缓存候选的精确搜索保持独立；其后对各层数上限执行精修，并锁住该上限对应的底板补层。更新累计前沿、完整配方、预测 RGB、实际有效层数和收益曲线。所选误差同时受“新最佳 + 容差”和“原所选误差”约束，避免增加候选后因容差重新选择而变差。局部精修不声明全配方空间全局最优。
5. **有界复用。** 按目标色、原配方、材料槽顺序与实际 `E/k`、层高、光学基底、底板锁定及色相权重建键；输入与数组载荷合计最多 16 MiB、最多 64 项。缓存数组只读，对调用者返回独立副本。有效光学参数变化自动失效；修改名称/显示色不重拟合模型。
6. **诊断与契约。** 管线记录 `matching_refinement=perceptual-neighborhood-v1`；预览和材料矩阵继续取同一确认配方，层序只在既有边界翻转一次。校准及库文件没有修改。

### 25.3 精度与性能的成对证据

原始代码为 `1308c06fc69915e11ead7dbefa0c1e7da11504d0`，同机、同 Python 3.12.13、同依赖运行同一个新基准脚本。耗材样本从删除跟踪档案之前的提交 `ec8f9efbeeefff621d196dd4095835c991c56665` 提取到忽略目录，不修改参数、不提交样本。每组 128 个目标色等权：96 个由不变模型生成的可达颜色，32 个固定种子的随机 sRGB。固定 8 层，动态 5–8 层、容差 0.5、0.08 mm、白色光学基底。

完整参数描述、目标与候选指纹、逐目标误差、首次调用和每次热运行耗时见 [成对结果 JSON](docs/material-matching-optimization-results.json)。可复用脚本为 [benchmark_material_matching.py](scripts/benchmark_material_matching.py)。

| 耗材/候选预算 | 模式 | 平均 ΔE00：原始 → 优化 | 热运行中位耗时：原始 → 优化 |
| --- | --- | --- | --- |
| CMYK-3D，4 材料，4096 | 固定 | 3.170640 → 2.701100 | 26.045 → 27.424 ms |
| 同上 | 动态 | 2.890512 → 2.798356 | 25.314 → 23.074 ms |
| KYNIX，8 材料，4096 | 固定 | 1.724679 → 1.065429 | 50.221 → 47.225 ms |
| 同上 | 动态 | 1.785300 → 1.329170 | 42.266 → 33.488 ms |
| KYNIX，8 材料，1,048,576 | 固定 | 1.192405 → 0.964964 | 79.633 → 52.593 ms |
| 同上 | 动态 | 1.171730 → 1.134482 | 3324.326 → 2101.477 ms |
| KYNIX，4096，生产持久目录缓存 | 固定 | 1.724679 → 1.065429 | 46.795 → 46.656 ms |
| 同上 | 动态 | 1.708312 → 1.288210 | 64.374 → 71.452 ms |

前三组使用同一预生成候选运行时，动态计时包含目录构建和匹配，便于单独验证批量化收益；第四组实际使用生产动态加载器和持久目录缓存，热运行包含缓存读取与匹配。不能把前三组的加速百分比直接当作生产目录缓存命中时的加速。

四组固定/动态的逐目标比较均无色差变差样本。前三组分别有 47/21、57/82、23/14 个目标改善（固定/动态）。50 万条去重在各组约快 2.8–3.7 倍，输出指纹一致。

**性能限制如实保留：** 不是所有场景都更快。小候选的第一次精修新增约 9–151 ms；CMYK-3D 的固定热运行多约 1.4 ms，生产持久目录样例的动态热运行多约 7.1 ms（约 11%）。这些热运行增幅未超过仓库现有 15% 警戒阈值；百万候选样例的首次与热运行均更快。这里没有声称严格零额外耗时。

### 25.4 已执行验证

- 41 个耗材、P03 位图、原生矢量、动态目录及 Stage A 相关测试文件：**744 passed，1 skipped**。跳过项是 macOS OpenMP 专属验证。新覆盖包括真实正向重算、黑底/白底、彩色补层锁定、显式色相保护、材料槽重排、空输入、结果复用隔离和 `E/k` 变化失效。
- 首次专项运行因仓库已删除跟踪的 `materials/Karvax` 样本而有一项失败；在原提交上复现相同失败后，从上述历史提交原样提供忽略目录中的测试样本，复跑得到上述结果，未修改该品牌测试或产品档案。
- 完整 `run_smoke_tests.py` 最终退出码 **0**：后端 smoke **176 passed**；前端 smoke 经独立 JSON 报告核对为 **190 passed、0 failed**；前端 lint **0 errors、68 warnings**。警告均来自未修改的既有前端文件。首次运行缺少前端依赖，随后按锁文件和 pnpm 10.33.2 补齐；Windows 默认编码导致的日志读取问题通过仅对测试进程设置 UTF-8 解决，没有修改产品代码或依赖锁文件。
- 按仓库要求，用 `profile_stage3.py` 对原始/优化代码分别测量同一 `pixel_art.png`、Custom LUT、12 mm 样例，各三次，输出到独立 `.scratch/stage3-before.json` 与 `.scratch/stage3-after.json`，没有覆盖历史基线。`check_perf_regression.py` 实际返回 **warm=PASS，cold=PASS**。这项证明既有 LUT 几何/预览链路未超过原门槛，耗材搜索性能由上表单独说明。
- `git diff --check` 与修改模块的 Python 编译检查已执行，未报错。

复现匹配基准示例（在各自同环境下运行，`--source-root` 指向原始提交目录）：

```powershell
.venv/Scripts/python.exe scripts/benchmark_material_matching.py --source-root <baseline-checkout> --materials-root <unchanged-material-fixtures> --material-prefix KYNIX --candidate-budget 1048576 --output .scratch/before.json
.venv/Scripts/python.exe scripts/benchmark_material_matching.py --materials-root <unchanged-material-fixtures> --material-prefix KYNIX --candidate-budget 1048576 --output .scratch/after.json
# 加 --persistent-dynamic 可测实际生产动态目录缓存路径。
```

### 25.5 尚未验证与后续边界

本次没有实体打印、测色仪采样或用户现场坏例，因此只证明算法在不变模型中的搜索误差改善，不能宣称实际打印色差已经达标。模型可达色之外的目标仍有剩余误差；局部搜索也不保证全局最优。没有实现新的 TD 二校、全盘对象模型、色块/渐变两种产品模式、保存项目重构或切片软件验收，第 19 章原任务不因此勾选完成。

## 26. 图像编辑三视图统一：像素编辑 + 2D 选色/魔棒 + 图像转矢量（2026-11-28/29）

> 状态：**已实现并完成软件与 Bambu Studio 实切验收（2026-11-29）**（对应 R20 / A20 / P14，分支 `Samm-Fang/feat/round5b-image-editor-three-view`，提交 `8cfcf03f`、`dd689d64`、`eda37ba7`）。详尽实跑证据见 `docs/samina-refactor-progress.md`。

### 26.1 目标与信息架构调整

1. **顶栏进一步收敛**：移除顶级导航栏中独立的「图像转矢量（`vectorizer`）」入口（顶栏精简为 7 项），将图像转矢量与 2D 选色/魔棒编辑统一并入「图像编辑（`image-editor`）」板块。保留对旧路由 `activeTab === "vectorizer"` 的兼容映射（自动进入「图像编辑」并激活「图像转矢量」视图），避免破坏深链与历史脚本。
2. **图像编辑三视图结构**：在 `ImageEditorWorkspacePage` 顶部工具栏提供 MD3 分段胶囊切换器（与工作台 `排版 / 3D 预览` 同款视觉与 130ms 弹性动效）：
   - **视图 1：像素与几何编辑**（现有裁剪、旋转、翻转、明暗与色彩调整）；
   - **视图 2：2D 选色与魔棒**（承接原「颜色设置」中的「打开 2D 选色/魔棒编辑」能力，把 `ColorPreview2D` 的颜色魔棒、配方魔棒、区域选色、局部配色/配方覆盖、缩放取色与回执同步无缝融入图像编辑三栏工作区，不再在主工作台叠弹窗覆盖层 `Color2DOverlay`）；
   - **视图 3：图像转矢量**（全新重做的高密度三栏矢量化视图，彻底替代旧的 `VectorizerPanel` 独立大卡片页）。
3. **工作台入口衔接**：主工作台右栏「颜色」页签（`ObjectInspector.tsx`）中原本的「打开 2D 选色/魔棒编辑」按钮不再弹出 `Color2DOverlay`，而是改为一键直达跳转至「图像编辑 → 2D 选色与魔棒」视图（并自动锁定当前选中对象，完成编辑点击「返回工作台」无缝回到原对象与 3D 预览）；视口顶栏冗余的 `2D 选色 / 魔棒` 重复入口同步收口。
4. **图像编辑页支持「导入新对象」**：在图像编辑页顶部工具栏提供与图像转换工作台一致的 **`+ 导入新对象`**（粉色 Tonal 胶囊按钮，复用 `importProjectImages` / `workspace.importImages`，同时支持空画布直接导入与拖放导入），导入后自动选中该对象；用户无需再「切回工作台导入 → 再切回图像编辑」。

### 26.1.1 「2D 选色与魔棒」并入图像编辑页的状态与会话契约

1. **严格复用既有后端编辑回执（`editor_commit`）与 `selectionDocument`**：绝不重造第二套选区或颜色覆盖协议；若当前选中对象在 `usePlatePreviewStore` 已有就绪预览会话，进入「2D 选色与魔棒」视图时直接复用该对象会话与匹配预览图，无需重复预览；若对象尚未生成颜色匹配预览，画布中央展示清晰引导与一键「立即匹配颜色」按钮。
2. **与「像素与几何编辑」视图的草稿边界**：若当前对象在视图 1 存在未应用的像素/裁剪草稿，切到视图 2 前展示简明提示（「先应用像素草稿」或「基于上次已应用版本继续选色」），避免像素坐标与选区 mask 错位。
3. **对象独立性与切页保留**：在图像编辑页内切换对象时，通过 `workspace.activate(objectId)` 串行落盘已确认编辑检查点，恢复目标对象的缓存预览会话与局部选区；切回「图像转换」工作台后，修改结果实时反映到 3D 虚拟打印板与整盘导出快照，且支持完整撤销/重做与 `.samina.json` 持久化。

### 26.2 全新「图像转矢量」前端界面设计（对齐图像编辑页）

沿用 2026-11-28 统一后的 **MD3 高密度三栏视觉语言**（克制暖灰底色 + 粉 `#c96f78` / 深色烟熏玫瑰 `#3e282b` + 赤红 `#c73320`），保证两个视图切换时框架零跳动：

- **顶部操作栏**：当前对象下拉选择器、`+ 导入新对象`、双视图分段开关（`像素编辑` | `图像转矢量`）、视图对比切换（`原位图` / `矢量化结果` / `左右分屏对比`）、画布缩放控制（缩小 / 适合窗口 / 100% / 放大）、主操作 **「替换为 SVG」**（赤红主按钮，仅在有最新有效结果时可点）以及次操作菜单（`另存为新对象`、`下载 SVG`、`返回工作台`）。
- **左侧栏（紧凑模式与预设）**：提供常用矢量化风格预设（如扁平插画 / 高细节 / 简笔线稿）与当前输入源摘要；若当前对象在「像素与几何编辑」视图存在**未应用草稿**，明确展示状态提示与「先应用像素草稿」快捷按钮，明确告知本次矢量化基于哪一版图像，不静默丢弃像素草稿。若当前对象本身已是 SVG，不重复矢量化，而是展示清晰的只读提示并提供「导入新位图对象」按钮。
- **中央画布**：复用 `ZoomViewport` 与透明棋盘格底纹，实现原位图与生成 SVG 的同坐标同步缩放、平移与分屏滑块对比；转换过程中呈现非阻塞进度条与「取消转换」按钮。
- **右侧栏（可内部滚动）**：高密度分组承载 `/api/vectorizer/*` 全部有效参数（色彩量化数、细节级别、噪点过滤、曲线平滑、背景处理等），底部固定 **「开始转换 / 重新转换」**（粉色 Tonal 胶囊，转换中切为取消态），保证小窗口下随时可达。

### 26.3 「原地替换为 SVG」核心事务与可撤销契约

**禁止**沿用旧 `VectorizerPanel` 的 `loadVectorizedSvgIntoConverter` 直接覆写全局单对象 store。必须在项目核心层（`frontend/src/project/store.ts` + `workspace.ts`）实现项目级原子命令 `replaceObjectAssetWithSvg`：

1. **原位不变式**：替换只升级该对象的图像资产与源类型，**严格保留**原 `object.id`、`placement`（盘上/待排）、`transform`（`xMm`、`yMm`、`widthMm`、`heightMm`、`rotationDeg`、`lockAspectRatio`）与 `outline` 配置。切回工作台时，新 SVG 精准落在原位图的相同位置、相同物理尺寸与旋转角度。
2. **对象级资产与源切换**：
   - 从后端拉取转换完成的 SVG 字节并校验合法性，登记为项目内自包含资产（新 `assetId`，`mimeType: "image/svg+xml"`，`kind: "svg"`），**不依赖 `/api/vectorizer` 临时文件 TTL**；
   - 更新对象的 `workingImage` 与源类型标记为原生 SVG，同时在历史快照与项目资产池中**保留原位图 `assetId` 与源引用**供撤销完整回滚；
   - 自动将对象建模模式切换至兼容原生 SVG 的合法模式（如 `ModelingMode.VECTOR`），并标记该对象的匹配预览、分层与 3MF 派生物为 `stale`（其他盘上对象不受影响）。
3. **局部编辑边界处理**：
   - 若原位图带有像素级局部选区或局部配色覆盖（`selectionDocument` / `recipe_overrides` / `replacement_regions` / `editorCheckpointAssetId`），由于像素域坐标无法直接等价映射到新生成 SVG 路径，替换前若存在此类编辑须给出简明确认提示（或明确提示旧像素级局部编辑将被收存至撤销快照）；
   - 执行替换时将旧位图资产、旧检查点与旧局部编辑快照完整写入该条 Undo 记录，清空新 SVG 状态下的失效位图局部编辑，避免串用错位 mask。
4. **完整 Undo / Redo 与状态连续性**：
   - 在图像编辑页或工作台点击「撤销」，一步原子恢复原位图 `workingImage`、原源类型、原建模模式及收存的局部编辑快照；
   - 点击「重做」，一步无损切回已入库的那份 SVG 资产（无需重新触发后端矢量化）；
   - 替换完成后清理该对象在矢量化视图中的临时草稿；若尚未点「替换」就切去其他页面再切回，保留当前对象的矢量化参数与最新预览结果（按 `projectId:objectId` 隔离草稿，不跨对象串值）。
5. **持久化与恢复**：替换后的 SVG 资产直接随 `.samina.json` 打包与原子磁盘恢复持久化；重启、保存重开或换机打开后，对象保持为完整可编辑的原生 SVG，兼容导出时如实按 SVG 对象处理。

### 26.4 最佳落实时机与实施拆分

**为什么不在本轮立刻硬塞进当前分支，而是排在下一独立迭代（Round 5 / P14）首个批次：**

1. **保持当前分支交付边界清晰**：`Samm-Fang/feat/round4-preview-presets-compat-p11` 已完成 Round 4 全部目标、Web Demo 交互重构与全站 MD3 视觉统一并通过完整回归；先让本分支干净收口/评审合入主干，再以独立特性分支（如 `Samm-Fang/feat/image-editor-vectorizer-view`）承接 P14，最利于代码评审与回滚控制。
2. **前置基础设施已 100% 备齐**：P01/P02 资产池与 256 MiB 历史预算、P05 `ImageEditorWorkspacePage` 与每对象草稿隔离、P07 原生 SVG 几何管线、以及刚刚落地的全站 MD3 暖灰/粉/赤红控件体系均已就位，启动 P14 零底层阻塞。

**实施时按 3 个可独立验证的提交推进：**

| 批次 | 范围 | 核心交付与验收 |
| --- | --- | --- |
| **Step 1：核心替换事务** | `frontend/src/project/{types,store,workspace,document}.ts` + 单测 | 实现 `replaceObjectAssetWithSvg` 原子命令、旧资产与局部编辑快照保留、Undo/Redo 与 `.samina.json` round-trip 单测 |
| **Step 2：三视图容器与 2D 选色/魔棒迁入** | `ImageEditorWorkspacePage.tsx`、新增 `ImageEditorColor2DView.tsx`、`ObjectInspector.tsx`、`StudioWorkspacePage.tsx` | 图像编辑页接入三视图分段切换与 `+ 导入新对象`；迁入原 `ColorPreview2D` 选色/魔棒与回执同步；主工作台颜色页签改为直达跳转并移除废弃 `Color2DOverlay` 悬浮层 |
| **Step 3：新矢量化 UI、顶栏收敛与 A20 验收** | 新增 `ImageEditorVectorizerView.tsx`、`vectorizerStore.ts`、`TabNavBar.tsx`、`App.tsx`、清理旧 `VectorizerPanel`、补齐 i18n 与 E2E | 三栏 MD3 矢量化界面、分屏对比、取消请求、草稿提醒、原地替换与另存新对象；移除顶栏独立 `vectorizer` 标签（保留路由兼容重定向）；跑通 A20 全链路 |

## 27. 工艺预设参数收敛、导出基线不变式与右栏「配置」页签重排规划（2026-11-29）

> 状态：**已实现并完成软件与 Bambu Studio 实切验收（2026-11-29）**（对应 R21 / A21 / P15，分支 `Samm-Fang/feat/round5a-e2e-and-process-presets`，提交 `a3b11c8c`、`b0ec4426`、`b584547c`）。注：经 2026-11-29 评审确认与实切核实，最终落地包含三项精确细化：① 速度与线宽同时提供「合并模式（默认）↔ 独立模式」下拉切换（支持 Mixed 保留），内部速度为内墙/稀疏填充/内部实心填充三合一 + 顶面速度独立，首层保持双独立输入框；② 线宽仅 `0.4 mm` 喷嘴默认 `0.45 mm`，其他喷嘴按 `nozzle * 1.125` 自适应；③ Bambu Studio `02.09.01.70` 实测 `"直线"` 对应 `sparse_infill_pattern="zig-zag"`（`"line"` 会返回 `-18`），FatCat 对 OrcaSlicer 自动映射到 `"rectilinear"`。详尽实跑证据见 `docs/samina-refactor-progress.md`。

### 27.1 工艺预设可调参数重构（更聚焦、无冗余拆分）

在单一有效参数解析器（`core/effective_export_params.py` 与前端镜像 `frontend/src/project/effectiveExportParams.ts`）以及 `ExportPresetsPanel.tsx` 中，按以下规则收敛用户可调参数：

1. **内部与顶面打印速度四合一（联动唯一设置）**：
   - 将 **内墙速度（`inner_wall_speed`）**、**稀疏填充速度（`sparse_infill_speed`）**、**内部实心填充速度（`internal_solid_infill_speed`）** 与 **顶面速度（`top_surface_speed`）** 合并为单一工艺参数（UI 展示为「其他打印速度 / 内墙·填充·顶面速度」），这 4 项在导出与生效表中**始终保持完全相同**；
   - **外墙速度（`outer_wall_speed`）** 保持独立可调（默认 `50 mm/s`）；
   - **首层速度**：首层外墙速度（`initial_layer_speed`）与首层其他/填充速度（`initial_layer_infill_speed`）默认均为 `50 mm/s`（实施时按需保留独立微调或统一默认 `50`）；
   - **空移速度（`travel_speed`）**：默认 `500 mm/s`。
2. **线宽设置（统一内部/顶面/首层 + 独立外墙）**：
   - 新增工艺级线宽可配置能力，所有线宽默认值统一为 **`0.45 mm`**（替代原先按 `nozzle + 0.02` 锁死不可调的策略；若切换非 `0.4 mm` 喷嘴，实施时核实是否仅在用户未显式覆写时给出喷嘴安全校验提示而非偷偷覆盖默认值）；
   - **统一线宽（联动写入）**：默认线宽（`line_width`）、首层填充/首层线宽（`initial_layer_line_width`）、内墙线宽（`inner_wall_line_width`）、顶面线宽（`top_surface_line_width`）、稀疏填充线宽（`sparse_infill_line_width`）及内部实心填充线宽（`internal_solid_infill_line_width`）统一为一个设置项，修改即同步写入上述全部键；
   - **外墙线宽（`outer_wall_line_width`）**：保持**独立设置**，默认同样为 **`0.45 mm`**。
3. **Arachne 与首层流量**：
   - 支持配置 Arachne **最小特征尺寸（`min_feature_size`）**（与现有 `wall_generator`、`min_bead_width` 同组呈现，支持 `%` 或合法格式校验）；
   - **首层流量比（`initial_layer_flow_ratio`）** 默认调整为 **`1.1`**。

### 27.2 导出预设固定不变式与默认基线清单

所有通过 Samina 导出的 3MF 工艺配置（`core/machine_process_overlay.py` + `core/effective_export_params.py`）必须严格满足以下基线（实施前第一步先核对 FatCat / Bambu Studio / OrcaSlicer / PrusaSlicer 的精确原生字段名与枚举值，严禁猜测枚举）：

| 参数项 | 语义 / 预期原生键（实施时向 FatCat 核实） | 目标值 / 约束 | 类型 |
| --- | --- | --- | --- |
| 顶面图案 | `top_surface_pattern` | 单调线（`monotonicline`） | 导出固定基线 |
| 底面图案 | `bottom_surface_pattern` | 单调线（`monotonicline`） | 导出固定基线 |
| 内部实心填充图案 | `internal_solid_infill_pattern` | 单调线（`monotonicline`） | 导出固定基线 |
| 底部壳体层数 | `bottom_shell_layers` | `1` | 导出固定基线 |
| 顶部壳体层数 | `top_shell_layers` | `0` | 导出固定基线 |
| 识别狭窄内部实心填充 | `detect_narrow_internal_solid_infill` | 关闭（`"0"`） | 导出固定基线 |
| 稀疏填充密度 | `sparse_infill_density` | 始终 `100%` | 导出固定基线 |
| 稀疏填充图案 | `sparse_infill_pattern` | 直线（核实 Bambu/FatCat 对应「直线」的精确枚举，如 `line` / `alignedrectilinear`） | 导出固定基线 |
| 墙层数 | `wall_loops` | `1` | 导出固定基线 |
| 分辨率 | `resolution` | `0.0` | 导出固定基线 |
| 切片间隙闭合半径 | `slice_closing_radius` | `0.04` | 导出固定基线 |
| 全部线宽（统一 + 独立外墙） | `line_width` / `initial_layer_line_width` / `inner_wall_line_width` / `top_surface_line_width` / `sparse_infill_line_width` / `internal_solid_infill_line_width` + `outer_wall_line_width` | 默认 `0.45`（mm） | 可调默认 |
| 首层流量比 | `initial_layer_flow_ratio` | 默认 `1.1` | 可调默认 |
| 外墙速度 | `outer_wall_speed` | 默认 `50`（mm/s） | 可调默认 |
| 其他速度（四合一） | `inner_wall_speed` = `sparse_infill_speed` = `internal_solid_infill_speed` = `top_surface_speed` | 默认 `100`（mm/s） | 可调默认（四键恒等） |
| 首层外墙及其他首层速度 | `initial_layer_speed` / `initial_layer_infill_speed` | 默认 `50`（mm/s） | 可调默认 |
| 空移速度 | `travel_speed` | 默认 `500`（mm/s） | 可调默认 |
| Arachne 最小特征尺寸 | `min_feature_size` | 支持用户设置（保留合法范围与 `%` 校验） | 可调参数 |

**兼容与迁移边界**：
- 旧版用户自定义工艺预设或已保存 `.samina.json` 中若带有独立的 `inner_wall_speed` / `sparse_infill_speed` / `internal_solid_infill_speed` / `top_surface_speed` 历史覆盖，读取迁移时按确定优先级归一到合并速度（并保留版本标记），不静默崩溃；
- PrusaSlicer 等不支持特定字段的切片器仍通过现有 `_PRUSA_UNSUPPORTED_PROCESS_KEYS` / FatCat 兼容表显式过滤或映射并在生效表中说明。

### 27.3 右栏信息架构重排：预设迁入「配置」页签，原堆叠内容下移底部

调整 `frontend/src/studio/ObjectInspector.tsx` 与 `frontend/src/i18n/translations.ts`：

1. **页签更名**：将右栏第 4 页签（原 `id: "stack"`、`studio.tab.stack` = 「堆叠 / Stack」）的按钮文案更改为 **「配置」**（英文 `Config`，内部路由/测试兼容可保持明确语义并同步更新相关测试）。
2. **预设相关板块迁入「配置」页签顶部**：
   - 将原本位于第 5 页签（`预览`）中的「导出预设（`ExportPresetsPanel`）」「生效参数与来源（`EffectiveParamsTable`）」「导出前检查（`PreExportChecklist`）」整体迁移到「配置」页签上部；
   - 保持现有折叠 `<details>` 紧凑高密度布局与内部滚动，不拉高根页面。
3. **原堆叠展示内容下移至「配置」页签最下方**：
   - 将原 `ObjectStackTab`（层计划、物理 Z 区间、耗材槽与堆叠配方详情）置于「配置」页签的预设/检查板块之下（最底部），用户往下滚动即可查看或微调堆叠；
   - 原第 5 页签「预览」回归纯粹的 2D/分层预览缩略图、整体预测色/分层查看入口及预览状态提示，消除预览页签过长与概念混杂。

### 27.4 最佳落实时机与实施拆分

**推荐顺序：作为 Round 5A 首个短周期特性分支（优先于 P14 实施）**

- **理由 1（零冲突、高收益）**：P15 聚焦于参数解析器（`core/machine_process_overlay.py`、`core/effective_export_params.py`、`frontend/src/project/effectiveExportParams.ts`）与主工作台右栏（`ObjectInspector.tsx`、`ExportPresetsPanel.tsx`），与当前已验证的 Round 4 基线边界清晰，也不与 P14（图像编辑页双视图）争抢任何文件；
- **理由 2（切片质量立竿见影）**：先落 P15 并用 Bambu Studio 实切验证上述 100% 直线填充、单调线顶底、0.45 线宽、1.1 首层流量与 50/100/50/500 速度，后续 P14 验收导出 3MF 时即可直接受益于新版默认工艺；
- **理由 3（避免污染当前多对象 3D 预览修复提交）**：当前分支已完成 Round 4 验收与多对象 3D 预览实时修复，先收口合入后再以独立分支 `Samm-Fang/feat/process-presets-config-tab` 交付 P15，提交历史干净可回溯。

**实施时按 2 个独立验证批次推进：**

| 批次 | 范围 | 核心交付与验收 |
| --- | --- | --- |
| **Step 1：前后端参数解析器与 3MF 导出基线** | `core/machine_process_overlay.py`、`core/effective_export_params.py`、`frontend/src/project/effectiveExportParams.ts`、前后端单测与 3MF 读回测试 | 核实 FatCat 原生字段与枚举；落地四合一速度、统一/独立外墙线宽、`min_feature_size`、新默认值与全部固定切片不变式；Pytest + 3MF `project_settings` 读回 + Bambu Studio 实切核对 |
| **Step 2：预设 UI 重构与右栏「配置」页签迁移** | `ExportPresetsPanel.tsx`、`EffectiveParamsTable.tsx`、`ObjectInspector.tsx`、`translations.ts`、前端 Vitest 与 A15 视口回归 | 落地简化后的速度/线宽/Arachne 控件；右栏「堆叠」改名「配置」、预设/生效参数/检查上置、原堆叠下置到底部；完成 A21 全链路与深浅主题滚动检查 |

## 28. 项目对象右栏的全局与对象设置（2026-12-01）

> 状态：**已实现并完成自动化全链路验证（2026-12-02）**（对应 R22、P16 和 A22，严格隔离 P05/P06 保护区；详尽实跑证据见 `docs/samina-refactor-progress.md`）。采用切片器常见的双视图切换，沿用 Samina 现有右栏、页签和视觉规范。

### 28.1 两个视图

- 「全局设置」展示打印盘共享设置及适用于所有对象的默认值，并允许在未选中对象时编辑。
- 「对象设置」绑定当前对象，展示对象独有设置以及允许对象覆盖的字段，并标明有效值来自「继承全局」还是「对象覆盖」。取消选择时显示选择提示。
- 视图颜色、视图透明度及整盘层设置仅在全局视图编辑，在对象设置中隐藏。对象的只读分层预览仍可按当前对象浏览。
- 切换作用域只切换控件视图。切对象时更新身份和有效值，保留各对象已确认的设置和编辑。

### 28.2 全局值如何下传

- 全局设置提交后，用同一套解析取得每个对象的新有效值。全局专属字段统一读取全局值；可继承字段默认读取全局值，只有当前对象对该字段的显式覆盖优先。「恢复继承」清除该覆盖，并立即读取当前的全局值。
- 预览、配色、堆叠和生成按字段用途消费解析结果。整盘层设置沿用唯一的物理 Z 计划。预览的显示参数只进入对应视图。
- 共享参数保存在项目或打印盘作用域，对象保存其独有字段和显式覆盖。复用已确认快照、撤销重做与已有项目的有效值迁移。待排对象保留继承关系，移入盘后按当时的全局值生成。

### 28.3 实施顺序与验收

1. 从右栏现有字段出发登记其作用域、下游入口和对预览或生成的影响，先接通统一有效参数解析及旧项目读入。
2. 在右栏接入两种视图及字段来源提示，保证切换、无选中对象、独立编辑和恢复继承的行为一致。
3. 按 A22 使用两个在盘对象和一个待排对象验收，分别核对 UI、实际请求、保存重开和 3MF。用旧项目对照升级前后的有效参数。

## 29. Kubelka-Munk 虚拟耗材、4 视图可达色域与实测晋升闭环（2026-12-01/02）

> 状态：**已实现并完成软件自动化验收（2026-12-02）**（对应 R23 / P17 / A23，提交 `265b0619`、`a95c840a`）。

### 29.1 统一物理光学模型与虚拟耗材

- 以 Fresnel 边界 Kubelka-Munk 光学估算（`core/single_stage/virtual_material_optics.py`）作为虚拟耗材录入与物理二校的统一光学基线，在保持既有 Stage A 前向模型与 `(E, k, C0)` 语义不变的前提下，避免各向同性常数近似导致的严重色偏。
- 支持批量虚拟耗材录入（`VirtualMaterialEntryPanel.tsx`），与实测耗材档案共享同一耗材库、选择器与缓存体系，明确记录 `virtual_material` 来源元数据。

### 29.2 只读 TD 拟合对比与 4 视图可达色域工作台

- 只读 TD 拟合对比工具严禁修改磁盘上的实测档案；用于直观检验任意实测/虚拟耗材在不同 TD 假设下的 1–10 层白/黑底预测偏差。
- 4 视图可达色域工作台（`MaterialGamutPanel.tsx`、`core/material_cache_visualization.py`）支持穷举当前耗材组合在 1–10 层下的真实可达色域与目标色实时探测。

### 29.3 与 P08 物理二校 v2 及实测无损晋升闭环

- 在 `core/single_stage/material_td_adapter.py` 中注册 `kubelka_munk_secondary_v2`（`2.0.0`），以 Stage A 实测 `(E_real, k_real)` 为基线保留 75% 通道各向异性并做有界物理微调，同时 100% 保留旧 `td_srgb_constrained_v1` 读回兼容。
- 提供只读二校预览接口 `POST /api/extractor/gradient-card-materials/{dir}/secondary-calibration/preview`，用户在 `MaterialLibraryPanel` 提交二校前可直接查看原版 vs 二校版 1–10 层对比色带与 $\Delta E_{00}$。
- 当用户为虚拟耗材补拍梯度卡后，支持通过 `POST /api/extractor/gradient-card-materials/{dir}/promote-measured` 一键无损晋升为实测 Stage A 新版本（保留同一 `material_profile_id` 与品牌归类，旧虚拟 `v1` 留存历史支持回滚，旧项目版本绑定不崩溃且可手动升级/撤销）。

## 30. Electron 桌面双产物打包分发与冷启动/渲染性能冲刺（2026-12-02 规划）

> 后端专项于 2026-12-03 落地。冷启动、进程与文件回收、Windows 后端包及隔离冒烟证据见 [进度记录](docs/samina-refactor-progress.md)。Electron 双产物及干净 Windows 的完整 A24 验收仍待执行。

### 30.1 Windows 双产物发布与自包含运行时

- 构建两套面向终端用户的 Windows 发布产物：
  1. **NSIS 安装包**（标准安装/卸载体验）；
  2. **免安装便携版 ZIP**（解压即用，配置与恢复目录遵循用户数据隔离规则）。
- 两种产物均内置自包含 **Python 3.12 运行时**、**原生 SVG Rust 扩展（`lumina-svg-core`）** 与 **FatCat 3MF 引擎依赖**，在未预装 Python/Node/Rust 的干净 Windows 机器上零环境配置即可启动运行。

### 30.2 冷启动与启动反馈指标

- **窗口首帧 ≤ 1.5s**：Electron 主窗口快速呈现启动反馈，严禁长时间白屏或无响应假死。
- **后台服务就绪可交互 ≤ 5s**：FastAPI 后端与工作池启动状态通过明确阶段提示反馈给用户，就绪后自动切入工作台；若端口冲突或原生依赖异常，给出可执行错误提示与日志定位入口。

### 30.3 3D/2D 渲染帧率与内存预算门禁

- **多对象与大画幅流畅度**：单盘 5+ 对象及大画幅分块场景下，2D 排版拖拽/缩放与 3D 预览轨道交互保持高帧率流畅响应（不阻塞主线程、不做冗余全量重建）。
- **零资源泄漏回归**：自动化执行连续 **10 次** 项目切换与整盘 2D/3D 预览刷新，核查 WebGL 上下文计数、Object/Blob URL 释放、渲染进程堆内存曲线与 Python 后台子进程清理，确认无持续增长或孤儿进程残留。
- **验收标准（A24）**：在干净 Windows 环境分别验证 NSIS 安装包与便携版 ZIP 的首次冷启动、核心导入→预览→导出 3MF 主链路、5+ 对象流畅度及 10 次连续切换泄漏检查，记录实测硬件、耗时与内存数据。
