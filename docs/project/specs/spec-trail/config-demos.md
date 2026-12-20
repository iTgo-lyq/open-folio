# SpecTrail 配置文件与状态 JSON 示例

统一 `schemaVersion: 2`，无时间戳字段。

---

## 1. `.spectrail/workflow.json`（业务代码仓，Git 追踪）

```jsonc
// 路径：<代码仓>/.spectrail/workflow.json
{
  "schemaVersion": 2,
  "integrationBranch": "develop",              // 必填：集成分支（不能与 releaseBranch 同名）
  "releaseBranch": "master",                   // 必填：正式发版分支
  "openfolioUrl": "https://folio.example.com", // 必填：OpenFolio 实例地址（http/https）
  "specsPath": "docs/project/specs",           // 必填：业务代码仓 Specs 根目录（仓库相对路径）
  "maxTrailSizeMb": 20,                        // 可选：单 Trail 目录发布体积上限（MB，范围 (0, 500]，默认 20）
  "mediaStorage": {                            // 可选：对象存储非敏感配置（未配置时 doc publish 不拦截媒体文件）
    "provider": "r2",                          // 必填：存储提供方标识（内置支持 "r2"，其余字段由具体实现校验）
    "bucket": "open-folio-prototypes",         // R2 桶名
    "publicBaseUrl": "https://pub-example.r2.dev" // 公开访问 HTTPS 地址（可选 prefix、endpoint）
  },
  "submodules": {                              // 可选：Git Submodule 协同交付开关与配置（enabled !== true 时不启用子仓 PR 门禁）
    "enabled": true,
    "ignore": ["third_party/restricted-creds"], // 可选：从受管 PR 门禁与工作区未暂存检查中排除的路径列表
    "branches": { "packages/special": "main" }  // 可选：覆写指定子模块默认集成分支
  },
  "documentRepo": {                            // 必填：独立文档仓坐标（固定检出在 .spectrail/docs，须被 .gitignore 忽略）
    "repository": "git@github.com:org/app-docs.git",
    "branch": "main"                           // 独立文档仓单一长期分支
  }
}
```

---

## 2. `topic.json`（Topic Trail）

```jsonc
// 活跃 Trail：.spectrail/docs/topics/<id>/topic.json
// 归档 Trail：.spectrail/docs/archive/topics/YYYY-MM-DD-<id>/topic.json（YYYY-MM-DD 为北京时间 UTC+8）

// 场景 A：默认轻量聚合型 Topic（不建独立分支，旗下 Change 直接合入 integrationBranch 如 develop）
{
  "schemaVersion": 2,
  "id": "login-stability",                               // 必填：lowercase kebab-case
  "title": "登录稳定性持续治理",                           // 必填：标题
  "milestone": "登录相关线上故障连续两周归零且关键路径补齐单测", // 必填：明确归档里程碑
  "status": "active"                                     // "active" | "archived" | "cancelled"
}
```

```jsonc
// 场景 B：启用独立集成分支的 Topic（创建时显式传 --branch）
{
  "schemaVersion": 2,
  "id": "auth-v2",
  "title": "Auth v2 改造",
  "branch": "topic/auth-v2",                             // 可选：启用 --branch 时写入（活跃期保持不删）
  "milestone": "全量服务完成新 Token 切换并线上稳定运行一周",
  "status": "active",
  "prs": [                                               // 可选：启用独立分支时的 topic/<id> -> integrationBranch 批次 PR URL 列表
    "https://github.com/org/repo/pull/200"
  ],
  "submodulePrs": {                                      // 可选：启用子模块协同时的子模块批次 PR URL 列表
    "packages/core": ["https://github.com/org/core/pull/20"]
  }
}
```

```jsonc
// 场景 C：取消留存（--mode keep）时追加 cancelReason，移入 archive/topics/YYYY-MM-DD-<id>/
{
  "schemaVersion": 2,
  "id": "auth-v2",
  "title": "Auth v2 改造",
  "branch": "topic/auth-v2",                             // 可选：原 Topic 启用了独立分支时保留
  "milestone": "全量服务完成新 Token 切换并线上稳定运行一周",
  "status": "cancelled",
  "prs": [],
  "cancelReason": "方案合并进其他专项"
}
```

---

## 3. `change.json`（Change Trail）

