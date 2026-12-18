---
name: frontend-development
description: React 与 TypeScript 前端实现、原型探索、DESIGN.md 设计系统维护与独立前端 Code Review。凡探索前端原型或构建/修改前端页面、组件、样式、状态、数据流与组件库消费边界时加载，默认偏好 shadcn 生态
---

# 前端研发（Frontend Development）

聚焦 React + TypeScript 的工程架构质量、以仓库 `DESIGN.md` 为视觉统一真源的组件库消费闭环，以及提交前的独立前端 Code Review。

## 1. 设计系统与组件库边界

- **先查真源再写 UI**：改界面前先核对仓库 `DESIGN.md`（若存在）、`components.json` 与共享组件库（如 `packages/ui` 或 `@/components/ui`）的公开导出与语义 Token，优先直接复用既有组件与变体。
- **组件库分层**：通用原语、Token、UI Hook 与无业务语义的工具下沉到共享组件库；绑定业务术语、数据结构或流程的组合留在业务层。禁止在业务代码里私造已有原语的重复实现。
- **守住既有视觉契约**：不为单个业务场景修改共享组件的默认外观、行为或公开 API（应优先业务侧组合或新增显式可复用变体）。严禁凭空造同义色、状态或视觉规则，严禁用 `className` 覆写共享组件既定视觉语义（`className` 仅用于布局定位、宽高与间距）。
- **配套与生态协同边界**：
  - **0→1 视觉定调 / 大改版审美**：先协同 `frontend-design`（若已安装）收敛方向，再落盘 `DESIGN.md`。
  - **`DESIGN.md` 初始化、扫描反推、更新与校验**：完整阅读 [references/design-md.zh.md](references/design-md.zh.md)。
  - **修改 shadcn 组件库原语、`components.json` / preset 或按 `DESIGN.md` 映射 Token 与 `cva` 变体**：完整阅读 `shadcn` skill，按项目 `components.json` 严格遵循对应的 `base`（Base UI `render`/`nativeButton`/`items` vs Radix `asChild`）与图标库约定，禁止混用两套 API。
  - **借鉴外部区块与生态设计（如 `shadcnuikit` 等 MCP / registry）**：积极参考成熟生态的布局骨架、样式细节与交互设计，但最终实现以仓库内既有约束为准（对齐 `DESIGN.md`、复用项目共享组件库与语义 Token、贴合当前框架与工程边界），不原样照搬导致风格或体系漂移。

## 2. React / TypeScript 工程实现纪律

- **单一真源与状态归属**：明确区分服务端数据（Query / RSC / 缓存层）、URL 路由状态、跨模块客户端域状态，以及组件局部/子树/表单/临时 UI 状态。每个运行时值与异步交互只设一个 owner；派生值在渲染期直接计算，严禁用可写 state 镜像或用 `useEffect` 同步拷贝；由特定用户操作触发的副作用直接放在对应事件 handler 中。
- **容器 / 领域 / 视图分层**：展示组件聚焦渲染与局部交互；领域编排、状态机与外部集成（API、通知、埋点、事件总线、浏览器扩展等）收口到领域 Hook、Service 或网关边界。每个包装组件与自定义 Hook 必须拥有清晰单一的职责边界，移除仅透传参数的中间壳。
- **组合优先，拒绝布尔 prop 爆炸**：互斥模式或结构明显不同的形态，使用显式变体或 Compound Components 表达，不靠叠加多个 `isX / hasY / mode` 布尔 prop 驱动条件分支；优先组合 `children` 而非层层嵌套 render props。
- **复杂流转与异步确定性**：多阶段异步（pending / loading / success / error / cancel / retry）由单一 owner 管控；存在守卫条件或并发竞态的流转须显式定义状态与转移规则，不散落到多处 effect 与回调中。
- **禁止编造 fallback 语义**：不为通过 TypeScript 检查或遮盖不确定的数据契约添加魔数默认值、假枚举、占位文案、空对象/空数组兜底、宽泛 `default` 分支或无校验类型断言。除非是明确产品规则，否则 fail-closed 显式暴露错误并修正上游契约。
- **持续重构与排障纪律**：当前改动暴露出职责不清、重复路径或不当边界时，顺手理清受影响链路，不为了最小 diff 保留已知坏结构（与当前任务无关的清理另行分离）。修复 BUG 失败时及时删除无效补丁并定位根因；涉及明显布局/交互问题或反复修复未果时，主动通过浏览器实测验证（覆盖空态、加载态、错误态、窄屏与暗色模式）。

## 3. 独立前端 Code Review 门禁

涉及实质前端逻辑、状态流、组件公开 API、设计系统约定或跨模块 UI 变更时，**提交或合并前必须派发全新空白上下文的独立子 Agent** 执行前端 Review（主 Agent 绝不内联自审；极小纯文案调整、单行机械修正，或不合入主干的探索性原型/Spike 可免——原型阶段聚焦对齐 `DESIGN.md` 与布局交互验证，不必按生产架构过度打磨）：

```text
请严格按照 <frontend-development skill 目录>/references/code-review.md 的说明，对本次前端改动执行独立 Code Review。
评审模式：<initial | verification>
变更背景与范围：<一句话目标、受影响用户动作与模块、对应 Change 路径或无 Change 说明、diff/文件范围>
```

- 仅向评审子 Agent 提供评审模式、变更背景、diff 范围与必要原始上下文，不夹带主 Agent 的辩护结论或预期发现。
- 若根据评审结果修改了代码，按 `verification` 模式做有界复验（最多 2 轮 `No-Go`；未收敛或涉及产品/架构范围扩张时暂停并交人工裁决）。
- 验收反复微调期间，纯文案/样式等局部小修免重派；多轮交互打磨若累积出实质前端逻辑、状态流或公开 API 变更，在收敛稳定、提交或归档前统一做一次针对累积 Diff 的增量复审即可。
