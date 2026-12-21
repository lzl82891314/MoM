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

若使用自定义 Codex 目录，选用对应的 skills 路径。已有同名技能时先确认来源。打开新会话，在目标工程中直接提问。

- `$mom 设计批量调拨前，先找出哪些其他功能在做类似的工作。`
- `$mom 回顾本项目最近两个月的 Codex 会话，提取我反复纠正的决定，说明覆盖范围。`
- `$mom 查看集成分支上的变化，整理哪些新限制会影响正在做的功能。`
- `$mom 如果改掉资源身份规则，会影响哪些消费者？画出依据。`
- `$mom 打开本项目的记忆图谱，我想审计引用了旧版本的认知。`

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
- 对现有技能，在其任务入口加入一段约定即可联动。例如“确定工作区后读取同级 mom/SKILL.md，在判断前恢复上下文，阶段结束时按本技能授权记录事实与纠正”。在项目数据目录创建可选的 `profile.md`，列出集成分支、领域名词和工作约定。个人配置与记忆无需提交到本仓库。

[操作与数据格式](mom/references/commands.md) · [历史与源码提炼](mom/references/discovery.md) · [接入其他技能](mom/references/workflows.md) · [设计与演进](docs/design.md) · [MIT 许可](LICENSE)