```jsonc
// 活跃 Trail：.spectrail/docs/changes/<id>/change.json
// 归档 Trail：.spectrail/docs/archive/changes/YYYY-MM-DD-<id>/change.json（YYYY-MM-DD 为北京时间 UTC+8）

// 场景 A：刚创建（discuss 阶段最小形态，创建时即在远端建好 change/<id> 分支并写入 branch）
{
  "schemaVersion": 2,
  "id": "token-core",
  "title": "Token 核心机制重构",
  "topic": "auth-v2",           // 可选：所属 Topic id
  "branch": "change/token-core", // 必填：创建时自动建立对应远端分支
  "stage": "discuss",           // "discuss" | "execute" | "accept" | "archive"
  "status": "active"            // "active" | "archived"（已归档待合入）| "merged"（PR 已合入交付）| "cancelled"
}
```

```jsonc
// 场景 B：子 Change 执行中（已 handoff、登记 Draft PR、带可选看板标签）
{
  "schemaVersion": 2,
  "id": "token-rotate",
  "title": "实现 Refresh Token 轮换",
  "topic": "auth-v2",           // 可选：若有 parent 自动继承
  "parent": "token-core",       // 可选：父 Change id（不限层级，仅防成环）
  "children": [],               // 可选：拆分出子 Change 时由 CLI 自动维护
  "spikes": ["ui-mock"],        // 可选：关联的 Spike id 列表（允许多个，由 CLI 自动双向同步）
  "dependsOn": ["key-store"],   // 可选：前置交付依赖（可并行开发与部分验收，前置 status 须为 merged 方可 archive）
  "branch": "change/token-rotate",
  "stage": "execute",
  "substage": "agent",          // 可选：仅 active 状态允许设为 "agent"（表示 Agent 自主推进中；跨阶段未显式指定或归档/取消时自动清除）
  "status": "active",
  "pr": "https://github.com/org/repo/pull/101", // 建 Draft PR 后立即登记 URL（重开替换时旧 URL 自动写入可选 previousPrs）
  // "previousPrs": ["https://github.com/org/repo/pull/95"], // 可选：换 PR 时自动留存历史 PR URL（未替换时省略）
  "submodulePrs": {             // 可选：启用 submodules.enabled 时按规范化相对路径登记子模块 PR
    "packages/core": {
      "pr": "https://github.com/org/core/pull/42"
      // "previousPrs": ["https://github.com/org/core/pull/38"]
    }
  },
  "types": ["新功能", "安全"],   // 可选：看板短标签
  "urgency": "high"             // 可选："urgent" | "high" | "normal" | "low"
}
```

```jsonc
// 场景 C：已归档待合入（移入 archive/changes/2026-12-15-token-rotate/change.json，保留原有关联字段）
// PR 合入后由 cli status 自动检测并将 status 翻为 "merged" 并同步推送
{
  "schemaVersion": 2,
  "id": "token-rotate",
  "title": "实现 Refresh Token 轮换",
  "topic": "auth-v2",
  "parent": "token-core",
  "spikes": ["ui-mock"],
  "dependsOn": ["key-store"],
  "branch": "change/token-rotate",
  "stage": "archive",
  "status": "archived",         // PR 合入后翻为 "merged"
  "pr": "https://github.com/org/repo/pull/101",
  "types": ["新功能", "安全"],
  "urgency": "high"
}
```

```jsonc
// 场景 D：取消留存（--mode keep，移入 archive/changes/2026-12-15-token-rotate/change.json）
{
  "schemaVersion": 2,
  "id": "token-rotate",
  "title": "实现 Refresh Token 轮换",
  "topic": "auth-v2",
  "parent": "token-core",
  "branch": "change/token-rotate",
  "stage": "discuss",
  "status": "cancelled",
  "cancelReason": "需求已被上级方案替代"
}
```

---

## 4. `spike.json`（Spike Trail）

