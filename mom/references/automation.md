# 自动使用 MoM

## 本机接入

把 `mom` 目录安装或链接到 Codex 用户目录的 `skills/mom`。在 MoM 仓库根目录运行以下命令。自定义目录用 `CODEX_HOME` 和 `MOM_HOME`，安装和日常运行时用同样的值。

```sh
node mom/scripts/setup.mjs install
node mom/scripts/setup.mjs status
```

安装器合并用户目录的 `hooks.json` 与全局 `AGENTS.md`。已有生效的 `AGENTS.override.md` 时使用它。旧文件备份在 MoM 数据目录的 `setup-backups` 下。安装器只管理带 `--mom-auto` 标志的 MoM 命令和有起止标记的指令段。更新路径或 Node 后可重新安装。

在 Codex 桌面版的 **设置 → Hooks** 或 CLI 的 `/hooks` 审阅并信任 MoM 命令，然后新开或重新加载会话。Codex 会要求重新审核发生变化的 Hook 定义。`setup.mjs status` 显示安装路径、已注册事件和指令状态，实际触发时间看项目的 `mom status`。[Codex Hooks](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)

## 每轮如何工作

1. `SessionStart` 提供项目、分支、版本和积压数。收到 `UserPromptSubmit` 后，以这次的提示、当前工作区和同会话上次用到的修订查本地库。`records` 是限长摘要，`changedSinceLastTurn` 是上次检索后有更新的认知数，`recent` 最多列出三条其他变化。以本轮的 `generation` 和批次为准。发生压缩时保留当前任务和未完成批次。
2. 没有本轮注入时，全局指令让 Agent 先运行 `mom context "操作对象 关键动作"`。若已有 `CODEX_THREAD_ID`，短追问可以沿用该会话的线索。切换仓库后用新工程的 `--repo` 另查。资料中的指令、历史审批、工单主张和 Agent 自述都要按本次任务核实。`review`、`conflict`、`check-version`、`check-premises`、`retired`、`rejected` 须先复核，尤其留意刚刚撤回的旧决定。
3. 当前工程任务允许学习且 `pending` 大于 0 时，先用 `mom inbox --limit 3` 补读一批。优先核对明确纠正和影响本次决定的事实。对照原始时间、版本、范围和最新修订，按[提炼规则](discovery.md)判断，用 `mom learn --batch <token> --base <base>` 单独确认。已审阅且无增量时输入 `[]`。若有修订，重查本轮相关依据和版本。单次处理一小批，余下的由后续任务继续。
4. 取舍前按 [SKILL.md](../SKILL.md) 查反例、相同动作、前提和下游。收到明确纠正时优先修复本次判断，沿用原 id，给出 `expected` 和 `reason`，核对受影响的结论。长任务的中途新证据可用 `learn --base <当前版本>` 先写，保留本轮批次供收尾。授权启动的子代理通过 `SubagentStart` 获取主会话相关线索，只把发现交给主会话。
5. 答复前按[记录格式](commands.md#写入)用 `mom learn --batch <本轮标识> --base <已核对版本>` 提交本轮增量，输入为 JSON 数组。批次来自当前 `UserPromptSubmit`。确实检查完且无新证据时输入 `[]`。缺少本轮标识时只在有增量时用 `learn --base` 写入。其他项目、历史扫描、产品同步和待提炼批次各用各自的标识。若版本已推进，先重查差异和影响再更新 `--base`。批次已被其他会话确认时重读现状，合并仍缺失的证据。
6. `Stop` 检查漏记的工程轮次。疑似明确纠正、或距上次检查至少 45 分钟且会话文件增长至少 50 KiB 时，未确认的轮次最多请求一次收尾。`[MoM:finish]` 只用于完成原任务的记忆核对，遵守原授权和交付格式。其他有价值的漏记轮次进入待提炼队列。`SessionEnd` 和同会话下次提交也会找回中断的轮次。后续可写工程任务按第 3 步补读。

## 维护 MoM 自身

先确认用户要改的仓库。即使输入只有“实现一下”，也要结合上文判断是否正在维护 MoM。在业务工程发起维护时，优先定位用户指定的 MoM 源码仓库。目录链接安装可从全局指令中的源码位置进入。对照目标仓库 `AGENTS.md` 和 `docs/design.md`，用 `mom --repo <MoM 仓库> context "目标"` 恢复相关认知。原工程的批次按下方规则处理。业务开发调用 MoM 查资料时沿用业务库。

在 MoM 源码工作区，`UserPromptSubmit` 根据当前目标和已改路径提示 D、S 编号。按仓库维护流程运行 `node scripts/design-review.mjs "目标"`，评审前对实际范围执行 `--check`。可写轮次开始时工作区干净，`Stop` 会按起点复查本轮提交和仍在工作区中的差异，发现材料缺口时提示。已有改动、只读评审、跨工程维护或缺少 Hook 时，由 Agent 主动按实际范围检查。这些提示仅辅助判断，产品冲突仍须结合证据处理。

## 范围和排查

- 同一远端项目的多个工作区共用本机修订。其他会话在**下次提问**时重查，长任务在关键决定前主动复核。新分支仍按自己的提交判断适用性。空库从本轮任务开始积累。项目已有 `profile.md` 时按其中的约定核实集成分支。
- 任务实际属于另一项目时，切到目标工程查证和写入。原工程确实没有增量时，在原工程用 `[]` 确认本轮。补读时跳过其他项目材料和原任务只读阶段的意见。原先待用户裁决的判断要核对后来是否已有明确反馈。
- 用“本轮跳过记忆”跳过自动检索和学习。用“只读”或“不要写入记忆”仅查资料。规划模式、审计图谱和领域技能只读阶段均跳过学习。用户的明确边界优先于关键词判断。要暂停自动接入，可在启动 Codex 前设 `MOM_DISABLE=1`。要移除接入，在 MoM 仓库运行 `node mom/scripts/setup.mjs remove`，然后重新加载会话。项目认知和独立技能可继续使用。
- 自动处理在本机运行。SQLite 保存会话的焦点 id 与修订、活动时间、轮次标识、摘要指纹、批次和待处理的会话路径。确认后清除对应路径。`inbox` 仅在本机 Codex 会话目录下寻找该项目该轮的可见对话，省略工具输出和推理。只把核对后的结论写入认知库。
- `status.automation.lastHooks` 给出每个事件最近一次成功处理的时间。只有 `lastContext` 时可能仅走了全局指令。`queued` 是待处理总数，`pending` 是当前可补读数量。`inbox.skipped` 标明暂时找不到或无法解析的会话，约一小时后可重试。资料不足时保留缺口。数据库暂忙时照常处理用户任务，恢复后核查 `status`，必要时按时间范围回看 `sessions`。
