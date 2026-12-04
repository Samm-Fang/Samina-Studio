# Samina Studio

[English](README.md)

<img src="frontend/public/samina-workspace-watermark.webp" alt="Samina Studio 字标" width="200" align="right">

Samina Studio 是一个面向 Windows 桌面的多色 FDM 打印工作台。你可以把位图和 SVG 放在同一张打印盘上，为每个对象单独改图和配色，再检查整盘的颜色、层序和工艺参数，最后导出 3MF 到切片器。

工程可以保存成自包含的 `.samina.json`，以后打开还能继续调整排版和编辑。打印盘共享耗材槽位和层计划，每个对象保留自己的尺寸、位置、旋转、描边和局部颜色编辑。暂时不想打印的对象可以留在待排列表中。

## 从一张图到一盘 3MF

1. 在**图像转换**工作台导入 PNG、其他位图或 SVG，选好机型、喷嘴和板型，再调整对象的大小和位置。右栏可在「全局设置」与「对象设置」之间切换。
2. 选择与实际耗材相符的 LUT 或耗材档案，再匹配颜色。想保住眼睛、细线等小面积颜色时选「色块细节优先（色相范围优先）」。想保住大面积的明暗过渡时选「颜色渐变优先」。输出配方预算、输入量化色数和耗材槽位数分别控制不同的量。
3. 需要修图时，进入**图像编辑**。可以裁剪、旋转、调色阶和曲线，也可以通过「2D 选色与魔棒」给局部换目标色或指定配方。「图像转矢量」允许把结果原地替换成 SVG，保留原对象的排版，并可撤销。对 SVG 使用像素工具前可以创建独立的位图副本。
4. 检查**整体预测色**和**分层预览**，并在右栏「配置」中查看生效的工艺参数和堆叠顺序。保存项目，再将盘上对象一起导出为 3MF。在切片器中核对耗材映射、层高、擦料塔和摆放后再打印。

## 耗材和已有工程

- **耗材管理**支持基于梯度色卡建立实测档案，也支持用色值和 TD 录入虚拟耗材。可以查询目标色的配方、浏览选定材料组合的预测色域。项目绑定具体的耗材档案版本，更新材料时可明确选择是否升级。
- **打开 Lumina 2.x 工程**可以从旧项目继续编辑。需要回到 Lumina 时，可导出兼容副本并查看差异报告。完整工程以 Samina 的 `.samina.json` 为准。
- **模型贴图**有独立页面，尺寸超过打印盘的图案可以使用**大画幅分块**。挂件环、磁铁槽、浮雕和掐丝等选项放在工作台的「高级设置」中。

## 运行

### Windows 测试版

如果你已拿到 P05/P06 测试安装包，双击安装后从开始菜单打开 **Samina Studio Test**。安装包含 Electron 和 Python 后端，并使用独立的设置目录。测试分支新增了画笔和擦除，笔画可撤销，也可以限定在冻结的选区内。测试包范围和已验证的操作见 [实施记录](docs/samina-refactor-progress.md)。

### 从源码启动

以下命令用于 Windows PowerShell。推荐使用 **64 位 CPython 3.12**、**Node.js 24.x** 和 **pnpm 10.33.2**。

```powershell
git clone https://github.com/Samm-Fang/Samina-Studio.git
cd Samina-Studio
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
pnpm --dir frontend install --frozen-lockfile
pnpm --dir electron install --frozen-lockfile
pnpm --dir electron start
```

Electron 会启动并管理本地后端和前端。想在浏览器使用时，从仓库根目录运行 `python start_all.py`，再打开终端显示的前端地址。平台支持、原生依赖和故障排查见 [桌面源码运行指南](docs/desktop-electron.md)。

## 开发与验收

| 想了解什么 | 从这里开始 |
| --- | --- |
| 功能范围、已知限制和待验收项 | [实施计划](plan.md) |
| 回归结果、样例工程和切片证据 | [实施记录](docs/samina-refactor-progress.md) |
| 后端、前端、桌面宿主和各模块入口 | [代码地图](CONTEXT-MAP.md) |
| 3MF 配置和切片器差异 | [3MF 导出说明](docs/3mf-metadata-export.md) |
| 测试命令和问题复现 | [测试说明](docs/test_operations.md)、[反馈报告说明](docs/bug-report-reproducibility.md) |

本地开发使用 FastAPI、React / TypeScript 和 Electron。改动配色、选区或打印参数时，建议用同一个小工程对照预览、保存重开和导出。提交问题时附上提交号、最小可复现输入、设备与喷嘴配置，以及预期和实际结果，会更容易定位。

## 上游与许可

Samina Studio 基于 [Lumina-Layers（Lumina Studio）](https://github.com/lumina-layer-studio/Lumina-Layers) 开发。感谢 [Lumina-Layers 的贡献者](https://github.com/lumina-layer-studio/Lumina-Layers/graphs/contributors)，以及 HueForge、AutoForge、[ChromaStack](https://github.com/borealis-zhe/ChromaStack)、[LD_ColorLayering](https://github.com/Luban-Daddy/LD_ColorLayering) 和 [ChromaPrint3D](https://github.com/Neroued/ChromaPrint3D) 等项目分享的经验。上游色卡教程见 [Lumina Wiki](https://wiki.luminastudio.com.cn/)，原展示图片的出处见 [图片记录](assets/readme/SOURCES.md)。

软件许可见 [AGPL-3.0-only 许可证](LICENSE)和 [许可说明](LICENSING.md)。独立组件、依赖和图片适用各自条款，见 [第三方资源声明](THIRD_PARTY_NOTICES.md)。生成模型和打印件的使用与署名见 [生成物条款](OUTPUT-TERMS.md)和 [商业授权说明](COMMERCIAL-LICENSE.md)。
