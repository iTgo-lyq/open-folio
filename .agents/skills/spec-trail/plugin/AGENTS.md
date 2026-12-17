当用户在消息中 `@[plugin:spectrail-trails]`（或仅发送 `@SpecTrail` 查看进行中的任务）时：
- 直接调用 `spectrail-trails_trails` 的 `show_active_trails` 工具（传入当前工作区根路径 `workspacePath`），在对话流中渲染可交互的内联任务卡片。
- 调用完成后只需一句简短引导（如「请点击卡片选择要确认现状或附加到对话的 Trail。」），不要再用纯文本重复列出任务清单。
