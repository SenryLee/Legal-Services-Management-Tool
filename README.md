# 法律人业务管理系统

![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=111)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Local First](https://img.shields.io/badge/Local--First-Markdown-1f1d19?style=for-the-badge)
[![License](https://img.shields.io/badge/License-PolyForm%20NC%201.0.0-E05780?style=for-the-badge)](LICENSE)
![Desktop](https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows-7A5C37?style=for-the-badge)

面向律师、法务和小型法律服务团队的桌面业务管理系统。选择一个本地文件夹作为工作区，即可管理项目、客户、合同、案件、开票和日程，无需部署服务器或数据库。

业务记录以 Markdown 为准：结构化字段写入 YAML frontmatter，办案过程写在正文。Rust 负责工作区读写和检索，React 负责交互，可选的 AI 服务用于辅助整理材料和起草文书。

[下载最新安装包](https://github.com/SenryLee/Legal-Services-Management-Tool/releases/latest) · [设置定时任务](#工作台定时任务) · [配置模型](#ai-能力总览)

**v0.7.0** 增加 31 项可勾选的民商事诉讼技能、独立的文书模板分组和多文件夹管理。工作台和项目助手能按任务查找模板。快速决策可复用主模型、单独配置或仅用本地规则。详见[使用与验证说明](docs/技能与模板库.md)。

**v0.6.0** 新增工作台定时任务。可以每天检查案件期限、每周五生成项目进展周报，或定期核对应收款和开票情况。模型配置集中在顶部钥匙图标，填表、起草文书或编辑任务时也能直接配置，保留当前输入。

[打包指南](docs/打包指南.md) · [技能与模板库说明](docs/技能与模板库.md)

## 目录

- [产品亮点](#产品亮点)
- [界面一览](#界面一览)
- [界面预览](#界面预览)
- [核心概念](#核心概念)
- [功能总览](#功能总览)
- [主要模块](#主要模块)
- [工作区结构](#工作区结构)
- [典型使用流程](#典型使用流程)
- [工作台定时任务](#工作台定时任务)
- [AI 能力总览](#ai-能力总览)
- [使用技巧](#使用技巧)
- [安装与运行](#安装与运行)
- [从源码开发](#从源码开发)
- [GitHub Actions 打包](#github-actions-打包)
- [数据与隐私边界](#数据与隐私边界)
- [路线图](#路线图)
- [许可](#许可)

## 产品亮点

| 能力 | 说明 |
| --- | --- |
| 本地优先 | 业务资料保存在你自己选定的文件夹，基础功能无需配置 AI，也无需联网。 |
| Markdown 主数据 | 每条记录都是独立 Markdown，字段进 YAML frontmatter，叙述进正文；Obsidian、VS Code、Git 都能直接接手。 |
| 项目即文件夹 | 诉讼和非诉事项就是一个文件夹：侧栏项目树直达，卷宗、档案、助手在项目页三栏铺开；登记工作区外的既有文件夹时文件留在原地，只记住位置。 |
| 自动建档 | 文件夹里没有 `index.md` 时按档案模板自动生成，可编辑模板、可一键撤销；新建诉讼项目自带完整卷宗骨架。 |
| 对话框式工作台 | 首页一句指令 + 技能标签，直接让助手更新台账、总结案情、准备清单。 |
| 定时任务 | 按工作区或项目设置检查范围，先试运行，再启用。执行记录保留计划时间、实际时间、结果和来源。 |
| 技能库 | 每个技能是一份 `.legalbiz/skills/<名称>/SKILL.md` 说明书，可新建、导入、编辑、停用；助手按需加载。 |
| 提案式 AI 写入 | 助手改台账一律先出「修改提案」卡片，你逐条核对、点「确认写入」后才落盘，并附撤销凭证。 |
| 单事项 + 月快照 | 单条记录是事实来源，月度台账只是从事实来源生成的快照，随时可导出 MD 和 CSV。 |
| 固定业务模块 | 客户、利冲、服务合同、诉讼、非诉、开票、日历七大模块覆盖常见法律业务，字段可自定义。 |
| 本地利冲辅助 | 基于现有客户、历史事项和相对方字段做本地匹配，在项目页和利冲检查中提示风险。 |
| 智能收件箱 | 材料导入后可手动建档，也可逐份确认后用 AI 抽取字段，在本地匹配已有记录。 |
| 案件文件整理 | 诉讼项目可扫描文件夹生成整理建议，勾选确认后再移动、重命名和写入整理日志。 |
| 文书起草 | 用业务记录填充 DOCX 模板，或通过 AI 识别变量、自由起草。 |
| 附件与笔记 | 每条记录有独立附件目录；随手笔记按年归档，项目下的笔记随项目文件夹走。 |
| 回收站 | 桌面版删除记录先进回收站，可连附件一起恢复。 |
| 跨平台安装包 | 支持 macOS `.dmg`，GitHub Actions 可构建 Windows NSIS `*.exe` 安装包。 |

## 界面一览

```mermaid
flowchart LR
  subgraph Sidebar[侧栏]
    Brand[工作区切换]
    Home1[工作台]
    Tree[项目树<br/>诉讼 / 非诉 / 已结案<br/>期限角标 · 工作区外标记]
    Tools[工具<br/>收件箱 / 随手笔记 / 文书起草]
    Foot[台账 / 日程 / 技能 / 设置]
  end
  subgraph Main[主区域]
    Composer[工作台<br/>指令框 + 技能标签<br/>定时任务 / 近期日程 / 最近打开]
    Project[项目页三栏<br/>卷宗 / 档案 / 助手]
    Ledger[台账<br/>六类记录 · 筛选 · 导出]
    Agenda[日程<br/>近期与逾期清单 + 月历]
  end
  Sidebar --> Main
```

- **工作台**：顶部是对话框——选择范围（整个工作区或某个项目）、点技能标签、说一句要办的事；下方是近期日程、最近打开和常用操作。
- **项目树**：按诉讼 / 非诉 / 已结案分组，带期限角标（逾期、临近），工作区外的项目有专属标记；末行「添加项目文件夹」。
- **项目页**：左栏卷宗文件树（可透传到系统文件管理器）、中栏档案表单 + 办案记录 + 利冲分析、右栏助手（对话 / 文稿两个标签）。窗口较窄时助手收成可开关的抽屉。
- **台账**：诉讼、非诉、客户、利冲、合同、开票六个标签，筛选、搜索、分页、CSV 与月度台账导出齐全；日程页提供近期和逾期清单，也可在月历中按日查看已完成事项。

## 界面预览

工作台、定时任务和日程取自 v0.6.0 浏览器演示，AI 配置使用模拟桌面接口，其余截图来自 v0.5.0 示例工作区。

**工作台 — 一句指令 + 技能标签开工**

![工作台](docs/images/01-workbench.png)

**指令会话 — 助手先给「修改提案」，确认后才写入**

![指令会话](docs/images/02-assistant-proposal.png)

**项目页三栏 — 卷宗 / 档案 / 助手**

![项目页](docs/images/07-project-page.png)

**台账 — 六类业务记录统一管理**

![台账](docs/images/03-ledger.png)

**日程 — 近期与逾期清单 + 月历**

![日程](docs/images/04-agenda.png)

**技能 — 5 项通用技能和 31 项民商事诉讼技能，截图为早期版本**

![技能](docs/images/05-skills.png)

**设置 · 项目文件夹 — 链接管理、自动建档与档案模板**

![设置 · 项目文件夹](docs/images/06-settings-projects.png)

## 核心概念

### 记录 = Markdown

每条业务记录对应一个 Markdown 文件，诉讼和非诉项目使用目录中的 `index.md`：YAML frontmatter 存结构化字段，正文存办案记录。台账、统计、CSV 全部从这些文件汇总，没有第二个数据库。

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

### 项目 = 文件夹

诉讼和非诉事项以文件夹为单位。新建项目默认放在 `matters/诉讼/<名称>/`、`matters/非诉/<名称>/`，新建诉讼项目会生成 `01案件总表` 到 `07归档区` 的卷宗骨架；项目下的 `notes/`、`drafts/`、`attachments/`、`events/` 随文件夹走。

工作区外的文件夹也能登记为项目：文件留在原地，位置记在 `.legalbiz/projects.json`，记录路径统一写成 `@<链接号>/index.md`。换电脑或移动文件夹后，在「设置 → 项目文件夹」里重新定位即可；解除链接不动任何文件。

### 删除的语义

- 工作区内的项目：整个文件夹移入回收站，可从设置里恢复。
- 工作区外的项目：只解除链接，文件原样保留。

### 技能 = SKILL.md

技能是给助手看的说明书，放在 `.legalbiz/skills/<名称>/SKILL.md`。内置五个：更新台账、案情摘要、起草律师函、庭前准备清单，以及一份完整的示范技能「微信聊天分析」（整理聊天文字导出：逐字摘录、支持与相反材料分栏、时间轴，先提案再落档）。内置技能可改可关，也可以新建或从本地导入自己的 SKILL.md。

### 助手 = 提案 → 确认 → 写入

会话状态在本地 Rust 侧，工具清单和系统提示由后端组装。助手可以读工作区文件、检索台账、读取项目档案，但改任何记录都必须先出「修改提案」：卡片上逐条列出字段旧值 → 新值和理由，你点「确认写入」才落盘，并可撤销。

## 功能总览

```mermaid
flowchart TB
  Product((法律人业务管理系统))
  Product --> Workspace[工作区]
  Product --> Projects[项目文件夹]
  Product --> Modules[台账模块]
  Product --> Data[数据能力]
  Product --> Assistant[智能辅助]
  Product --> Delivery[交付]

  Workspace --> WorkspaceA[新建本地工作区]
  Workspace --> WorkspaceB[打开最近工作区]
  Workspace --> WorkspaceC[重读 Markdown]
  Workspace --> WorkspaceD[多工作区切换]

  Projects --> ProjectsA[登记工作区外文件夹]
  Projects --> ProjectsB[新建项目带卷宗骨架]
  Projects --> ProjectsC[自动建档可撤销]
  Projects --> ProjectsD[重新定位 / 解除链接]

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
  Data --> DataG[项目文件夹登记表]
  Data --> DataH[技能 SKILL.md]

  Assistant --> AssistantA[AI 字段抽取]
  Assistant --> AssistantB[本地规则抽取]
  Assistant --> AssistantC[关系字段复用]
  Assistant --> AssistantD[本地利冲分析]
  Assistant --> AssistantE[新建/关联建议]
  Assistant --> AssistantF[会话式助手提案写入]
  Assistant --> AssistantG[定时任务 · 本地检查 / AI 报告]
  Assistant --> AssistantH[统一模型配置]

  Delivery --> DeliveryA[macOS DMG]
  Delivery --> DeliveryB[Windows EXE]
  Delivery --> DeliveryC[GitHub Actions]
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

诉讼和非诉记录在项目页打开。客户、利冲、合同和开票记录在台账中编辑。手工日程可在日程页新建、修改和删除，自动日程的日期在来源项目中调整。开庭取消、延期或已开庭时保留原日期，停止对应提醒。

## 工作区结构

迁移或备份时请复制整个工作区，包含隐藏目录 `.legalbiz/`。部分目录在首次使用时创建。

```text
法律业务工作区/
  .legalbiz/
    config.json
    automations/
      tasks/<任务编号>.json
      runs/<任务编号>/<执行编号>.md
    record-sequences.json
    projects.json
    skills/
      更新台账/SKILL.md
      微信聊天分析/SKILL.md
    templates/
      docx/
      index.md
    undo/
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
    诉讼/
      岚山科技 v. 北辰贸易 服务合同纠纷/
        index.md
        01案件总表/
        03案件材料/
        notes/
        drafts/
        attachments/
        events/
    非诉/
      股权激励协议审查/
        index.md
        notes/
        drafts/
        attachments/
        events/
    2026/
      LIT-2026-0001/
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

说明：

- `matters/诉讼/<名称>/`、`matters/非诉/<名称>/` 是项目的标准位置；旧的 `matters/<年份>/<编号>/` 结构照常可用。
- `projects.json` 登记工作区外项目的位置，记录路径用 `@<链接号>/index.md` 引用。
- `templates/index.md` 是新建项目 `index.md` 的正文模板（`{{title}}` 会替换成项目名），可在「设置 → 项目文件夹」里编辑和恢复默认。
- `undo/` 存放添加项目、自动建档和助手写入等操作的撤销凭证；`skills/` 是技能库。
- 关联诉讼或非诉事项的笔记和模板草稿保存在对应事项目录下，跨年仍沿用该目录。工作区外的项目文件夹和自定义模板目录需另行备份。AI 密钥随系统账户保存，换机时需重新配置。

## 典型使用流程

### 1. 第一次打开

1. 点击「新建工作区」或「打开工作区」，选择本地文件夹。
2. 试用时可选择「使用示例数据体验」。桌面版会写入示例记录，建议选择空文件夹。
3. 之后可从侧边栏底部切换工作区或查看「最近打开」。

### 2. 添加项目文件夹

1. 侧边栏项目树末行点击「添加项目文件夹」。
2. 选择本地已有文件夹，或新建文件夹（新建诉讼项目会生成卷宗骨架）。
3. 选择已有文件夹时，应用会先检查：已有完整档案的只登记、有 `index.md` 但字段不全的补齐编号和类型、空文件夹或子文件夹按你的选择处理。
4. 工作区外的文件夹留在原地，只登记位置；文件夹里没有 `index.md` 时按档案模板自动建档，完成后可一键撤销。
5. 打开或重读工作区时，`matters/诉讼`、`matters/非诉` 和配置里的分类文件夹也会自动补建档案（可在设置里关闭）。

### 3. 在项目页工作

1. 从项目树或台账打开项目，进入三栏视图。
2. 左栏卷宗：浏览项目文件，点击可透传到系统文件管理器；诉讼项目可打开「整理卷宗」扫描并整理材料。
3. 中栏档案：字段表单 + 办案记录正文 + 利冲分析，保存带版本校验；附件抽屉管理附件目录。
4. 右栏助手：「对话」标签向助手交代事项，「文稿」标签直达文书起草并自动带上项目信息。

### 4. 一句指令开工

1. 回到工作台，在指令框选好范围（整个工作区或某个项目），点技能标签。
2. 说一句要办的事，例如「把今天的沟通记一下」「准备岚山案的庭前清单」。
3. 核对接收地址和发送范围。助手请求读取资料时，选择允许读取的项目。收到多条修改提案时，逐项核对编号、字段变化和正文增量，只勾选同意写入的提案，也可以「全部拒绝」。
4. 写入结果旁可点「撤销本次写入」。后续有人修改了相关档案时，系统会阻止直接覆盖。写入后遇到模型请求失败，点「仅重试模型回复」即可。

### 5. 新建其他记录

1. 点击「快速新建」并选择业务模块，或在台账页新建。
2. 填写字段，在「正文」里补充沟通纪要或办理思路。
3. 点击「保存记录」。误删后可在桌面版「设置 → 回收站」恢复。

### 6. 导出台账

- 月度台账：选择月份，点击「导出 → 月度台账 MD」，写入 `ledgers/{year}/{yyyy-mm}-{module}.md`，不受筛选影响。
- 当前结果：筛选后点击「导出 → 当前结果 CSV」，带 UTF-8 BOM，可用 Excel 打开。

## 工作台定时任务

**第一次试用可以从「案件期限检查」开始，不需要 API Key。** 在工作台点击「定时执行」，选择模板和检查范围，设置每天的执行时间与检查天数，先点「试运行」核对期限和来源，再点「创建并启用」。

| 需求 | 选择方式 |
| --- | --- |
| 查看今日安排、即将到期和逾期事项 | 每日工作简报 |
| 检查案件关键期限或准备开庭 | 案件期限检查、庭前准备清单 |
| 根据有日期和依据的记录整理本周进展 | 项目进展周报，使用 AI |
| 按合同核对金额、累计已收、余额和开票情况 | 应收款与开票检查 |
| 按自己的格式汇总指定项目 | 自定义任务，使用 AI |

![设置每周五的项目进展周报](docs/images/08-schedule.png)

- **计划**　支持单次、每小时、每天、每周、每月，以及每隔数小时或数天。保存前检查下次执行时间。
- **授权**　本地规则按固定逻辑运行。AI 智能润色、单次执行和周期执行分别确认。启用周期 AI 任务后，应用按授权范围反复读取并发送资料，直至撤销。可先「保存待授权」。后台只生成报告，不直接修改台账或对外发信。
- **运行条件**　桌面应用可以最小化，请保持电脑唤醒、应用运行并打开对应工作区。退出、休眠或切换工作区期间错过多期，恢复后最多补跑最近一期。浏览器只模拟操作。
- **查看结果**　在工作台的定时任务区点击「查看全部」，查看执行记录和来源，或暂停、恢复任务。试运行不会增加正式执行历史。

## AI 能力总览

桌面版点击顶部钥匙图标，或打开「设置 → AI 配置」。默认使用 DeepSeek 的 `deepseek-flash`，填入对应的 API Key，点击「测试并保存」。自定义服务还需填写接口地址和模型名称。测试仅发送固定文字，成功后保存连接。仅保存会跳过测试。

![统一 AI 配置窗口](docs/images/09-ai-settings.png)

各工作区共用主模型连接。快速决策可另选独立服务，包括 OpenCode Go 的 System One 决策接口。业务页面弹出配置窗口时，原表单会保留，保存后可继续操作。定时任务需另行授权。连接测试只验证普通对话，工具调用还取决于所选模型和网关的支持。

| 场景 | 说明 |
| --- | --- |
| 定时任务 | 可润色任务指令，按授权范围生成报告。周期任务无需每次重新确认。 |
| 会话式助手 | 工作台指令框和项目页助手。技能来自 `.legalbiz/skills/<名称>/SKILL.md`（内置更新台账、案情摘要、起草律师函、庭前准备清单、微信聊天分析，可改可关）；助手可以读文件、检索台账、读取项目档案，改台账一律先出「修改提案」，确认后写入并附撤销凭证。 |
| 智能收件箱 | 分析文档类型、抽取业务字段。 |
| AI 辅助填表 | 粘贴文本或上传文件，让 AI 生成字段草稿。 |
| 文书起草 | 识别模板变量、提取变量值或根据描述起草文书。 |

### AI 填表与文件解析

每个新建或修改表单都可以配合「AI 助手 · 解析后填充表单」使用。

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
2. 可直接「手动建档」，或点击「AI 分析」「批量分析」。每份材料单独确认，解析失败时不会发送给模型。
3. 核对字段后建档，或关联到本地匹配的记录。确认后副本归入附件目录。
4. 暂时不处理的材料可以跳过，之后在「已跳过」中点击「恢复待处理」。恢复不会自动调用 AI。

### 文书起草

- 模板起草可导入含 `{变量}` 的 DOCX，或用「AI 转模板」识别变量。手动填写、从业务记录填充或用 AI 提取变量值。点击「生成文书」后，桌面版保存草稿并支持另行导出 Word。
- 自由起草时，输入需求并根据追问补充事实，核对初稿后导出。自定义导出模板需包含 `{draft_body}`。

模板默认存放在 `.legalbiz/templates/docx/`，可在「设置 → 通用」中打开该目录。

### 诉讼案件文件整理

项目页或诉讼台账的「整理卷宗」适合处理已经放进案件文件夹里的材料：

1. 点击「扫描案件目录」，系统会比对上次扫描结果，找出新增或变更文件。
2. 勾选需要整理的文件，可选择「初筛生成方案」或「深入分析后生成方案」。
3. 系统使用本地规则生成建议。扫描和生成方案会写入扫描状态与整理建议。
4. 核对并勾选操作，点击「执行已确认操作」后才会移动或重命名材料。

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

在「设置 → 业务字段」里可以调整各模块字段：

- 是否进入台账。
- 是否作为筛选字段。
- 是否新增自定义字段。

建议把「真正需要横向比较」的字段放入台账，例如状态、负责人、日期、金额；把较长的说明放进 Markdown 正文。

### 项目文件夹设置

「设置 → 项目文件夹」集中管理：

- 自动建档开关。
- 已登记的工作区外项目：重新定位（文件夹移动后）、解除链接。
- 档案模板：编辑 `index.md` 模板或恢复默认。

### 关系字段

客户、合同、事项字段支持从已有记录中复用信息。常见用法：

- 开票记录选择服务合同后，自动带出客户、金额和合同标题。
- 诉讼或非诉事项选择客户后，利冲区域会基于历史客户、相对方和关联方提示风险。
- 台账中的关联字段可跳转到对应记录。

删除服务合同前，需要先核对并解除或更换关联开票记录的合同。利冲分析显示匹配原文、状态和匹配强度，同名或历史关系由经办人核查并单独记录结论。

### 外部编辑

因为数据是 Markdown，你可以：

- 用 Obsidian 查看和补充正文。
- 用 VS Code 批量搜索。
- 用 Git 做版本管理。
- 用系统 Finder 管理附件。

回到桌面应用时会自动检查业务记录的变化。若未看到更新，点击顶部「重读 Markdown」可完整重建内存索引。

## 安装与运行

### 下载发行版

前往 [GitHub Releases](https://github.com/SenryLee/Legal-Services-Management-Tool/releases/latest)，在 Assets 中选择对应安装包。

- macOS Apple Silicon：下载 `.dmg`，打开后拖入「应用程序」。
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
| `src/features/` | 按业务域组织的页面与功能模块（工作台、收件箱、台账、起草、项目、笔记、日程、定时任务、技能、模板、设置）。 |
| `src/components/` | 通用可复用 UI 组件（侧边栏、表单、附件抽屉、利冲分析、Markdown 编辑器等）。 |
| `src/styles/` | 全局样式表与设计变量。 |
| `src/storage/` | 前端数据访问层，统一封装 Tauri 和浏览器演示模式。 |
| `src/domain.ts` | 模块、字段、记录和 AI 配置类型。 |
| `src-tauri/src/` | Rust/Tauri 命令、工作区读写、内存索引、项目登记表、技能库、助手会话、回收站、凭据和模型请求。 |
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
| 定时任务及执行报告 | 工作区 `.legalbiz/automations/` | 报告可能含业务摘要和来源编号，请按业务资料保管 |
| 项目文件夹登记表与撤销凭证 | 工作区 `.legalbiz/` | 本地 |
| 技能（SKILL.md） | 工作区 `.legalbiz/skills/` | 拼入助手提示词，随工作区复制 |
| 最近工作区 | 应用配置目录的 `state.json` 和 `localStorage` | 本机 |
| AI 服务、模型和提示词 | 应用配置目录的 `ai.json` | 按配置发起请求 |
| API Key | macOS 钥匙串或 Windows 凭据管理器 | 按服务和地址区分，测试连接及模型请求时用于认证 |
| AI 输入 | 本次操作选取的材料和上下文 | 确认后向指定服务发送，可能包含文件名、正文、字段定义、指令和对话历史 |

升级后，桌面版启动时会尝试迁移旧版 `ai.json` 和桌面端 `localStorage` 中的明文密钥。写入系统凭据库并回读验证成功后才清理旧密钥。遇到冲突或迁移失败时保留原配置并提示，不会改用明文密钥发起业务请求。

## 路线图

- 文书起草增强：在线模板市场、批量生成。
- 案件文件整理增强：批量预览、OCR 接入和更细的跨案件错放提示。
- 收件箱流程增强：更细的人工确认面板和 OCR 接入。
- 技能生态：多文件技能包、技能分享。
- 更细的重复记录检测和合并提示。
- 更多文档格式解析和 OCR 接入。
- 可选的 SQLite 索引缓存，支持更快搜索，但 Markdown 仍是事实来源。
- Windows 安装包签名和 macOS notarization。

## 许可

本项目采用 [PolyForm Noncommercial License 1.0.0](LICENSE) 授权：

- **个人与非商业用途**：可自由使用、学习、修改和分发，不限用途（个人事务、研究、教学、公益组织等）。
- **商业用途**：包括律师事务所在内的任何商业使用，需事先取得作者许可。联系作者：[GitHub @SenryLee](https://github.com/SenryLee)。

仓库中随附的第三方组件保留其各自的许可证（如 `src/frisket/`）。
