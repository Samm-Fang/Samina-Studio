<div align="center">

<img src="assets/readme/samina-splash-hero.png" alt="Samina Studio — Garnet 启动页" width="820">

# Samina Studio

**Multi-Material Color Studio · 面向 Windows 桌面的多色 FDM 打印工作台**

[English](README.md) · [简体中文](README_CN.md) · [下载最新 Windows 安装包](https://github.com/Samm-Fang/Samina-Studio/releases/latest) · [更新日志](CHANGELOG_CN.md)

[![Release](https://img.shields.io/github/v/release/Samm-Fang/Samina-Studio?label=Release&color=c73320)](https://github.com/Samm-Fang/Samina-Studio/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-c96f78)](#安装与运行)
[![License](https://img.shields.io/badge/License-AGPL--3.0-534f4f)](LICENSE)

</div>

---

**Samina Studio**（名字源自 **Samm’s Lumina**）是 [Lumina Studio 2](https://github.com/lumina-layer-studio/Lumina-Layers) 的社区 Fork，专注于高密度桌面端前端体验与多对象工作流优化。你可以把位图和 SVG 放在同一张打印盘上，为每个对象单独修图、配色与微调参数，再检查整盘预测色、分层掩膜与生效工艺参数，最后一键导出可直接切片的 3MF。

> 启动页上的白狼立绘是主要开发者 Samm Fang 的 OC **Garnet**，嘴里叼着的**苇管笔**也是 Samina Studio 的品牌标志。

## 界面一览

Samina Studio 采用低饱和暖灰 **Material Design 3** 高密度桌面语言，支持浅色 / 深色主题独立色彩映射，并在切换主题时保持原图、耗材色卡与预测打印色绝对不受主题偏移影响。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/samina-workbench-light.png" alt="Samina Studio 浅色工作台" width="100%">
      <sub><b>多对象图像转换工作台（浅色模式）</b> · 3D 纹理热床、双作用域检查器与 30 层叠色</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/samina-workbench-dark.png" alt="Samina Studio 深色工作台" width="100%">
      <sub><b>多对象图像转换工作台（深色模式）</b> · 独立暖炭色阶映射与画作色彩免疫</sub>
    </td>
  </tr>
</table>

### 耗材光学模型与可达色域分析

内置基于实测梯度色卡的耗材档案与 **Saunderson-KM v3** 虚拟耗材光学模型，可直接穷举任意耗材组合在指定层数与黑白基底下的可达色域，并在 **色相 × 饱和度**、**色相 × 相对亮度**、**CIELAB 凸包**与 **RGB 投影** 中实时探测目标色可达性与最接近配方。

<div align="center">
  <img src="assets/readme/samina-gamut-analysis.png" alt="Samina Studio 可达色域分析工作台" width="96%">
  <br>
  <sub><b>可达色域分析工作台</b> · 5 色 CMYKW 耗材 5 层白底 3,125 组配方实时可视化与目标色探测</sub>
</div>

## 从一张图到一盘 3MF

1. **多对象同盘排版**：在**图像转换**工作台导入 PNG、常规位图或原生 SVG，选择机型、喷嘴与打印板，同盘自由摆放、缩放、旋转并查看 2D/3D 预览；右侧 5 标签检查器支持在「全局设置」与「对象设置」之间一键切换。
2. **双模式叠色匹配**：选用实测耗材档案、虚拟耗材或经典 LUT 进行配色——保住眼睛、细线等微细节选**色块细节优先（色相范围优先）**，保住平滑明暗过渡选**颜色渐变优先**；支持解锁至 **30 层叠色**与动态有效叠层优化。
3. **内置图像编辑与矢量化**：进入**图像编辑**执行裁剪、旋转、色阶/曲线、画笔/橡皮擦及「2D 选色与魔棒」局部换色与配方锁定；**图像转矢量**可将位图原地替换为保留排版的原生 SVG（支持撤销）。
4. **整盘检查与 3MF 导出**：在右栏查看**整体预测色**、**逐层掩膜**、生效工艺参数与堆叠顺序；将工程保存为自包含的 `.samina.json`，并将盘上对象合并导出为含精确层高、背板填充率修改器与耗材映射的 3MF，直接发送到切片软件。

## 核心特性

- **全新异形透明桌面启动页**：Windows 透明无边框启动窗口，大圆角分色底板搭配 Garnet 破框立绘与每次启动随机抽取的开发者小贴士。
- **MD3 耗材库与 LUT 库**：本地与云端双栏视图、可折叠筛选侧边栏、3D 校准色卡缩略图、参数二校与版本回退。
- **应用内检查更新**：支持在顶栏菜单、设置页与关于弹窗中直接检查 `Samm-Fang/Samina-Studio` 的 GitHub Releases 更新与说明。
- **创意结构与扩展工作区**：内置**模型贴图**独立工作区、超大尺寸**大画幅分块**，以及挂件环、磁铁槽、浮雕与掐丝等高级结构选项。
- **Lumina 2.x 工程双向兼容**：支持导入 Lumina 2.x 工程继续编辑，并可导出兼容副本附带差异报告。

## 打印成品与色卡展示

> 以下实拍成品与梯度色卡示例沿用自上游 Lumina-Layers 社区展示，版权归原作者所有，详见 [图片出处记录](assets/readme/SOURCES.md)。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-artwork-range.png" alt="多样画风与题材实拍" width="100%">
      <sub>多风格插画与照片的多层混色表现</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-color-counts.png" alt="不同耗材色数对比" width="100%">
      <sub>不同耗材数量与叠层配置下的实拍还原度</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-creative-objects.png" alt="浮雕、挂件与创意结构" width="100%">
      <sub>挂件、磁吸、浮雕与掐丝等立体工艺应用</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-large-format.png" alt="大画幅分块拼接" width="100%">
      <sub>超出打印盘尺寸的大画幅自动分块拼图</sub>
    </td>
  </tr>
</table>

<details>
<summary>展开查看：更多形态与梯度校准色卡示例</summary>
<br>
<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme/showcase-form-factors.png" alt="多种成品形态" width="100%">
      <sub>不同形态与应用场景实拍</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme/calibration-1x.png" alt="单张梯度校准色卡" width="48%">
      <img src="assets/readme/calibration-2x.png" alt="双面梯度校准色卡" width="48%">
      <br>
      <sub>用于实测耗材光学参数的黑白基底梯度校准色卡</sub>
    </td>
  </tr>
</table>
</details>

## 安装与运行

### Windows 安装包（推荐）

前往 [GitHub Releases](https://github.com/Samm-Fang/Samina-Studio/releases/latest) 下载最新的 `Samina-Studio-*-win-x64.exe` 安装包（附带 `.sha256` 校验文件）。安装包内建完整 Electron 桌面宿主与 Python 3.12 运行环境，无需手动配置环境，双击安装后即可从桌面或开始菜单启动 **Samina Studio**。

### 从源码启动

以下命令适用于 Windows PowerShell。推荐使用 **64 位 CPython 3.12**、**Node.js 24.x** 与 **pnpm 10.33.2**。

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

Electron 会自动启动并托管本地 Python 后端与 Vite 前端。若希望在浏览器中使用，可在仓库根目录运行 `python start_all.py`，打开终端输出的前端地址即可。更多平台与原生依赖说明见 [桌面源码运行指南](docs/desktop-electron.md)。

## 开发与验收

| 想了解什么 | 入口文档 |
| --- | --- |
| 功能范围、已知限制与待验收项 | [实施计划](plan.md) |
| 回归结果、样例工程与切片证据 | [实施记录](docs/samina-refactor-progress.md) |
| 后端、前端、桌面宿主与模块入口 | [代码地图](CONTEXT-MAP.md) |
| 3MF 参数映射与切片器差异 | [3MF 导出说明](docs/3mf-metadata-export.md) |
| 测试命令与问题复现指南 | [测试说明](docs/test_operations.md)、[反馈报告说明](docs/bug-report-reproducibility.md) |

本地开发基于 FastAPI、React 19 / TypeScript、Zustand、Three.js 与 Electron。提交问题时请尽量附上版本号/提交号、最小可复现图片或工程、机型与喷嘴设置，以及预期与实际表现。

## 致谢、上游与许可

<img src="frontend/public/samina-workspace-watermark.webp" alt="Samina Studio 品牌字标" width="180" align="right">

Samina Studio 基于 [Lumina-Layers（Lumina Studio 2）](https://github.com/lumina-layer-studio/Lumina-Layers) 开发。衷心感谢**大胖肥猫**和所有 [Lumina-Layers 的贡献者](https://github.com/lumina-layer-studio/Lumina-Layers/graphs/contributors)，以及 HueForge、AutoForge、[ChromaStack](https://github.com/borealis-zhe/ChromaStack)、[LD_ColorLayering](https://github.com/Luban-Daddy/LD_ColorLayering) 和 [ChromaPrint3D](https://github.com/Neroued/ChromaPrint3D) 等项目分享的宝贵经验。上游色卡校准教程见 [Lumina Wiki](https://wiki.luminastudio.com.cn/)，展示图出处见 [图片记录](assets/readme/SOURCES.md)。

软件许可见 [AGPL-3.0-only 许可证](LICENSE)与 [许可说明](LICENSING.md)。独立组件、依赖与图片适用各自条款，见 [第三方资源声明](THIRD_PARTY_NOTICES.md)。生成模型与打印件的使用与署名见 [生成物条款](OUTPUT-TERMS.md)与 [商业授权说明](COMMERCIAL-LICENSE.md)。
