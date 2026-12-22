# 运行记录与经验

同一操作在一个版本上通过，换了产物、账号角色或部署方式就可能失败。先记下这一回发生了什么，再提炼可复用的步骤。MoM 由主会话接收结果，领域技能或产品内 Agent 掌握实际执行入口和权限。[交接示例](workflows.md#产品内-agent-代为执行)

## 执行前查经验

1. 在目标工程用 `mom experience "盘点刷新"` 查目标、现象或经验 id。`unlinkedPasses` 列出尚未关联经验的实机通过，可用 `mom trace <运行id>` 复查后提炼。可用 `--kind recipe` 查操作流程、`--kind skill` 查执行能力、`--kind fix` 查修复经验。`mom recall` 另查产品决定、未解问题和反例。
2. 核对实际加载的版本、执行入口、环境和前提。用 `mom experience "盘点刷新" --file 条件.json` 传入下面这样的对象。也可用 `--file -` 从标准输入传入。文件放在项目数据目录。条件未知时先省略 `--file`，从运行入口补证。
3. 看 `assessment`、`check` 和 `experience.conditions`。复用时记下选中的 `id` 和 `rev`。按本次授权安排操作，原样保留当次预期。原执行者只需回传结果，主会话负责查证、去重和写入。

```json
{
  "executor": "产品内助手/CDP",
  "target": { "productVersion": "3.2.1+84" },
  "environment": { "部署": "单机", "角色": "仓管员" },
  "preconditions": ["已打开当日盘点单"]
}
```

`target` 填实际产物的可定位版本。能查到构建分支或提交时加 `branch`、完整 `commit`，工作区 HEAD 只用于普通 Git 前提。`environment` 用非空对象，最多 24 个字段，值为短文本或短文本数组。用环境别名和角色，去掉账号、凭据、客户数据、完整日志和会话内容。`preconditions` 无额外前提时填 `[]`。运行相关的短文本每项最多 500 字符，数组最多 32 项。

## 收到运行回报

先核对当次页面、返回值或产物。以原执行编号生成稳定 id，在复测、评审和规格中共用。同次运行的 `source` 与 `artifacts` 始终使用原始定位。只保存简短事实和证据位置。新运行用新 id，对当次事实的纠正用原 id 追加修订。首次使用旧库时看[数据搬迁](commands.md#数据搬迁)。

用 `mom learn --base <已核对的 generation> --file 记录.json` 保存数组。有本轮批次时加 `--batch <token>`，同批可写多条相互引用的记录。以下示例把首次实机运行和从中提炼的步骤一起收录。

```json
[
  {
    "id": "run/count-81",
    "kind": "run",
    "level": "observed",
    "source": "盘点回报 81",
    "work": ["核对数量"],
    "run": {
      "at": "2026-01-05T14:28:00+08:00",
      "executor": "产品内助手/CDP",
      "mode": "live",
      "target": { "productVersion": "3.2.1+84" },
      "environment": { "部署": "单机", "角色": "仓管员" },
      "preconditions": ["已打开当日盘点单"],
      "intent": "盘点刷新后核对数量",
      "steps": ["读取库存快照", "刷新盘点单", "比对数量"],
      "expected": ["盘点数与快照一致"],
      "observed": ["两处均为 42 件"],
      "result": "passed",
      "artifacts": ["回报 81 的快照与页面记录"]
    }
  },
  {
    "id": "recipe/count-refresh",
    "kind": "recipe",
    "level": "observed",
    "title": "盘点刷新后核对数量",
    "scope": "当日盘点单",
    "claim": "刷新后将单据数量与同一时点的库存快照逐项比对。",
    "why": "只看到刷新成功仍可能读到旧数量。",
    "source": "盘点回报 81",
    "work": ["核对数量"],
    "procedure": { "steps": ["读取库存快照", "刷新盘点单", "比对数量"] },
    "check": "核对同一仓库、货品和时点的两份数量。",
    "links": [{ "type": "evidence", "to": "run/count-81", "rev": 1, "why": "首次执行的页面与快照" }]
  }
]
```

- `run.at` 使用带时区的 ISO 时间。`level` 用 `observed` 表示核对过直接证据，`reported` 表示转述。`mode` 选 `live` 或 `simulated`。`result` 选 `passed`、`failed` 或 `blocked`。只有阻塞可将步骤和证据位置留空数组，写明停在哪一步，版本未知时填“未知”。
- 新经验写具体 `procedure.steps` 和 `check`。`skill` 还需写 `procedure.executor` 和输入列表 `procedure.inputs`，`fix` 需写 `procedure.symptom`。运行历史与经验都可用 `work` 关联其他问题。原有 `lesson` 继续表示一般经验。
- 后续明确核验这套步骤时，在新 `run` 的 `links` 中写 `{"type":"verifies","to":"recipe/count-refresh","rev":1,"why":"按该版步骤比对数量"}`。通过和失败都可核验。仅浏览过建议时用普通 `related`。失败原因尚未确认时保留现象。
- `verifies`、`evidence`、`rates` 都填写实际查阅的 `rev`。回报期间若别人改了流程，重读后更新 `--base`，仍填写执行时的修订号。旧结果不会自动支持新步骤。`mom trace <经验id>` 查依据，`mom impact <运行id>` 查受影响的判断，`mom revisions <id>` 看纠正。`--at` 按收录时刻回看。
- 修改步骤或核验方法时，把上一版沿用的 `evidence` 改为普通 `related` 线索，去掉该关联的 `rev`，另行收录新步骤的验证结果。原始依据在旧修订中可查。

## 复核与反馈

`assessment` 是本次查询的结论。`recorded` 表示历史观察或反馈。普通版本、冲突和前提检查优先。可提炼的实机步骤用 `active` 和 `observed`。推断、转述、开放项和待查的修复线索都需先核实。

| 经验状态 | 判断方法 |
| --- | --- |
| `candidate` | 一次通过可形成候选。模拟、阻塞和转述保留在历史里，只有核实过的实机通过才计入。 |
| `check-runtime` | 已积累证据，当前条件缺失或与已有组不同。比较执行者、实际产物、环境与前提。环境键、环境数组、前提顺序可变，其余按实际值匹配。 |
| `current` | 明确提供匹配的条件。该组预期一致，并且存在来源不同、证据引用互不重叠的两次通过，或一次通过加开发者对该次的明确确认。仍需核对任务目标和范围。 |
| `review` | 同组实机失败、预期冲突或负面反馈时先复核。查 `failures`、`concerns`、`outdated` 和原始修订。别的条件组独立判断。 |

`experience.runs` 列出关联运行的时间、方式和结果。`conditions` 中 `matches` 表示匹配本次条件，`passes` 列出有效通过，`pair` 给出一对独立证据，`confirmed` 列出明确认可的通过记录。重复转述同一来源、复用同一份证据均只算一次。步骤和预期的语义由主会话核对。

有直接证据的实机失败会在同一事务中建立一条 `open`、`inferred` 的 `fix`，用 `consumes` 回指原始失败。查明原因后按[修订规则](commands.md#写入)补齐处理步骤、理由和核验方法，保留原失败关联，引用修复后的独立运行。误报可修订或撤回，保留理由。失败与通过冲突时先查原因再决定修订哪一条记录。

用户明确确认上述核验方法和当次结果后，可写入以下反馈。一般“有用”用 `useful`，方法有误用 `wrong`，已过时用 `outdated`。负面反馈引用同一经验的有效运行时针对该组条件，缺少对应条件时对整条经验提示复核。`confirmed` 需 `level: user` 和同一经验的一次实机通过证据。仅提到“继续”、没有反对或批次确认都不足以代表认可。

```json
[
  {
    "id": "feedback/count-81",
    "kind": "feedback",
    "level": "user",
    "rating": "confirmed",
    "title": "确认盘点数量核对方法",
    "claim": "开发者确认本次快照与单据的比对方式和结果。",
    "why": "已回读两处数量和时点。",
    "scope": "当日盘点单",
    "source": "盘点回报 81 的开发者确认",
    "links": [
      { "type": "rates", "to": "recipe/count-refresh", "rev": 1, "why": "确认该版步骤" },
      { "type": "evidence", "to": "run/count-81", "rev": 1, "why": "明确认可这次结果" }
    ]
  }
]
```
