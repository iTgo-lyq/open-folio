import type { Lang } from "./meta";

export interface DemoPr {
  number: number;
  title: string;
  state: "draft" | "open" | "merged";
  changedFiles: number;
  additions: number;
  deletions: number;
  repoLabel?: string;
}

export interface DemoChangeCard {
  id: string;
  title: string;
  stage: "discuss" | "execute" | "accept" | "pending-merge";
  topic?: string;
  urgency?: "high" | "urgent";
  agentWorking?: boolean;
  submodules?: number;
  pr?: DemoPr;
  collaborators: string[];
  updatedAt: string;
}

export interface DemoSpecDoc {
  id: string;
  group: string;
  name: string;
  path: string;
  title: string;
  lead: string;
  updatedAt: string;
  contracts: { field: string; rule: string; enforcement: string }[];
  pitfallTitle: string;
  pitfallBody: string;
  outline: string[];
  linkedTrails: {
    id: string;
    title: string;
    status: "active" | "merged";
    label: string;
  }[];
}

export interface WorkbenchDemoData {
  repoName: string;
  branch: string;
  syncLabel: string;
  navLabels: { repos: string; specs: string; trails: string; prototypes: string };
  board: {
    heading: string;
    activeTab: string;
    archivedTab: string;
    viewBoard: string;
    viewList: string;
    columns: { id: DemoChangeCard["stage"]; label: string }[];
    agentWorkingLabel: string;
    submoduleLabel: (count: number) => string;
    urgencyLabels: { high: string; urgent: string };
    prStateLabels: { draft: string; open: string; merged: string };
    cards: DemoChangeCard[];
  };
  specs: {
    treeHeading: string;
    outlineHeading: string;
    linkedTrailsHeading: string;
    contractCols: [string, string, string];
    docs: DemoSpecDoc[];
  };
  overview: {
    shareBanner: string;
    agentLinkBtn: string;
    copyLinkBtn: string;
    stageLabels: [string, string, string, string];
    activeChange: {
      id: string;
      title: string;
      topic: string;
      statusLabel: string;
      urgencyLabel: string;
      branch: string;
      submodulesBadge: string;
      collaborators: string[];
      prs: DemoPr[];
    };
    summaryHeading: string;
    summarySections: { label: string; points: string[] }[];
    docsHeading: string;
    docs: {
      file: string;
      label: string;
      badge?: string;
      kind: "summary" | "markdown" | "acceptance";
      bodyTitle: string;
      bullets: string[];
    }[];
  };
}

