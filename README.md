# 法律人业务管理系统

![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=111)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Local First](https://img.shields.io/badge/Local--First-Markdown-1f1d19?style=for-the-badge)
![Desktop](https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows-7A5C37?style=for-the-badge)

面向律师、法务和小型法律服务团队的桌面业务管理系统。选择本地文件夹即可管理客户、合同、案件、开票和日程，无需部署服务器或数据库。

业务记录以 Markdown 为准。Rust 负责工作区读写和检索，React 负责交互。可选的 AI 服务用于辅助填表、分析收件材料和起草文书。

[交互架构图](项目架构图/法律人业务管理系统架构图.html) · [矢量架构图](项目架构图/法律人业务管理系统架构图.svg) · [架构改造与验收](docs/架构改造与验收-2026-12-12.md) · [打包指南](docs/打包指南.md)

## 目录

- [产品亮点](#产品亮点)
- [适合谁使用](#适合谁使用)
- [功能总览](#功能总览)
- [业务流程图](#业务流程图)
- [主要模块](#主要模块)
- [工作区结构](#工作区结构)
- [典型使用流程](#典型使用流程)
- [AI 能力总览](#ai-能力总览)
- [使用技巧](#使用技巧)
- [安装与运行](#安装与运行)
- [从源码开发](#从源码开发)
- [GitHub Actions 打包](#github-actions-打包)
- [数据与隐私边界](#数据与隐私边界)
- [路线图](#路线图)

## 产品亮点

| 能力 | 说明 |
| --- | --- |
| 本地优先 | 业务资料保存在工作区，基础功能无需配置 AI。 |
| Markdown 主数据 | 每条记录都是独立 Markdown，结构化字段写入 YAML frontmatter，自然语言说明写在正文。 |
| 单事项 + 月快照 | 客户、合同、案件等单条记录是事实来源，月度台账只是从事实来源生成的快照。 |
| 固定业务模块 | 客户、利冲、服务合同、诉讼、非诉、开票、日历七大模块覆盖常见法律业务。 |
| 字段级自定义 | 每个模块可以调整字段是否入台账、是否可筛选，也可以增加字段。 |
| 记录管理 | 从台账编辑记录。桌面版可恢复已删除的业务记录及随附资料。 |
| 本地利冲辅助 | 基于现有客户、历史事项和相对方字段做本地匹配，帮助立项前人工核查。 |
| 智能收件箱 | 材料导入后可手动建档，也可逐份确认后用 AI 抽取字段，在本地匹配已有记录。 |
| 案件文件整理 | 诉讼案件可扫描本地案件文件夹，生成整理建议，用户勾选确认后再移动、重命名和写入整理日志。 |
| AI 辅助填表 | 可粘贴文本或上传文件，让 AI 生成字段草稿，用户确认后再应用到表单。 |
| 文书起草 | 用业务记录填充 DOCX 模板，或通过 AI 识别变量、自由起草。 |
| 附件归档 | 每条记录可维护独立附件目录，便于和 Finder、Obsidian、Git 等工具配合。 |
| 跨平台安装包 | 支持 macOS `.dmg`，GitHub Actions 可构建 Windows NSIS `*.exe` 安装包。 |

## 适合谁使用

- 独立律师：希望用一个本地工具管理客户、案件、合同、开票和日程。
- 小型法律服务团队：不想先搭服务器，也不想把全部业务资料放到云端 CRM。
- 企业法务：需要把事项、合同、日程、开票、利冲记录沉淀在本地资料库。
- 重视可迁移数据的人：希望记录能被普通文本编辑器、Obsidian、Git 继续读取。

## 功能总览

```mermaid
flowchart TB
  Product((法律人业务管理系统))
  Product --> Workspace[工作区]
  Product --> Modules[台账模块]
  Product --> Data[数据能力]
  Product --> Assistant[智能辅助]
  Product --> Delivery[交付]

  Workspace --> WorkspaceA[新建本地工作区]
  Workspace --> WorkspaceB[打开最近工作区]
  Workspace --> WorkspaceC[重读 Markdown]
  Workspace --> WorkspaceD[多工作区切换]

  Modules --> ModulesA[客户管理]
  Modules --> ModulesB[利冲检查]
  Modules --> ModulesC[服务合同]
  Modules --> ModulesD[诉讼管理]
  Modules --> ModulesE[非诉管理]
  Modules --> ModulesF[开票管理]
  Modules --> ModulesG[日历管理]

  Data --> DataA[单事项 Markdown]
  Data --> DataB[YAML frontmatter]
  Data --> DataC[月度台账快照]
  Data --> DataD[CSV 导出]
  Data --> DataE[附件目录]
  Data --> DataF[收件箱待处理区]

  Assistant --> AssistantA[AI 字段抽取]
  Assistant --> AssistantB[本地规则抽取]
  Assistant --> AssistantC[关系字段复用]
  Assistant --> AssistantD[本地利冲分析]
  Assistant --> AssistantE[新建/关联建议]

  Delivery --> DeliveryA[macOS DMG]
  Delivery --> DeliveryB[Windows EXE]
  Delivery --> DeliveryC[GitHub Actions]
```

## 业务流程图

### 从材料到台账

```mermaid
flowchart LR
  A[选择本地工作区] --> B[新建或打开业务模块]
  B --> C{录入方式}
  C -->|手动填写| D[结构化字段]
  C -->|AI 辅助| E[字段草稿]
  C -->|本地规则| F[基础抽取]
  E --> G[用户核对]
  F --> G
  D --> G
  G --> H[保存为单事项 Markdown]
  H --> I[台账列表]
  H --> J[附件目录]
  H --> K[月度 MD 快照]
  H --> L[CSV 导出]
```

### 本地数据边界

```mermaid
flowchart TB
  subgraph App[桌面 App]
    UI[React 前端]
    Tauri[Tauri 命令层]
  end
  AI[用户配置的 AI 服务]
  Keys[系统凭据库]

  subgraph Workspace[用户本地工作区文件夹]
    Config[.legalbiz/config.json]
    MD[业务 Markdown]
    Attach[附件目录]
    Ledger[月度台账快照]
  end

  UI --> Tauri
  Tauri --> Config
  Tauri --> MD
  Tauri --> Attach
  Tauri --> Ledger
  Tauri --> Keys
  Tauri -. 确认发送材料 .-> AI
```

## 主要模块

| 模块 | 解决的问题 | 典型字段 |
| --- | --- | --- |
| 客户管理 | 管理客户基本信息、联系人、关联方、历史相对方。 | 客户名称、客户类型、联系人、关联方、历史相对方、负责人、状态 |
| 利冲检查 | 在接案或签约前记录利益冲突核查过程。 | 检查主题、拟委托人、相对方、关联方、检查日期、人工结论 |
| 服务合同 | 管理委托合同、法律服务合同和收款状态。 | 合同名称、客户、合同编号、服务范围、签署日期、金额、开票状态 |
| 诉讼管理 | 管理案件信息、法院、案号、开庭、期限、下一步任务和本地案件材料整理。 | 案件名称、客户/委托人、当事人、案号、法院、案由、程序、关键期限 |
| 非诉管理 | 管理合同审查、咨询、专项服务等非诉事项。 | 业务名称、客户、业务类型、交付期限、审查轮次、页数、字数、状态 |
| 开票管理 | 管理应收、已收、发票号、开票日期和合同关联。 | 开票事项、客户、关联服务合同、应收金额、已收金额、开票状态 |
| 日历管理 | 管理开庭、会议、期限、交付、任务等日程。 | 日程标题、类型、日期、时间、关联事项、状态 |

## 工作区结构

迁移或备份时请复制整个工作区，包含隐藏目录 `.legalbiz/`。部分目录在首次使用时创建。

```text
法律业务工作区/
  .legalbiz/
    config.json
    record-sequences.json
    templates/docx/
    trash/
  inbox/
    sources/
    pending/
    processed/2026-05/
  notes/2026/
  drafts/
  clients/
    CLI-2026-0001/
      index.md
      attachments/
  contracts/
    CON-2026-0001/
      index.md
      attachments/
  matters/
    2026/
      LIT-2026-0001/
        index.md
        notes/
        drafts/
        attachments/
        events/
      NON-2026-0001/
        index.md
        notes/
        drafts/
        attachments/
        events/
  conflict-checks/
    2026/
      CHK-2026-0001.md
      CHK-2026-0001-attachments/
  invoices/
    2026/
      INV-2026-0001.md
      INV-2026-0001-attachments/
  calendar/
    2026/
      CAL-2026-0001.md
      CAL-2026-0001-attachments/
  ledgers/
    2026/
      2026-05-litigation.md
```

关联诉讼或非诉事项的笔记和模板草稿保存在对应事项目录下，跨年仍沿用该目录。工作区外的自定义模板目录需另行备份。AI 密钥随系统账户保存，换机时需重新配置。

单条 Markdown 记录示例：

```markdown
---
id: LIT-2026-0001
module: litigation
title: 岚山科技 v. 北辰贸易 服务合同纠纷
client_name: 上海岚山科技有限公司
opposing_parties: 北辰贸易有限公司
case_number: (2026)沪0105民初1234号
court: 上海市长宁区人民法院
cause_of_action: 服务合同纠纷
opened_at: 2026-03-15
limitation_deadline: 2026-05-20
status: 待开庭
---

需要在开庭前完成证据目录、代理意见初稿。
```

## 典型使用流程

### 1. 第一次打开

1. 点击“新建工作区”或“打开工作区”，选择本地文件夹。
2. 试用时可选择“使用示例数据体验”。桌面版会写入示例记录，建议选择空文件夹。
3. 之后可从侧边栏底部切换工作区或查看“最近打开”。

### 2. 新建记录

1. 点击“快速新建”并选择业务模块。
2. 填写字段，在“正文”里补充沟通纪要或办理思路。
3. 点击“保存记录”。

### 3. 修改记录

1. 在台账中点击“修改记录”，或通过顶部搜索打开记录。
2. 核对字段和正文，点击“保存修改”。若原文件已被外部修改，请保留草稿并重新打开核对。
3. 误删业务记录后，可在桌面版“设置 → 回收站”恢复。

### 4. 生成月度台账

选择月份，点击“导出 → 月度台账 MD”。桌面版会把该模块当月的全部记录写入 `ledgers/{year}/{yyyy-mm}-{module}.md`，不受关键词和字段筛选影响。

### 5. 导出 CSV

筛选记录后点击“导出 → 当前结果 CSV”。导出文件带 UTF-8 BOM，可用 Excel 打开。

## AI 能力总览

桌面版在“设置 → AI 配置”中选择服务和模型。下列功能发送材料前会显示接收地址与模型，请核对后决定是否发送。

| 场景 | 说明 |
| --- | --- |
| 智能收件箱 | 分析文档类型、抽取业务字段。 |
| AI 辅助填表 | 粘贴文本或上传文件，让 AI 生成字段草稿。 |
| 文书起草 | 识别模板变量、提取变量值或根据描述起草文书。 |

### AI 填表与文件解析

每个新建或修改表单都可以配合“AI 助手 · 解析后填充表单”使用。

```mermaid
sequenceDiagram
  participant U as 用户
  participant A as 桌面 App
  participant L as 本地规则
  participant M as 可选 AI 模型
  participant F as 表单

  U->>A: 粘贴材料或选择文件
  A->>L: 尝试本地文本抽取
  alt 选择 AI 并确认发送
    A->>M: 发送用户确认的材料文本
    M-->>A: 返回字段建议
  else 选择本地规则
    L-->>A: 返回基础字段建议
  end
  A->>F: 展示可勾选字段草稿
  U->>F: 核对、调整、应用
  U->>A: 点击保存
```

支持场景：

- 粘贴合同、邮件、沟通纪要、案件摘要等文本。
- 上传有文字层的 PDF、DOCX、TXT、MD、CSV、JSON、YAML 等文件。
- 对非诉事项上传 `.docx`，自动读取页数和字数。
- 未配置 AI 时，仍可使用本地规则做基础提取。

注意边界：

- 扫描件 PDF 和图片 PDF 目前不做本地 OCR，需要先 OCR 后再粘贴或上传。
- 旧版 `.doc` 请先另存为 `.docx`。
- 请核对字段草稿后再应用到表单并保存。

### 智能收件箱

1. 在桌面版拖入或选择文件。系统按内容校验待处理材料，原件副本保存在 `inbox/sources/`。
2. 可直接“手动建档”，或点击“AI 分析”“批量分析”。每份材料单独确认，解析失败时不会发送给模型。
3. 核对字段后建档，或关联到本地匹配的记录。确认后副本归入附件目录。
4. 暂时不处理的材料可以跳过，之后在“已跳过”中点击“恢复待处理”。恢复不会自动调用 AI。

### 文书起草

- 模板起草可导入含 `{变量}` 的 DOCX，或用“AI 转模板”识别变量。手动填写、从业务记录填充或用 AI 提取变量值。点击“生成文书”后，桌面版保存草稿并支持另行导出 Word。
- 自由起草时，输入需求并根据追问补充事实，核对初稿后导出。自定义导出模板需包含 `{draft_body}`。

模板默认存放在 `.legalbiz/templates/docx/`，可在“设置 → 通用”中打开该目录。

### 诉讼案件文件整理

诉讼台账的每条记录右侧有“案件文件整理”按钮。它适合处理已经放进某个案件主文件夹里的材料：

1. 点击“扫描案件目录”，系统会比对上次扫描结果，找出新增或变更文件。
2. 勾选需要整理的文件，可选择“初筛生成方案”或“深入分析后生成方案”。
3. 系统使用本地规则生成建议。扫描和生成方案会写入扫描状态与整理建议。
4. 核对并勾选操作，点击“执行已确认操作”后才会移动或重命名材料。

## 使用技巧

### 多工作区

可以按年份、团队、客户组或业务类型创建多个工作区，例如：

```text
LegalBiz-2026/
LegalBiz-企业客户/
LegalBiz-个人客户/
LegalBiz-团队共享/
```

### 字段设置

在“设置”里可以调整各模块字段：

- 是否进入台账。
- 是否作为筛选字段。
- 是否新增自定义字段。

建议把“真正需要横向比较”的字段放入台账，例如状态、负责人、日期、金额；把较长的说明放进 Markdown 正文。

### 关系字段

客户、合同、事项字段支持从已有记录中复用信息。常见用法：

- 开票记录选择服务合同后，自动带出客户、金额和合同标题。
- 诉讼或非诉事项选择客户后，利冲区域会基于历史客户、相对方和关联方提示风险。
- 台账中的关联字段可跳转到对应记录。

### 外部编辑

因为数据是 Markdown，你可以：

- 用 Obsidian 查看和补充正文。
- 用 VS Code 批量搜索。
- 用 Git 做版本管理。
- 用系统 Finder 管理附件。

回到桌面应用时会自动检查业务记录的变化。若未看到更新，点击顶部“重读 Markdown”可完整重建内存索引。

## 安装与运行

### 下载发行版

正式版本发布后，可在 GitHub Releases 下载对应安装包。

- macOS Apple Silicon：下载 `.dmg`，打开后拖入“应用程序”。
- Windows x64：下载 `*-setup.exe`，双击安装。

以上为自动构建目标。macOS 安装包未做 Apple 公证，Windows 安装包未配置代码签名。安装前请核对来源。

### 本地试用

```bash
npm ci
npm run tauri:dev
```

### 浏览器演示

```bash
npm ci
npm run dev
```

浏览器演示按工作区名称将记录保存在当前站点的 `localStorage`。收件箱只记录文件信息，清除站点数据会丢失演示记录。读写本地工作区、归档原件和调用 AI 请使用桌面版。

## 从源码开发

### 环境要求

- Node.js 24
- Rust stable
- macOS 打包需要 Xcode Command Line Tools
- Windows 打包建议使用 GitHub Actions 的 `windows-latest`

### 常用命令

```bash
npm ci
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run lint
npm run build
npm run tauri:build
```

### 技术结构

用浏览器打开 `项目架构图/` 下的 HTML 文件即可离线查看。点击节点可查阅代码位置、命令签名与字段定义，选择业务流程可跟踪跨模块调用。按 `/` 搜索，按 `Esc` 关闭详情。SVG 版本适合打印或插入文档。

```mermaid
flowchart LR
  React[React + TypeScript] --> Storage[src/storage/*]
  Storage --> Tauri[Tauri invoke commands]
  Tauri --> Rust[src-tauri/src/*]
  Rust --> Files[Local Markdown Workspace]
  Storage --> Demo[Browser demo localStorage]
```

主要目录：

| 路径 | 说明 |
| --- | --- |
| `src/components/` | 页面组件、表单、台账、附件抽屉、设置页。 |
| `src/storage/` | 前端数据访问层，统一封装 Tauri 和浏览器演示模式。 |
| `src/domain.ts` | 模块、字段、记录和 AI 配置类型。 |
| `src-tauri/src/` | Rust/Tauri 命令、工作区读写、内存索引、回收站、凭据和模型请求。 |
| `src-tauri/icons/` | 应用图标，macOS 打包需要 `icon.icns`。 |
| `.github/workflows/build.yml` | macOS DMG 和 Windows EXE 自动打包流程。 |

## GitHub Actions 打包

在 macOS 本机运行 `npm run release:mac`，测试通过后生成本机架构的 DMG。使用 `npm run release:win` 或 `npm run release` 可通过 GitHub Actions 下载 Windows 或双平台安装包至 `release/`。云端脚本要求工作树干净，当前提交与远程分支一致。详见[打包指南](docs/打包指南.md)。

推送到 `main`、推送 `v*` 标签或手动触发 `Build Installers` 时，两端分别执行依赖安装、前端测试、Rust 测试和 Tauri 构建。仅当两个平台均成功上传产物时，版本标签才会触发 GitHub Release。

```mermaid
flowchart TB
  Trigger[push main / tag / workflow_dispatch] --> Matrix{Build Matrix}
  Matrix --> Mac[macos-latest<br/>aarch64-apple-darwin]
  Matrix --> Win[windows-latest<br/>x86_64-pc-windows-msvc]
  Mac --> DMG[Upload .dmg artifact]
  Win --> EXE[Upload NSIS .exe artifact]
  DMG --> Release{tag starts with v?}
  EXE --> Release
  Release -->|yes| GHRelease[Publish GitHub Release]
  Release -->|no| Artifacts[Actions Artifacts only]
```

## 数据与隐私边界

| 数据 | 默认位置 | 使用范围 |
| --- | --- | --- |
| 业务记录、笔记和附件 | 工作区 Markdown 和文件目录 | 默认本地读写 |
| 最近工作区 | 应用配置目录的 `state.json` 和 `localStorage` | 本机 |
| AI 服务、模型和提示词 | 应用配置目录的 `ai.json` | 按配置发起请求 |
| API Key | macOS 钥匙串或 Windows 凭据管理器 | 按服务和地址区分，测试连接及模型请求时用于认证 |
| AI 输入 | 本次操作选取的材料和上下文 | 确认后向指定服务发送，可能包含文件名、正文、字段定义、指令和对话历史 |

升级后，桌面版启动时会尝试迁移旧版 `ai.json` 和桌面端 `localStorage` 中的明文密钥。写入系统凭据库并回读验证成功后才清理旧密钥。遇到冲突或迁移失败时保留原配置并提示，不会改用明文密钥发起业务请求。

## 路线图

- 文书起草增强：在线模板市场、批量生成。
- 案件文件整理增强：批量预览、OCR 接入和更细的跨案件错放提示。
- 收件箱流程增强：更细的人工确认面板和 OCR 接入。
- 更细的重复记录检测和合并提示。
- 更多文档格式解析和 OCR 接入。
- 可选的 SQLite 索引缓存，支持更快搜索，但 Markdown 仍是事实来源。
- Windows 安装包签名和 macOS notarization。

## 许可

当前仓库用于个人和团队内部法律业务管理工具开发。正式开源许可如需发布，请在仓库中补充 `LICENSE` 文件。
