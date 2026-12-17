import { Check, Compass, GitBranch, GitPullRequest, X } from "lucide-react";
import { Avatar, AvatarFallback } from "@open-folio/ui/components/ui/avatar";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@open-folio/ui/components/ui/card";
import { Separator } from "@open-folio/ui/components/ui/separator";
import { avatarHueStyle, initialOf } from "@open-folio/ui/lib/avatar-hue";

export function RecipesSection() {
  return (
    <div className="flex flex-col gap-12">
      {/* Do & Don't */}
      <section id="guidelines" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Do & Don&apos;t</h2>
          <p className="type-body text-foreground-secondary">
            将 <code className="type-mono">DESIGN.md</code> 最易漂移的四条硬护栏可视化对照。
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>
                <span className="inline-flex items-center gap-2 text-success">
                  <Check className="size-4" />
                  Do · 每组仅一个陶土主按钮
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button variant="outline">取消</Button>
              <Button>验证并添加</Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <span className="inline-flex items-center gap-2 text-destructive">
                  <X className="size-4" />
                  Don&apos;t · 并排堆叠多个主强调按钮
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button>取消</Button>
              <Button>验证并添加</Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <span className="inline-flex items-center gap-2 text-success">
                  <Check className="size-4" />
                  Do · 无框发丝线列表与 6px 轻量筛选 Chip
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                  与我相关
                </span>
                <span className="inline-flex items-center gap-1 rounded-sm bg-fill-selected px-2 py-0.5 text-xs text-foreground-secondary">
                  #重构
                </span>
              </div>
              <div className="flex flex-col divide-y divide-border">
                <div className="flex items-center justify-between py-2 text-[13.5px]">
                  <span className="font-medium">重构前端底座为 Tailwind v4</span>
                  <Badge variant="accent">执行中</Badge>
                </div>
                <div className="flex items-center justify-between py-2 text-[13.5px]">
                  <span className="font-medium">恢复 SpecTrail v2 工作台</span>
                  <Badge variant="success">已合入</Badge>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <span className="inline-flex items-center gap-2 text-destructive">
                  <X className="size-4" />
                  Don&apos;t · 粗边框套卡片 + 全大写标题 + 胶囊 Chip
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 opacity-80">
              <div className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
                STANDALONE CHANGES
              </div>
              <div className="rounded-xl border border-input bg-surface-subtle p-3">
                <span className="inline-flex rounded-full border border-input bg-background px-2.5 py-0.5 text-xs">
                  #重构
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Recipe & Scoped Dark Band */}
      <section id="recipes" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">工作台配方与局部暗色区块</h2>
          <p className="type-body text-foreground-secondary">
            完全由上述 Token 与标准组件组合而成；下方右侧区块通过 <code className="type-mono">className=&quot;dark&quot;</code> 局部验证深色映射。
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="min-w-0">
            <WorkbenchRecipeSurface title="浅色工作面（默认）" />
          </div>
          <div className="dark min-w-0 rounded-2xl">
            <WorkbenchRecipeSurface title="局部暗色工作面（.dark）" />
          </div>
        </div>
      </section>
    </div>
  );
}

function WorkbenchRecipeSurface({ title }: { title: string }) {
  return (
    <div className="overflow-hidden rounded-2xl bg-window p-3 text-foreground">
      <div className="rounded-xl bg-background p-4 shadow-surface">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Compass className="size-4 text-primary" />
            <span className="type-card-title">{title}</span>
          </div>
          <Badge variant="accent">进行中</Badge>
        </div>
        <p className="mt-1 type-caption text-muted-foreground">
          里程碑：完成 OpenFolio v2 核心工作台、只读分享与长期服务部署
        </p>
        <Separator className="my-3" />
        <div className="flex flex-col gap-1">
          {[
            { name: "重构前端底座为 shadcn + DESIGN.md", id: "frontend-shadcn-foundation", stage: "执行", tone: "accent" as const, author: "林知远" },
            { name: "恢复并适配 SpecTrail v2 工作台", id: "workbench-v2", stage: "已合入", tone: "success" as const, author: "陈一" },
          ].map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-accent"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-[13.5px] font-medium text-foreground">
                  {row.name}
                </span>
                <span className="flex items-center gap-2 type-caption text-muted-foreground">
                  <code className="type-mono">{row.id}</code>
                  <GitBranch className="size-3" />
                  <span>develop</span>
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant={row.tone}>{row.stage}</Badge>
                <GitPullRequest className="size-3.5 text-muted-foreground" />
                <Avatar size="xs">
                  <AvatarFallback
                    className="of-avatar-tint"
                    style={avatarHueStyle(row.author)}
                  >
                    {initialOf(row.author)}
                  </AvatarFallback>
                </Avatar>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