export const WORKBENCH_DEMO: Record<Lang, WorkbenchDemoData> = {
  zh: {
    repoName: "acme/ledger-cloud",
    branch: "develop",
    syncLabel: "已同步",
    navLabels: {
      repos: "仓库",
      specs: "Specs",
      trails: "Trails",
      prototypes: "原型",
    },
    board: {
      heading: "Trails 轨迹",
      activeTab: "进行中",
      archivedTab: "已归档",
      viewBoard: "看板",
      viewList: "列表",
      columns: [
        { id: "discuss", label: "讨论" },
        { id: "execute", label: "执行" },
        { id: "accept", label: "验收" },
        { id: "pending-merge", label: "待合入" },
      ],
      agentWorkingLabel: "Agent 运行中",
      submoduleLabel: (n) => `+${n} 子模块`,
      urgencyLabels: { high: "高优", urgent: "紧急" },
      prStateLabels: { draft: "草稿", open: "开放", merged: "已合入" },
      cards: [
        {
          id: "usage-metering-backfill",
          title: "按量计费补账与幂等重放边界",
          stage: "discuss",
          topic: "billing-v3",
          collaborators: ["Lin", "Chen"],
          updatedAt: "18 分钟前",
        },
        {
          id: "multi-currency-settlement",
          title: "多币种结算与子模块汇率引擎同步",
          stage: "execute",
          topic: "billing-v3",
          urgency: "high",
          agentWorking: true,
          submodules: 2,
          pr: {
            number: 148,
            title: "feat(settlement): multi-currency ledger",
            state: "draft",
            changedFiles: 14,
            additions: 412,
            deletions: 86,
          },
          collaborators: ["Lin", "Miao"],
          updatedAt: "刚刚",
        },
        {
          id: "webhook-dead-letter-replay",
          title: "Webhook 死信队列可视化重放",
          stage: "execute",
          pr: {
            number: 146,
            title: "feat(webhook): replay dead-letter batch",
            state: "draft",
            changedFiles: 8,
            additions: 229,
            deletions: 31,
          },
          collaborators: ["Zhou"],
          updatedAt: "1 小时前",
        },
        {
          id: "invoice-pdf-watermark",
          title: "账单 PDF 导出与多端打印预览验收",
          stage: "accept",
          topic: "billing-v3",
          urgency: "urgent",
          pr: {
            number: 143,
            title: "feat(invoice): print-safe pdf pipeline",
            state: "open",
            changedFiles: 11,
            additions: 364,
            deletions: 94,
          },
          collaborators: ["Chen", "Miao"],
          updatedAt: "12 分钟前",
        },
        {
          id: "audit-log-export-stream",
          title: "审计日志流式导出与内存上限门禁",
          stage: "pending-merge",
          submodules: 1,
          pr: {
            number: 139,
            title: "feat(audit): bounded stream export",
            state: "open",
            changedFiles: 9,
            additions: 198,
            deletions: 47,
          },
          collaborators: ["Lin", "Zhou"],
          updatedAt: "35 分钟前",
        },
      ],
    },
    specs: {
      treeHeading: "能力目录",
      outlineHeading: "页内大纲",
      linkedTrailsHeading: "关联 Trails",
      contractCols: ["契约项", "业务口径", "保障方式"],
      docs: [
        {
          id: "billing/settlement",
          group: "billing",
          name: "多币种结算",
          path: "docs/project/specs/billing/settlement/spec.md",
          title: "多币种结算与汇率快照",
          lead: "定义账单入账与结算周期内的币种锁定、汇率快照精度以及跨仓子模块汇率表同步边界，作为计费引擎与对账任务的唯一静态真源。",
          updatedAt: "随 #139 归档同步",
          contracts: [
            {
              field: "settlement_currency",
              rule: "每个计费周期开启时锁定结算币种，周期内禁止原地变更",
              enforcement: "DB 不可变约束 + 归档单测",
            },
            {
              field: "fx_rate_snapshot",
              rule: "统一采用 6 位小数整型存储，仅在最终出账单行做银行家舍入",
              enforcement: "core/money 共享校验",
            },
            {
              field: "fx_submodule_rev",
              rule: "业务仓记录 rates-engine 子模块 SHA，发版前强制对齐指针",
              enforcement: "SpecTrail sync-submodules",
            },
          ],
          pitfallTitle: "历史坑点：禁止在对账热路径实时拉取外部汇率",
          pitfallBody:
            "早期实现曾在夜间批量对账中按单实时查询汇率接口，导致上游限流与跨日汇率漂移。所有结算流水必须只读取账期锁定时的本地快照表。",
          outline: ["核心边界与锁定策略", "结算契约矩阵", "历史坑点与约束"],
          linkedTrails: [
            {
              id: "multi-currency-settlement",
              title: "多币种结算与子模块汇率引擎同步",
              status: "active",
              label: "执行中",
            },
            {
              id: "2026-11-28-ledger-rounding",
              title: "银行家舍入统一与历史尾差清理",
              status: "merged",
              label: "已合入",
            },
          ],
        },
        {
          id: "billing/invoicing",
          group: "billing",
          name: "账单出账与 PDF",
          path: "docs/project/specs/billing/invoicing/spec.md",
          title: "账单出账与 PDF 渲染流水线",
          lead: "规范月结账单生成状态机、幂等编号规则与无头打印模板边界，确保客户下载与归档副本字节级一致。",
          updatedAt: "随 #134 归档同步",
          contracts: [
            {
              field: "invoice_number",
              rule: "按租户与账期单调递增，作废账单号永不复用",
              enforcement: "唯一索引 + 序列锁",
            },
            {
              field: "pdf_asset_url",
              rule: "大体积导出归档写入对象存储，数据库仅存内容哈希与元信息",
              enforcement: "R2 存储薄层校验",
            },
          ],
          pitfallTitle: "历史坑点：中文字体回退导致表格折行错位",
          pitfallBody:
            "服务端渲染 PDF 时必须锁定固定等宽数字与 CJK 字体包，禁止依赖宿主机系统默认字体。",
          outline: ["出账状态机", "编号与存储契约", "渲染坑点"],
          linkedTrails: [
            {
              id: "invoice-pdf-watermark",
              title: "账单 PDF 导出与多端打印预览验收",
              status: "active",
              label: "验收中",
            },
          ],
        },
        {
          id: "sync/webhooks",
          group: "sync",
          name: "Webhook 投递",
          path: "docs/project/specs/sync/webhooks/spec.md",
          title: "Webhook 签名投递与死信重放",
          lead: "约定租户事件投递的指数退避窗口、HMAC-SHA256 防重放签名头以及人工/批量死信重放权限边界。",
          updatedAt: "随 #127 归档同步",
          contracts: [
            {
              field: "delivery_retry",
              rule: "最多重试 7 次（跨 24h），失败后进入只读死信队列等待显式重放",
              enforcement: "Worker 队列策略",
            },
            {
              field: "signature_window",
              rule: "签名时间戳允许 ±300 秒漂移，超出直接拒绝",
              enforcement: "网关中间件校验",
            },
          ],
          pitfallTitle: "历史坑点：重放时禁止改写原始 event_id",
          pitfallBody:
            "下游消费端依赖 event_id 做幂等去重；死信重放必须保留原 event_id，仅递增 delivery_attempt。",
          outline: ["退避与死信策略", "签名契约", "幂等约束"],
          linkedTrails: [
            {
              id: "webhook-dead-letter-replay",
              title: "Webhook 死信队列可视化重放",
              status: "active",
              label: "执行中",
            },
          ],
        },
      ],
    },
    overview: {
      shareBanner: "只读分享快照 · 免登录可访问 · 已自动同步最新提交",
      agentLinkBtn: "Agent 纯文本链接",
      copyLinkBtn: "复制分享链",
      stageLabels: ["讨论", "执行", "验收", "归档"],
      activeChange: {
        id: "multi-currency-settlement",
        title: "多币种结算与子模块汇率引擎同步",
        topic: "Topic: billing-v3",
        statusLabel: "验收中",
        urgencyLabel: "高优",
        branch: "change/multi-currency-settlement",
        submodulesBadge: "含 2 个托管子模块",
        collaborators: ["Lin", "Miao", "Chen"],
        prs: [
          {
            number: 148,
            title: "feat(settlement): lock cycle currency & snapshot fx table",
            state: "open",
            changedFiles: 14,
            additions: 412,
            deletions: 86,
            repoLabel: "主仓",
          },
          {
            number: 27,
            title: "feat(rates-engine): expose deterministic snapshot manifest",
            state: "merged",
            changedFiles: 5,
            additions: 138,
            deletions: 19,
            repoLabel: "子模块 rates-engine",
          },
        ],
      },
      summaryHeading: "一屏决策摘要（Human Checkpoint）",
      summarySections: [
        {
          label: "核心机制",
          points: [
            "账期启动时从 rates-engine 子模块固化当日汇率快照，入账与对账热路径零外部网络请求",
            "归档前通过 SpecTrail 子模块门禁校验主/子仓全部提交推送，合入顺序锁定为子模块优先",
          ],
        },
        {
          label: "关键取舍与明确不做",
          points: [
            "拒绝「账期内动态切换结算币种」：避免双写冲正复杂度，仅支持下个账期生效",
            "不做历史已关账账单重算，历史数据保持原值不变",
          ],
        },
        {
          label: "风险、不可逆影响与恢复",
          points: [
            "新增 fx_snapshot 表为纯增量结构；异常时可通过配置开关回退至单币种默认路径，无需回滚表结构",
          ],
        },
        {
          label: "待拍板 / 默认假设",
          points: [
            "全部决策已对齐；白盒评审与黑盒实测均通过，等待人工确认后执行归档与 PR 合入",
          ],
        },
      ],
      docsHeading: "过程档案目录",
      docs: [
        {
          file: "summary.md",
          label: "一屏决策摘要",
          badge: "已对齐",
          kind: "summary",
          bodyTitle: "一屏决策摘要",
          bullets: [],
        },
        {
          file: "requirement.md",
          label: "需求规格",
          kind: "markdown",
          bodyTitle: "需求边界与可测试验收标准",
          bullets: [
            "目标：支持 USD / EUR / JPY 三币种账期锁定，消除对账热路径的外部汇率抖动。",
            "验收标准 1：账期创建后变更租户目标币种，当期账单维持原币种，下期自动切换。",
            "验收标准 2：断网环境下执行月结批量对账，全量 10 万条流水 100% 命中本地快照。",
            "负向约束：不得在已有账单上覆盖历史汇率，不得在主工作区直接改代码。",
          ],
        },
        {
          file: "technical.md",
          label: "技术方案",
          badge: "独立评审通过",
          kind: "markdown",
          bodyTitle: "核心架构设计与热路径增长界审计",
          bullets: [
            "数据边界：fx_rate_snapshot 以 (cycle_id, base_currency, quote_currency) 为复合主键，单账期上限 < 50 行。",
            "跨仓协同：rates-engine 子模块暴露纯函数快照清单，主仓通过 sync-submodules 锁定提交指针。",
            "独立设计评审结论：移除初版中的内存 LRU 缓存层，直接走主键覆盖索引，省去缓存失效一致性问题。",
          ],
        },
        {
          file: "acceptance.html",
          label: "黑盒验收报告",
          badge: "7/7 通过",
          kind: "acceptance",
          bodyTitle: "独立空白上下文黑盒实测结论",
          bullets: [
            "真实环境启动主服务 + rates-engine 子模块，完成 7 条端到端主链路与异常边界实测。",
            "局部特写检查：确认多币种金额列在窄屏与深色模式下无截断、等宽数字对齐无抖动。",
            "关联白盒架构评审：0 个阻塞项（P0/P1），2 个轻量命名建议已在提交 8f3a1c 修复复审通过。",
          ],
        },
      ],
    },
  },
  en: {
    repoName: "acme/ledger-cloud",
    branch: "develop",
    syncLabel: "Synced",
    navLabels: {
      repos: "Repos",
      specs: "Specs",
      trails: "Trails",
      prototypes: "Prototypes",
    },
    board: {
      heading: "Trails",
      activeTab: "Active",
      archivedTab: "Archived",
      viewBoard: "Board",
      viewList: "List",
      columns: [
        { id: "discuss", label: "Discuss" },
        { id: "execute", label: "Execute" },
        { id: "accept", label: "Accept" },
        { id: "pending-merge", label: "Pending Merge" },
      ],
      agentWorkingLabel: "Agent Working",
      submoduleLabel: (n) => `+${n} submodules`,
      urgencyLabels: { high: "High", urgent: "Urgent" },
      prStateLabels: { draft: "Draft", open: "Open", merged: "Merged" },
      cards: [
        {
          id: "usage-metering-backfill",
          title: "Idempotent usage metering backfill boundaries",
          stage: "discuss",
          topic: "billing-v3",
          collaborators: ["Lin", "Chen"],
          updatedAt: "18m ago",
        },
        {
          id: "multi-currency-settlement",
          title: "Multi-currency settlement & rates submodule sync",
          stage: "execute",
          topic: "billing-v3",
          urgency: "high",
          agentWorking: true,
          submodules: 2,
          pr: {
            number: 148,
            title: "feat(settlement): multi-currency ledger",
            state: "draft",
            changedFiles: 14,
            additions: 412,
            deletions: 86,
          },
          collaborators: ["Lin", "Miao"],
          updatedAt: "just now",
        },
        {
          id: "webhook-dead-letter-replay",
          title: "Visual replay for webhook dead-letter batches",
          stage: "execute",
          pr: {
            number: 146,
            title: "feat(webhook): replay dead-letter batch",
            state: "draft",
            changedFiles: 8,
            additions: 229,
            deletions: 31,
          },
          collaborators: ["Zhou"],
          updatedAt: "1h ago",
        },
        {
          id: "invoice-pdf-watermark",
          title: "Invoice PDF pipeline & print-safe acceptance",
          stage: "accept",
          topic: "billing-v3",
          urgency: "urgent",
          pr: {
            number: 143,
            title: "feat(invoice): print-safe pdf pipeline",
            state: "open",
            changedFiles: 11,
            additions: 364,
            deletions: 94,
          },
          collaborators: ["Chen", "Miao"],
          updatedAt: "12m ago",
        },
        {
          id: "audit-log-export-stream",
          title: "Bounded streaming export for audit logs",
          stage: "pending-merge",
          submodules: 1,
          pr: {
            number: 139,
            title: "feat(audit): bounded stream export",
            state: "open",
            changedFiles: 9,
            additions: 198,
            deletions: 47,
          },
          collaborators: ["Lin", "Zhou"],
          updatedAt: "35m ago",
        },
      ],
    },
    specs: {
      treeHeading: "Capabilities",
      outlineHeading: "On this page",
      linkedTrailsHeading: "Linked Trails",
      contractCols: ["Contract", "Business Rule", "Enforcement"],
      docs: [
        {
          id: "billing/settlement",
          group: "billing",
          name: "Multi-Currency",
          path: "docs/project/specs/billing/settlement/spec.md",
          title: "Multi-Currency Settlement & FX Snapshots",
          lead: "Defines cycle-level currency locking, fixed-point FX snapshot precision, and cross-repo submodule rate alignment as the single static truth for billing and reconciliation.",
          updatedAt: "Synced on #139",
          contracts: [
            {
              field: "settlement_currency",
              rule: "Locked when a billing cycle opens; mid-cycle mutations take effect next cycle only",
              enforcement: "DB immutability + unit gate",
            },
            {
              field: "fx_rate_snapshot",
              rule: "Stored as 6-decimal integer micro-units; banker's rounding applied on final line item",
              enforcement: "core/money shared guard",
            },
            {
              field: "fx_submodule_rev",
              rule: "Main repo pins rates-engine submodule SHA before archive merge",
              enforcement: "SpecTrail sync-submodules",
            },
          ],
          pitfallTitle: "Recorded pitfall: never fetch live FX rates on reconciliation hot paths",
          pitfallBody:
            "Early jobs queried upstream FX APIs per invoice during nightly closes, triggering rate-limits and cross-day drift. Settlement jobs must read only the locked cycle snapshot table.",
          outline: ["Locking boundaries", "Settlement contracts", "Recorded pitfalls"],
          linkedTrails: [
            {
              id: "multi-currency-settlement",
              title: "Multi-currency settlement & rates submodule sync",
              status: "active",
              label: "Execute",
            },
            {
              id: "2026-11-28-ledger-rounding",
              title: "Unified banker's rounding & tail cleanup",
              status: "merged",
              label: "Merged",
            },
          ],
        },
        {
          id: "billing/invoicing",
          group: "billing",
          name: "Invoicing & PDF",
          path: "docs/project/specs/billing/invoicing/spec.md",
          title: "Invoice Generation & PDF Render Pipeline",
          lead: "Governs monthly invoice state transitions, monotonic numbering, and headless print layouts so downloaded and archived copies match byte-for-byte.",
          updatedAt: "Synced on #134",
          contracts: [
            {
              field: "invoice_number",
              rule: "Monotonic per tenant & cycle; voided numbers are never recycled",
              enforcement: "Unique index + sequence lock",
            },
            {
              field: "pdf_asset_url",
              rule: "Binary renders upload to object storage; DB stores content hash and metadata only",
              enforcement: "R2 storage thin adapter",
            },
          ],
          pitfallTitle: "Recorded pitfall: host font fallback breaks invoice column alignment",
          pitfallBody:
            "Server-side PDF rendering must bundle pinned tabular-numeral and CJK fonts rather than relying on host OS defaults.",
          outline: ["Invoice state machine", "Numbering & storage", "Render pitfalls"],
          linkedTrails: [
            {
              id: "invoice-pdf-watermark",
              title: "Invoice PDF pipeline & print-safe acceptance",
              status: "active",
              label: "Accept",
            },
          ],
        },
        {
          id: "sync/webhooks",
          group: "sync",
          name: "Webhook Delivery",
          path: "docs/project/specs/sync/webhooks/spec.md",
          title: "Signed Webhook Delivery & Dead-Letter Replay",
          lead: "Specifies exponential backoff windows, HMAC-SHA256 replay protection headers, and auditable dead-letter batch replay.",
          updatedAt: "Synced on #127",
          contracts: [
            {
              field: "delivery_retry",
              rule: "Up to 7 retries over 24h before moving into read-only dead-letter storage",
              enforcement: "Worker queue policy",
            },
            {
              field: "signature_window",
              rule: "Rejects timestamps skewed beyond ±300 seconds",
              enforcement: "Gateway middleware",
            },
          ],
          pitfallTitle: "Recorded pitfall: never mint a new event_id on replay",
          pitfallBody:
            "Downstream consumers deduplicate by event_id; dead-letter replays must preserve the original event_id and only increment delivery_attempt.",
          outline: ["Backoff & dead-letter", "Signature contract", "Idempotency rules"],
          linkedTrails: [
            {
              id: "webhook-dead-letter-replay",
              title: "Visual replay for webhook dead-letter batches",
              status: "active",
              label: "Execute",
            },
          ],
        },
      ],
    },
    overview: {
      shareBanner: "Read-only share snapshot · No login required · Synced with latest push",
      agentLinkBtn: "Agent Plain-Text URL",
      copyLinkBtn: "Copy Share Link",
      stageLabels: ["Discuss", "Execute", "Accept", "Archive"],
      activeChange: {
        id: "multi-currency-settlement",
        title: "Multi-currency settlement & rates submodule sync",
        topic: "Topic: billing-v3",
        statusLabel: "Accept",
        urgencyLabel: "High",
        branch: "change/multi-currency-settlement",
        submodulesBadge: "2 managed submodules",
        collaborators: ["Lin", "Miao", "Chen"],
        prs: [
          {
            number: 148,
            title: "feat(settlement): lock cycle currency & snapshot fx table",
            state: "open",
            changedFiles: 14,
            additions: 412,
            deletions: 86,
            repoLabel: "Main Repo",
          },
          {
            number: 27,
            title: "feat(rates-engine): expose deterministic snapshot manifest",
            state: "merged",
            changedFiles: 5,
            additions: 138,
            deletions: 19,
            repoLabel: "Submodule rates-engine",
          },
        ],
      },
      summaryHeading: "One-Screen Decision Summary",
      summarySections: [
        {
          label: "Core Mechanism",
          points: [
            "Freezes cycle FX snapshots from the rates-engine submodule at open time—zero network calls on settlement hot paths",
            "Enforces clean pushed main + submodule repos before acceptance and merges submodule PRs prior to advancing pointers",
          ],
        },
        {
          label: "Key Trade-offs & Non-Goals",
          points: [
            "Rejected mid-cycle currency switching to avoid dual-write reversal logic; changes apply cleanly on the next cycle",
            "Closed historical invoices remain untouched without retroactive recalculation",
          ],
        },
        {
          label: "Risks, Irreversible Impact & Recovery",
          points: [
            "Additive fx_snapshot schema only; a single feature toggle falls back to single-currency mode without rolling back migrations",
          ],
        },
        {
          label: "Decisions Needed / Current Assumptions",
          points: [
            "All trade-offs settled; white-box review and live black-box acceptance passed—ready for human sign-off and archive",
          ],
        },
      ],
      docsHeading: "Trail Artifacts",
      docs: [
        {
          file: "summary.md",
          label: "Decision Summary",
          badge: "Aligned",
          kind: "summary",
          bodyTitle: "One-Screen Decision Summary",
          bullets: [],
        },
        {
          file: "requirement.md",
          label: "Requirements",
          kind: "markdown",
          bodyTitle: "Scope Boundaries & Testable Acceptance Criteria",
          bullets: [
            "Goal: Lock USD / EUR / JPY per billing cycle and eliminate external FX flakiness during nightly settlement.",
            "AC-1: Updating tenant currency mid-cycle keeps the active cycle unchanged and switches automatically on next cycle open.",
            "AC-2: Running 100k settlement entries offline resolves 100% from local cycle snapshots.",
            "Negative constraint: Never overwrite closed invoice rates or edit production code in primary workspace.",
          ],
        },
        {
          file: "technical.md",
          label: "Technical Design",
          badge: "Reviewed",
          kind: "markdown",
          bodyTitle: "Core Design & Hot-Path Growth-Bound Audit",
          bullets: [
            "Data bound: fx_rate_snapshot keyed by (cycle_id, base, quote), capped at < 50 rows per billing cycle.",
            "Cross-repo flow: rates-engine submodule exports a deterministic manifest; main repo pins SHA via sync-submodules.",
            "Clean-context review delta: Dropped unnecessary in-memory LRU cache in favor of primary-key covering index.",
          ],
        },
        {
          file: "acceptance.html",
          label: "Black-Box Report",
          badge: "7/7 Passed",
          kind: "acceptance",
          bodyTitle: "Independent Clean-Context Acceptance Verdict",
          bullets: [
            "Booted live service + rates-engine submodule; verified all 7 primary flows and error bounds end to end.",
            "Zoomed close-up UI check: Confirmed tabular-numeral currency alignment on narrow mobile and dark mode.",
            "White-box review status: 0 blockers (P0/P1); 2 minor naming polish items fixed and re-verified on 8f3a1c.",
          ],
        },
      ],
    },
  },
};
