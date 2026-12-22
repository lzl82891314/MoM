# 操作约定

在目标工程执行，以 `mom` 代指技能目录下的 `node --disable-warning=ExperimentalWarning scripts/mom.mjs`。命令返回 JSON，失败退出码为 1。`--repo` 可指定其他工作区。

## 查询

| 命令 | 用途 |
| --- | --- |
| `status` | 查看仓库、工作区、项目数据目录、profile 路径、generation、同步位置和 automation 中的待提炼数与最近 Hook 时间 |
| `context "目标和动作"` | 给出限长的本轮认知、适用性和上次检索以来的修订提示。在 Codex 线程内记住本轮线索，供短追问使用 |
| `context "我刚才在做什么"` · `recall "我刚才在测试什么" --limit 5` | 在 `activity.tasks` 中回看同项目近期轮次的用户消息和回报。按原始时间判断，查询边界见[自动接入](automation.md#回看近期任务)。带 `--at` 或 `--work` 的 `recall` 走认知检索 |
| `inbox --limit 3` | 补读本项目待提炼的轮次。按[自动接入](automation.md)使用返回的 token 和 base 确认这一批 |
| `list --kind problem --offset 0 --limit 30` | 查问题和已有工作标签。省略 kind 可查全部 |
| `recall "新功能或工单" --work "核对数量" --work "读取库存"` | 关键词找入口，按图展开并给出其他相同工作标签的候选。标签使用已有的动宾短语，可重复传入。`counterexamples` 补充匹配关键词或动作、尚未在路径中出现的反例 |
| `trace <id>` · `impact <id>` | 查前提或反查下游。`path` 是一条可达路径，`reverse` 表示逆向遍历，`changed` 表示关联目标已有新修订。`truncated` 时可提高 `--depth` 和 `--limit` 或从边界继续 |
| `revisions <id>` | 查看该结论的历史版本和修改理由 |
| `graph` | 在项目数据目录生成可直接打开的 `graph.html`，返回路径、收录版本、认知和关系总数 |
| `list / recall / trace / impact / graph` 加 `--at 2026-01-01T00:00:00Z` | 只读截至该收录时刻的修订。版本适用性仍按当前 checkout 计算。历史回放还需用当时的产品版本和当时可见的来源 |

`assessment` 的 `current` 只表示已记录的版本和前提检查可通过，仍要核对具体场景。`check-version`、`check-premises`、`review`、`conflict` 标明需要核实的地方。`rejected` 和 `retired` 保留历史，不作默认检索入口。推演时根据边的类型区分明确依赖、例外、冲突和假设。

## 图谱和审计

- 当前图谱涵盖本项目全部认知，每个 id 用一个节点表示，可查历次修订。`needs` 中每项前提和 `links` 中每条记录各画一条线，方向从记录方指向引用对象。关系的含义以标签为准。推断和候选用虚线。相同工作标签可从详情点击检索。
- 全景优先显示主要标题。滚轮放大查看卡片，拖动画布或节点，双击节点聚焦直接关联。按 `/` 搜索当前标题、ID、内容、标签或来源。主题取 id 第一个 `/` 之前的部分。筛选后显示匹配节点之间的关系，详情里的“关系”保留该节点的全部连接。
- “追溯依据”和“影响范围”按 CLI 的方向规则圈定可达节点，图上保留范围内的其他关系。“相关”只提供线索。多组前提在详情中按组展示，组内同时成立，组间任选其一。
- “审计清单”优先列出待核对项。橙色线表示引用对象已有新修订，点线查看当时引用的版本。某条依据改变时还要核对其他独立前提。未连接、已停用、已否定的认知可以单独筛选。用“复制纠正请求”把对应 id 和修订带回对话，补充具体反馈后再写入。
- 当前页含本地认知、原始来源定位和历史修订，离线打开。生成过 `graph.html` 的项目在 `learn` 或 `import` 写入新修订后自动刷新同一文件，已打开的页面需重新载入。项目共享文件使用最后一次生成时的分支和提交，切换工作区或更新 Git 后重新执行 `graph`。删除当前图谱可停止自动刷新。`--at` 单独生成带时间的静态文件。

## 写入

用 `learn --file <UTF-8 JSON 文件> --base <generation>`，也可从标准输入读取数组。临时材料放在用户自己的数据目录。读取后先按主题和作用范围查重，一次写入所有相互依赖的记录。下面是记录格式的示意。

```json
[
  {
    "id": "inventory/count-cost",
    "kind": "problem",
    "level": "reported",
    "state": "open",
    "title": "月末盘点等待时间长",
    "claim": "仓库人员反映月末盘点慢，耗时阶段待查。",
    "why": "新的调拨功能也要核对同一批库存。",
    "scope": "仓储 / 月末盘点",
    "source": "工单号、原始日期和可复查的位置",
    "work": ["读取库存", "核对数量"],
    "check": "区分读取、比对和展示耗时。"
  }
]
```

- 必填 `id kind level title claim why scope source`。id 可以包含字母、汉字、数字和 `._:/-`。同一主题有互不兼容的作用域时分配不同 id。来源保留证据类型、业务发生时间和可查位置。使用短摘要，单项文本最多 2000 字符。
- `kind` 可用 `principle policy workflow problem capability decision hypothesis case artifact preference lesson`。`level` 分别为开发者明确决定 `user`、直接证据 `observed`、转述 `reported`、推断 `inferred`。`state` 可用 `active open review rejected retired`。假设和推断默认 open。被否定的关联记 rejected 并保留否定条件。
- `work` 用数组列出业务动作，跨模块尽量复用同一词，如“读取库存”。首次提出联动用 `hypothesis` 或 `candidate` 关系，并用 `check` 写一个能证实或推翻的具体步骤。`since` 和 `until` 可限制生效及失效提交，使用完整 Git 对象 ID。
- `needs: [["a","b"],["c"]]` 代表 a 和 b 同时成立，或 c 独立成立。`links` 是 `[{"type":"consumes","to":"inventory/snapshot","why":"计算依赖这份快照"}]`。`depends derived consumes` 从使用方指向前提或产物，`provides produces supports` 从提供者指向能力、产物或被支持的判断。`candidate conflicts exception alternative constrains` 可双向调查。`related` 仅提供线索。前提修订自动检查覆盖 needs、depends 和 derived，其他边的变化由 Agent 沿路径核实。
- 新建默认期望版本为 0。修订时提交**完整替代记录**，新增 `expected` 填该项当前 rev，`reason` 写变化依据。保留仍有效的 work、needs、links 与范围。剔除查询结果里的 rev、basis、recorded、path、assessment 等派生字段。原 id 历史可查。一次纠正导致多个范围分裂时，把旧项改为 retired，分别建立结论并调整依赖。读图后写入带上 `--base`，发现并发修订就重读相关记录。
- `learn --batch <token>` 将所学结论和批次进度放在同一个事务。只有确实读完且无增量时才提交空数组。重试保持同一标识与相同内容。跳过的批次不确认，下一次可继续。

## 数据搬迁

`backup` 生成一致的 SQLite 快照，包含历史和进度。`export <新文件>` 导出本项目认知修订 JSONL，`import <文件>` 只接受同项目同格式的空库。导入后要重新确认材料覆盖范围。跨人分享先另行整理获准共享的概念，去掉个人和私有来源。回退前暂停写入并保留当前库及其 WAL，在独立目录打开快照核对后再切换。
