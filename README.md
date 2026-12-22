# MoM · 工程记忆

MoM 是一个本地工程记忆 Skill。开发者描述目标，Agent 在确定方案前查找其他模块的类似工作、尚未解决的问题和历史取舍。即使没有公共接口或开发计划，也可以先发现值得一起考虑的环节。

例如做库存调拨时，另一项月末盘点功能碰巧很慢。两边都要核对库存。值得先查它们对库存快照的要求、读取和计算各花多久。如果盘点慢在打印，两个功能共用读取层就未必能改善盘点速度。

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

滚轮放大查看卡片，双击认知查看直接关联，点击箭头查看关系的理由。右侧可追溯前提、查看下游影响或展开旧修订。切到“审计清单”可以筛选待核对、冲突、引用已更新和未连接的认知。需要纠正时，复制纠正请求回到 Codex 补充反馈。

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
