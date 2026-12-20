# 归档与 Specs 同步指南

在归档 Change、更新代码仓 Specs（`<specsPath>/`）或处理归档后 PR 返工前读取本参考。

## 1. 代码仓 Specs（`<specsPath>/`）同步

Change 归档前必须在代码仓完成 Specs 同步：

- **能力树与固定 `spec.md` 入口**：以任意深度的稳定业务能力路径维护 `<specsPath>/<capability-path>/spec.md`（每段小写 kebab-case）。**每个能力节点的入口文件固定命名为 `spec.md`（禁止以其他文件名替代，如 `architecture.md`）**；含 `spec.md` 的路径代表能力，其余中间目录仅作命名空间，不建占位文件。其他支撑文档、契约示例或配图仅作附属文件，由对应 `spec.md` 通过仓库内相对链接引用。父级写共同行为与边界，子级写细节；核心技术方案写在其约束的能力下，跨能力方案用独立路径，不按页面、技术层或源码目录机械拆分。移动或重命名路径时同步更新引用。
- **合并来源与高密度事实（当前时态）**：以最终验收实现为准，综合本轮 Change 新增、修改、删除的行为与长期核心约束按能力路径合并；只记录已实现且有效的跨模块契约、业务口径、持久化数据模型、并发/权限/安全不变量与真实历史坑点。
- **绝不写什么**：代码实现细节复述、局部重构、性能调优、纯恢复既有行为的缺陷修复、Delta 变更日志、评审过程、任务状态或未来计划。
- **防只增不减与契约冲突**：先重读相关现有 Spec，**同步删除或改写已被推翻的旧口径、合并重复段落**；涉及 API、数据或共享契约时核对对应文档，发现冲突或与实现不一致即**停止归档**。未触及任何长期契约或行为时直接跳过同步并说明理由，绝不为走流程硬凑内容。
- **格式与直改边界**：首个 H1 标题即为能力展示名，跨 Spec 引用与配图使用仓库内相对链接。仅纠正文档对当前实现的错误描述或补录既有行为时可直接改 Spec，改变实现必须走 Change；新项目在首个 Change 归档时才产生首批已实现 Specs。

## 2. 归档执行、PR 合入与归档后返工

- **归档前置核对**：确认验收通过、Specs 已同步（如适用）、代码分支干净且已推送、PR 链接已登记、全部直接子 Change 已为 `merged`/`cancelled`、全部 `dependsOn` 前置均已 `merged` 且无活跃关联 Spike。
- **先归档再合入 PR 与合入后清理**：执行 `cli change archive` 将 Trail 移入 `archive/changes/YYYY-MM-DD-<id>/`（`status: "archived"`）、发布文档仓并将 PR 自动转为非草稿（触发代码仓 `ready_for_review` 门禁 CI）；PR 合入后由 `cli status` 自动更新为 `merged` 并提示残留 worktree/分支，核对无未推改动与进程占用并经用户确认后，若已绑定先解绑工作区再清理并按需快进主工作区。
- **归档后 PR Review 修改**：不改行为的小修（以及启用 `submodules.enabled` 时通过 `cli change sync-submodules --push` 执行的机械子模块 gitlink 刷新，详见 [submodules.zh.md](submodules.zh.md)）重跑验证并推送即可；实质改行为必须先执行 `cli change stage --to execute|discuss` 解归档回流（自动将主仓与全部 `OPEN` 子模块 PR 转回草稿——若任一子模块 PR 已合入则硬阻断——并移回 `changes/<id>/`），修复并重新验收、同步 Specs 后再归档。
