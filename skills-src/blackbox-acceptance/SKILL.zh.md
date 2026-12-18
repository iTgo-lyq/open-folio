---
name: blackbox-acceptance
description: 开发完成后的黑盒自我验收与 Oat UI HTML 验收报告生成。编码完成后加载，派发独立空白上下文 subagent 在真实环境实测关键链路，产出带客观证据的 acceptance.html 报告供人工验收。
---

# 黑盒验收（Black-Box Acceptance）

编码完成后，通过独立空白上下文 subagent 在真实可运行环境中验证关键链路、体验与 UI 细节，产出易读、证据充分的 **`acceptance.html`** 验收报告，让人工无需通读代码即可基于客观运行结果拍板。

## 1. 派发独立验收 subagent

- **独立派发与并发**：首轮 `initial` 启动全新空白上下文的独立 subagent，严格按 [references/acceptance-guide.zh.md](references/acceptance-guide.zh.md) 执行实测并产出报告（可与白盒 `code-review` 并发推进）。
- **极简干净派发模板**（只传模式、目标、需求/Spec 路径、改动范围与产出路径，**严禁夹带主 Agent 的实现辩护或「已自测通过」等预期结论**）：

```text
请严格按照 <blackbox-acceptance skill 目录>/references/acceptance-guide.md 的说明，对本次改动执行独立黑盒验收并产出 acceptance.html 报告。
验收模式：<initial | re-verify>
变更背景与范围：<一句话目标、关联 requirement.md / Specs 路径（若有）、改动范围与受影响链路、acceptance.html 产出路径>
```

## 2. 缺陷修复与改后必复验

- 独立验收 subagent 仅产出验证证据、媒体附件与报告，不修改业务代码；若发现功能、体验或 UI 瑕疵，由主 Agent 定位修复根因。
- **改后必复验**：验收后只要代码再发生改动，必须按改动范围执行 `re-verify` 复验受影响项并更新 `acceptance.html`，严禁拿旧报告交差或放宽标准。宿主支持时优先续接原验收 subagent。
- 若验收 subagent 提议将真实线上问题或漏测的高价值回归 Case 沉淀入库，须先向用户确认再落盘。

## 3. 交付路径与 SpecTrail 衔接

- **使用 SpecTrail 时**：将 `acceptance.html` 及 `assets/` 放在对应 Change Trail 目录（或仓库约定路径），由主 Agent 在统一入口 `acceptance.md` 中保留**极简文字结论、关键计数/遗留风险与 `./acceptance.html` 相对链接**（与白盒评审等其他专项摘要并列归口），不把大段证据重复抄进 Markdown。
- **不使用 SpecTrail 时**：按用户或项目约定路径输出 `acceptance.html` 与同级 `assets/`。
- **对话同步**：回复简短结论、需人工确认项与 `acceptance.html` 文件链接，方便直接点开审阅。
