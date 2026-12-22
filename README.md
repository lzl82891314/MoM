# MoM · 工程记忆

MoM 是一个本地工程记忆 Skill。开发者描述目标，Agent 在确定方案前查找其他模块的类似工作、尚未解决的问题和历史取舍。即使没有公共接口或开发计划，也可以先发现值得一起考虑的环节。

## 架构

当前 Agent 根据任务选择查询，核对证据后写入本机项目库。认知、经验和运行证据共用一张关系图，每条引用都能追溯到当时的修订。

```mermaid
flowchart TB
    history("工程材料<br/>Git 变更与会话")
    recent("近期活动<br/>任务目标与进度")
    runtime("领域技能或助手<br/>操作步骤与结果")

    history --> agent
    recent --> agent
    runtime <--> agent
    agent("当前 Agent<br/>按任务选查资料<br/>核实并提炼记忆")
    agent -->|learn · 追加修订| memory

    subgraph memory["本机项目库 · SQLite"]
        direction LR
        knowledge("认知层<br/>原则与设计决策<br/>业务流程与约束<br/>问题与反例")
        experience("经验层<br/>流程 recipe<br/>能力 skill<br/>修复 fix")
        evidence("运行证据<br/>运行记录 run<br/>条件与实际结果<br/>反馈 feedback")
        knowledge <-->|依赖与约束| experience
        experience <-->|验证与反馈| evidence
    end

    memory --> lookup("工程上下文<br/>context · recall")
    memory --> paths("查依据与影响<br/>trace · impact")
    memory --> check("复核经验<br/>experience")
    memory --> audit("图谱与审计<br/>graph")

    style memory fill:transparent,stroke:#94a3b8
    classDef knowledgeStyle fill:#e9efff,stroke:#365ed6,color:#193882
    classDef experienceStyle fill:#e0f6ed,stroke:#087d5b,color:#08513f
    classDef evidenceStyle fill:#fff0de,stroke:#b7580b,color:#803908
    class knowledge knowledgeStyle
    class experience experienceStyle
    class evidence evidenceStyle
```

启用自动接入后，Hook 在提问时提供工程记忆摘要。Agent 可以用 `sync`、`sessions` 和 `inbox` 补读工程材料，用 `activity list` 和 `activity get` 回看近期任务。需要实际操作时，领域技能或产品内助手按本次授权执行，主会话核实结果并记录证据。

例如做库存调拨时，Agent 可以先从认知层查到盘点慢的历史问题，再从经验层找到核对库存快照的步骤，最后回看运行证据，确认耗时发生在读取、计算还是打印。下次复测时，Agent 会核对实际版本、环境和前提，判断哪些步骤可以复用。

## 安装

需要 Git 和支持 `node:sqlite`、Zstandard 的 Node.js，建议 22.19+ 或 24 LTS。标准库即可。在本机克隆本仓库，把其中的 `mom` 目录放入 Codex 的技能目录。也可建立目录链接，更新 Git 工作区后直接使用新版。

Windows PowerShell，当前目录为 MoM 仓库根目录。

```powershell
$skillsDir = Join-Path $env:USERPROFILE '.codex/skills'
New-Item -ItemType Directory -Path $skillsDir -Force
New-Item -ItemType Junction -Path (Join-Path $skillsDir 'mom') -Target (Resolve-Path './mom').Path
```

macOS 或 Linux，在仓库根目录执行。

```sh
mkdir -p ~/.codex/skills
ln -s "$PWD/mom" ~/.codex/skills/mom
```

若使用自定义 Codex 目录，选用对应的 skills 路径。已有同名技能时先确认来源。

## 让每个会话自动使用记忆

在 MoM 仓库根目录执行一次安装命令。

```sh
node mom/scripts/setup.mjs install
```

在桌面版 **设置 → Hooks** 或 CLI 的 `/hooks` 审阅并信任五个 MoM 事件。新开或重新加载本机的 Codex 会话，直接描述任务即可。全局指令也会引导缺少 Hook 上下文的 Agent 主动检索。[接入、暂停和排查](mom/references/automation.md)

例如在一个会话中说“帮我设计批量调拨”。另一个会话查到“月末盘点慢在核对库存”并写入证据后，第一个会话再说“继续”，就能查到相关变化，评估两边能否一起改进。新项目从空库起步。明确纠正优先处理，中断的轮次交给后续任务补读。