```jsonc
// 活跃 Trail：.spectrail/docs/spikes/<id>/spike.json（按需附 notes.md 与 assets/ 截图）
// 归档 Trail：.spectrail/docs/archive/spikes/YYYY-MM-DD-<id>/spike.json（YYYY-MM-DD 为北京时间 UTC+8）

// 场景 A：探索中（可独立、挂 Topic，或直接关联某个 Change）
{
  "schemaVersion": 2,
  "id": "ui-mock",
  "title": "登录页新版交互原型",
  "topic": "auth-v2",           // 可选：所属 Topic id（关联 Change 时自动继承其 topic）
  "change": "token-rotate",     // 可选：关联 Change id（CLI 自动同步到该 Change 的 spikes 数组）
  "branch": "spike/ui-mock",    // 必填：必须以 spike/ 开头（严禁直合）
  "status": "active"            // "active" | "settled" | "dropped"
}
```

```jsonc
// 场景 B：定型或废弃归档（settled | dropped）
{
  "schemaVersion": 2,
  "id": "ui-mock",
  "title": "登录页新版交互原型",
  "topic": "auth-v2",
  "change": "token-rotate",     // 可选：探索中或归档转正时关联的正式 Change id
  "branch": "spike/ui-mock",
  "status": "settled",          // settled | dropped 时必填 summary（active 时不写）
  "summary": "确认采用单栏布局，原型截图见 assets/"
}
```

---

## 5. `prototypes.json`（独立文档仓根目录，可选）

```jsonc
// 路径：.spectrail/docs/prototypes.json（存在时在 OpenFolio 条件启用第 4 主导航位「原型」）
// 约束：全树 id 全局唯一（kebab-case）；分组（children）与叶子（type/source/viewports）严格互斥；
//       最大嵌套深度 16、总节点数上限 500；非 url 路径必须指向 Trail 内具体普通文件（禁目录/符号链接/..）
{
  "schemaVersion": 2,
  "nodes": [
    {
      "id": "auth-module",
      "title": "认证模块",
      "description": "登录与多端会话原型聚合",
      "children": [
        {
          "id": "login-states",
          "title": "登录页多状态",
          "children": [
            {
              "id": "login-default",
              "title": "默认登录态",
              "type": "html",
              "source": { "kind": "change", "id": "token-rotate" },
              "viewports": {
                "pc": {
                  "light": "proto/index.html?theme=light",
                  "dark": "proto/index.html?theme=dark"
                },
                "ipad": "proto/index.html",
                "mobile": "proto/index.html"
              }
            },
            {
              "id": "login-error-shot",
              "title": "报错态截图",
              "type": "image",
              "source": { "kind": "spike", "id": "2026-12-15-ui-mock" },
              "viewports": {
                "pc": {
                  "light": "assets/login-error-pc-light.png",
                  "dark": "assets/login-error-pc-dark.png"
                },
                "mobile": "assets/login-error-mobile.png"
              }
            }
          ]
        },
        {
          "id": "brand-guideline",
          "title": "外部设计稿参考",
          "type": "html",
          "source": { "kind": "url" },
          "viewports": {
            "pc": "https://design.example.com/auth-v2"
          }
        }
      ]
    }
  ]
}
```

---

## 6. `multica.json`（独立文档仓根目录，可选）

```jsonc
// 路径：.spectrail/docs/multica.json（存在时在发布与终态检查点自动同步 Multica，未配置静默跳过）
// 约束：projects.topic / change / spike 至少配置一项，且已配置的 projectId 必须互不相同
{
  "schemaVersion": 2,
  "serverUrl": "https://multica.example.com",
  // "webUrl": "https://multica.example.com", // 可选：前端域名与 serverUrl 不同时指定
  "workspaceId": "11111111-2222-3333-4444-555555555555",
  "workspaceSlug": "my-workspace",
  // "profile": "default",                    // 可选：本机 multica CLI profile
  "bindingProperty": "SpecTrail",
  "projects": {
    "topic": {
      "projectId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "summaryDocs": ["overview.md"]
    },
    "change": {
      "projectId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      "summaryDocs": ["summary.md", "requirement.md"],
      "agentLabelId": "dddddddd-dddd-dddd-dddd-dddddddddddd",   // 可选：Agent Working 原生标签 UUID（substage === "agent"）
      "blockedLabelId": "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"  // 可选：疑似阻塞原生标签 UUID（active/execute 且非 agent）
      // "statusMap": { "discuss": "discuss", "execute": "execute", "accept": "accept", "archived": "pending_merge" }
    },
    "spike": {
      "projectId": "cccccccc-cccc-cccc-cccc-cccccccccccc",
      "summaryDocs": ["notes.md"]
    }
  }
}
```