问“我刚才在测试什么，符合之前的要求吗”时，Agent 可以用 `mom activity list --since 3h` 找同项目的近期任务，用 `mom activity get --turn <ID>` 读当轮要求和回报，再用 `mom recall` 查原有约定。即使原话只描述了操作步骤，另一会话也能在任务结束前找到它。[回看近期任务](mom/references/automation.md#回看近期任务)

`node mom/scripts/setup.mjs status` 查看注册情况。`node mom/scripts/setup.mjs remove` 移除自动接入。单轮可说“跳过记忆”。要查看或管理记忆，仍可直接使用 `$mom`。

- `$mom 回顾本项目最近两个月的 Codex 会话，提取我反复纠正的决定，说明覆盖范围。`
- `$mom 查看集成分支上的变化，整理哪些新限制会影响正在做的功能。`
- `$mom 如果改掉资源身份规则，会影响哪些消费者？画出依据。`
- `$mom 打开本项目的记忆图谱，我想审计引用了旧版本的认知。`

## 从实际运行中积累经验

可以直接说“复测盘点前，查一下当前版本上次怎么验证的”。原任务允许操作时，由领域技能或产品内的 Agent 执行。主会话核对实际产物、环境、预期、结果和证据位置，写入一次运行。以后查同一操作时，可以看到流程、执行能力、修复办法及各自的运行依据。

同一套步骤在单机上两次通过，换到集群时仍需核对。集群实机失败后，MoM 会列出待查现象。用 `mom experience "盘点"` 查看经验及反例，用 `mom trace <id>` 回到原始记录。`mom` 代表已安装的 `node --disable-warning=ExperimentalWarning <技能目录>/scripts/mom.mjs`。

新项目直接支持运行记录。旧项目的 `mom status` 显示 `format: 1` 时，在目标工程执行一次 `mom upgrade`，保存返回的备份路径。各项目独立启用。[运行记录与经验](mom/references/experience.md) · [升级与回退](docs/design.md#更新与恢复)

## 记忆图谱

在目标工程执行下面的命令，浏览器打开返回的 `path` 即可查看。页面内含本项目的认知和修订资料，使用本地文件离线渲染。

```powershell
node --disable-warning=ExperimentalWarning "$env:USERPROFILE/.codex/skills/mom/scripts/mom.mjs" graph
```

关系图谱和审计清单都可以按层查看。**认知层**用蓝色，**经验层**用绿色，**运行证据**用橙色。选择一条经验，右侧的“跨层关联”会列出它直接关联的设计决定、运行和反馈。点击关联可核对两端的修订。双击节点可把相关记忆一起放到图上。

滚轮放大查看卡片。右侧可追溯前提、查看下游影响或展开旧修订。切到“审计清单”可以筛选待核对、冲突、引用已更新和未连接的记忆。需要纠正时，复制纠正请求回到 Codex 补充反馈。

首次生成后，新增或修订记忆会更新同一份 `graph.html`，刷新浏览器即可查看。追加 `--at 2026-01-01T00:00:00Z` 可单独回看指定收录时间的图谱。判定版本适用性时采用生成页面的工作区提交。[图谱操作与审计](mom/references/commands.md#图谱和审计)

## 工作方式

- Skill 指导当前 Agent 阅读证据、提出可证伪的联动假设、回应纠正、记录决定。命令行工具负责项目路由、批次、检索、图遍历、版本和事务。它由任务触发，使用本地可见的 Git 引用。
- `sessions` 读取当前仓库对应的 Codex 用户会话事件，支持普通、归档和 Zstandard 压缩文件。`sessions --projects` 可按时间窗列出所有匹配的项目，再逐个回看。`sync` 给出指定提交的文件清单和后续变化。两者均由 Agent 完成语义判断后确认批次。扫描计数只说明找到多少材料。
- 个人数据默认保存在 `~/.mom/projects/<项目标识>/memory.sqlite`。可通过 `MOM_HOME` 指定工程外的数据目录。相同远端仓库的工作区共享认知。未配置远端时按本地工作区区分。`status` 返回目录和实际版本。
- 领域技能可以声明哪些阶段只读、何时核对结果和记录证据。多个技能参与同一任务时共用本轮批次。在项目数据目录创建可选的 `profile.md`，列出集成分支、领域名词和工作约定。个人配置与记忆保存在本机。

## 维护 MoM 自身

在 MoM 仓库直接描述要做的改动。Agent 先按任务查历史决定和反例，方案定下后按 Git 差异复核。即使没有原会话、个人数据库或 Codex，仍可在仓库根目录使用以下命令。

```sh
node scripts/design-review.mjs "优化检索"
node scripts/design-review.mjs --check --staged
```

例如检索优化会带出 D6 和场景 S1、S2。评审时要确认能在共用方案出现之前找到工作交集，也能在反例出现时排除错误联想。审查表与改动一起提交，决定包含选择理由和重议条件。[维护步骤](AGENTS.md) · [审查记录](docs/reviews/0.5.0-design-review.md)

[操作与数据格式](mom/references/commands.md) · [历史与源码提炼](mom/references/discovery.md) · [接入其他技能](mom/references/workflows.md) · [设计与演进](docs/design.md) · [MIT 许可](LICENSE)
