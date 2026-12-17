import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Filter,
  Kanban,
  KeyRound,
  LayoutList,
  Plus,
  RefreshCw,
  TriangleAlert,
  Unlink,
  X,
} from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@open-folio/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@open-folio/ui/components/ui/alert-dialog";
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@open-folio/ui/components/ui/avatar";
import { Badge } from "@open-folio/ui/components/ui/badge";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@open-folio/ui/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@open-folio/ui/components/ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@open-folio/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@open-folio/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@open-folio/ui/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@open-folio/ui/components/ui/field";
import { Input } from "@open-folio/ui/components/ui/input";
import { Label } from "@open-folio/ui/components/ui/label";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import { Separator } from "@open-folio/ui/components/ui/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@open-folio/ui/components/ui/sheet";
import { Skeleton } from "@open-folio/ui/components/ui/skeleton";
import { Spinner } from "@open-folio/ui/components/ui/spinner";
import { Switch } from "@open-folio/ui/components/ui/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@open-folio/ui/components/ui/tabs";
import { Textarea } from "@open-folio/ui/components/ui/textarea";
import { toast } from "@open-folio/ui/components/ui/toast";
import { Toggle } from "@open-folio/ui/components/ui/toggle";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@open-folio/ui/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@open-folio/ui/components/ui/tooltip";
import { avatarHueStyle, initialOf } from "@open-folio/ui/lib/avatar-hue";
import { StateMatrix, previewState } from "./state-matrix";

const BUTTON_VARIANTS = [
  "default",
  "outline",
  "secondary",
  "ghost",
  "destructive",
  "link",
] as const;

const BADGE_VARIANTS = [
  { variant: "secondary", label: "未开始" },
  { variant: "accent", label: "进行中" },
  { variant: "success", label: "已合入" },
  { variant: "warning", label: "待合入" },
  { variant: "destructive", label: "已取消" },
  { variant: "outline", label: "v1.1.0" },
  { variant: "default", label: "主标签" },
] as const;

export function ComponentsDemoSection() {
  const [view, setView] = useState("grouped");
  const [mineOnly, setMineOnly] = useState(false);
  const [focusMode, setFocusMode] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [menuView, setMenuView] = useState("grouped");
  const [selectedTags, setSelectedTags] = useState<string[]>(["重构"]);

  return (
    <div className="flex flex-col gap-12">
      {/* Actions */}
      <section id="actions" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Actions</h2>
          <p className="type-body text-foreground-secondary">
            统一控件高度（32px 默认 / 28px 紧凑 / 36px 大号），按钮加载态使用 <code className="type-mono">Spinner</code> + <code className="type-mono">disabled</code> 组合。
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Button · 变体与状态矩阵</CardTitle>
            <CardDescription>
              陶土主按钮每组最多一个；轮廓按钮用于常规次操作；幽灵按钮用于工具栏与轻量入口。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            <StateMatrix
              rows={BUTTON_VARIANTS}
              states={["default", "hover", "focus", "active", "disabled", "loading"]}
              render={(variant, state) => (
                <Button
                  variant={variant}
                  disabled={state === "disabled" || state === "loading"}
                  {...previewState(state)}
                >
                  {state === "loading" && <Spinner data-icon="inline-start" />}
                  保存更改
                </Button>
              )}
            />
            <Separator />
            <div className="flex flex-wrap items-center gap-2.5">
              <Button size="xs" variant="outline">
                XS 24px
              </Button>
              <Button size="sm" variant="outline">
                <Plus data-icon="inline-start" />
                SM 28px
              </Button>
              <Button size="default">
                <Plus data-icon="inline-start" />
                Default 32px
              </Button>
              <Button size="lg">LG 36px</Button>
              <Button variant="ghost" size="icon-sm" aria-label="刷新中心仓库">
                <RefreshCw />
              </Button>
              <Button variant="outline" size="icon" aria-label="筛选">
                <Filter />
              </Button>
              <Button variant="outline" className="max-w-40">
                <span className="truncate">超长按钮标题截断回归验证文本</span>
              </Button>
            </div>
          </CardContent>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Badge · 状态语义</CardTitle>
              <CardDescription>
                使用语义变体表达状态，禁止使用原始 Tailwind 调色板类。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2">
              {BADGE_VARIANTS.map((b) => (
                <Badge key={b.variant} variant={b.variant}>
                  {b.label}
                </Badge>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Toggle & ToggleGroup</CardTitle>
              <CardDescription>
                Base UI 数组值契约，分段轨道用于 2–5 个互斥选项切换。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <ToggleGroup
                value={[view]}
                onValueChange={(next) => next[0] && setView(next[0])}
                aria-label="视图切换"
              >
                <ToggleGroupItem value="grouped">
                  <LayoutList />
                  关联视图
                </ToggleGroupItem>
                <ToggleGroupItem value="board">
                  <Kanban />
                  阶段看板
                </ToggleGroupItem>
              </ToggleGroup>
              <Toggle
                variant="outline"
                size="sm"
                pressed={mineOnly}
                onPressedChange={setMineOnly}
              >
                与我相关
              </Toggle>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Inputs */}
      <section id="inputs" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Inputs & Fields</h2>
          <p className="type-body text-foreground-secondary">
            表单统一使用 <code className="type-mono">FieldGroup</code> + <code className="type-mono">Field</code>，校验错误同步 <code className="type-mono">data-invalid</code> 与 <code className="type-mono">aria-invalid</code>。
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Input · 状态矩阵</CardTitle>
            <CardDescription>与 32px 按钮保持同一水平基线，聚焦呈现陶土内描边与柔光环。</CardDescription>
          </CardHeader>
          <CardContent>
            <StateMatrix
              rows={["input"] as const}
              states={["default", "focus", "disabled", "invalid"]}
              render={(_, state) => (
                <Input
                  placeholder="https://github.com/owner/repo"
                  defaultValue={state === "invalid" ? "not-a-valid-url" : undefined}
                  aria-invalid={state === "invalid" || undefined}
                  {...previewState(state)}
                  className="min-w-44"
                />
              )}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Field · 表单组合与开关</CardTitle>
            <CardDescription>包含正常、多行说明、错误与禁用边界态。</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6 md:grid-cols-2">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="demo-repo">仓库地址</FieldLabel>
                <Input
                  id="demo-repo"
                  placeholder="https://github.com/iTgo-lyq/open-folio"
                />
                <FieldDescription>
                  检查集成分支中的 .spectrail/workflow.json。
                </FieldDescription>
              </Field>
              <Field data-invalid="true">
                <FieldLabel htmlFor="demo-token">GitHub Token</FieldLabel>
                <Input
                  id="demo-token"
                  type="password"
                  defaultValue="ghp_invalid"
                  aria-invalid="true"
                />
                <FieldError>Token 权限不足，需要 Contents 与 Pull requests 只读权限。</FieldError>
              </Field>
              <Field data-disabled="true">
                <FieldLabel htmlFor="demo-branch">集成分支</FieldLabel>
                <Input id="demo-branch" value="develop" disabled />
              </Field>
            </FieldGroup>

            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="demo-notes">探索备注</FieldLabel>
                <Textarea
                  id="demo-notes"
                  placeholder="记录设计决策与验证结论…"
                />
              </Field>
              <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-subtle px-3.5 py-2.5 shadow-[inset_0_0_0_0.5px_var(--border)]">
                <div className="flex flex-col gap-0.5">
                  <Label htmlFor="demo-focus">专注阅读模式</Label>
                  <span className="type-caption text-muted-foreground">
                    收起目录侧栏与右侧 TOC，仅保留正文。
                  </span>
                </div>
                <Switch
                  id="demo-focus"
                  checked={focusMode}
                  onCheckedChange={setFocusMode}
                />
              </div>
            </FieldGroup>
          </CardContent>
        </Card>
      </section>

      {/* Navigation & Layout */}
      <section id="layout" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Navigation & Data Display</h2>
          <p className="type-body text-foreground-secondary">
            Tabs、Card、Collapsible、Separator 与按名稳定取色的 Avatar。
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Tabs · 分段槽与陶土底线</CardTitle>
              <CardAction>
                <Badge variant="accent">2 种变体</Badge>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <Tabs defaultValue="active">
                <TabsList>
                  <TabsTrigger value="active">进行中 (4)</TabsTrigger>
                  <TabsTrigger value="archive">历史归档 (18)</TabsTrigger>
                </TabsList>
                <TabsContent value="active" className="rounded-lg bg-surface-subtle p-3">
                  按 Topic 分组展示进行中的 Change 与 Spike。
                </TabsContent>
                <TabsContent value="archive" className="rounded-lg bg-surface-subtle p-3">
                  按归档日期倒序回溯历史交付记录。
                </TabsContent>
              </Tabs>
              <Tabs defaultValue="spec">
                <TabsList variant="line">
                  <TabsTrigger value="spec">Specs 文档</TabsTrigger>
                  <TabsTrigger value="diff">关联变更</TabsTrigger>
                </TabsList>
                <TabsContent value="spec" className="pt-1 text-foreground-secondary">
                  底线变体以 2px 陶土强调线标识当前阅读标签。
                </TabsContent>
                <TabsContent value="diff" className="pt-1 text-foreground-secondary">
                  关联的最近 5 项 Trails 反向链接。
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Avatar & Collapsible</CardTitle>
              <CardDescription>
                按名称稳定取色（不加载外链图），支持圆形协作者与方形仓库字标。
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="flex flex-wrap items-center gap-3">
                <AvatarGroup>
                  {["林知远", "陈一", "周屿"].map((name) => (
                    <Avatar key={name} size="sm">
                      <AvatarFallback
                        className="of-avatar-tint"
                        style={avatarHueStyle(name)}
                      >
                        {initialOf(name)}
                      </AvatarFallback>
                    </Avatar>
                  ))}
                  <AvatarGroupCount>+2</AvatarGroupCount>
                </AvatarGroup>
                <Separator orientation="vertical" className="h-5" />
                {["open-folio", "spec-trail", "design-kit"].map((repo) => (
                  <Avatar key={repo} shape="square" size="default">
                    <AvatarFallback
                      className="of-avatar-square"
                      style={avatarHueStyle(repo)}
                    >
                      {initialOf(repo)}
                    </AvatarFallback>
                  </Avatar>
                ))}
              </div>
              <Collapsible open={collapsed} onOpenChange={setCollapsed}>
                <CollapsibleTrigger
                  render={
                    <Button variant="ghost" size="sm" className="px-2">
                      {collapsed ? (
                        <ChevronDown data-icon="inline-start" />
                      ) : (
                        <ChevronRight data-icon="inline-start" />
                      )}
                      已停止追踪的仓库（2）
                    </Button>
                  }
                />
                <CollapsibleContent className="mt-2 rounded-lg bg-surface-subtle p-3 text-xs text-foreground-secondary">
                  <div className="flex items-center justify-between py-1">
                    <span>acme/legacy-docs</span>
                    <Button size="xs" variant="outline">
                      恢复追踪
                    </Button>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </CardContent>
            <CardFooter className="justify-between">
              <span className="type-caption text-muted-foreground">
                卡片页脚使用 0.5px 顶部分隔线
              </span>
              <Button size="sm" variant="outline">
                查看详情
              </Button>
            </CardFooter>
          </Card>
        </div>
      </section>

      {/* Feedback */}
      <section id="feedback" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Feedback</h2>
          <p className="type-body text-foreground-secondary">
            柔色无框 Alert、毛玻璃 Base UI Toast、Empty、Spinner 与 Skeleton。
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Alert>
            <RefreshCw />
            <AlertTitle>正在发现仓库</AlertTitle>
            <AlertDescription>已检查 12 个仓库，发现 3 个接入 SpecTrail v2。</AlertDescription>
          </Alert>
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>部分仓库权限暂无法确认</AlertTitle>
            <AlertDescription>等待平台限流解除后可继续发现。</AlertDescription>
            <AlertAction>
              <Button size="xs" variant="outline">
                继续发现
              </Button>
            </AlertAction>
          </Alert>
          <Alert variant="success">
            <AlertTitle>仓库接入校验通过</AlertTitle>
            <AlertDescription>已识别集成分支 develop 与文档仓配置。</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>当前 Token 已失效</AlertTitle>
            <AlertDescription>请重新绑定具备只读权限的 Fine-grained Token。</AlertDescription>
          </Alert>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Toast & Loading States</CardTitle>
              <CardDescription>点击触发真实 Base UI 底部毛玻璃提示。</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => toast.add({ title: "已复制当前 Token" })}
                >
                  默认提示
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    toast.add({ title: "已重命名绑定", type: "success" })
                  }
                >
                  成功提示
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    toast.add({ title: "无法连接中心仓库", type: "error" })
                  }
                >
                  错误提示
                </Button>
              </div>
              <Separator />
              <div className="flex items-center gap-3">
                <Spinner />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3 w-3/5" />
                  <Skeleton className="h-3 w-2/5" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="py-2">
              <Empty className="py-8">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FileText />
                  </EmptyMedia>
                  <EmptyTitle>还没有已实现的 Specs</EmptyTitle>
                  <EmptyDescription>
                    当前仓库的 docs/project/specs 下尚未收录能力文档。
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="sm" variant="outline">
                    查看 Trails
                  </Button>
                </EmptyContent>
              </Empty>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Overlays */}
      <section id="overlays" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 className="type-page-title text-foreground">Overlays</h2>
          <p className="type-body text-foreground-secondary">
            实底大圆角 Dialog/AlertDialog，毛玻璃 Sheet/Popover/DropdownMenu，深炭高对比 Tooltip。
          </p>
        </div>

        <Card>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Dialog>
              <DialogTrigger render={<Button variant="outline">打开 Dialog</Button>} />
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>重命名 Token</DialogTitle>
                  <DialogDescription>
                    名称仅用于区分多个 Token，不影响权限与仓库发现。
                  </DialogDescription>
                </DialogHeader>
                <Field>
                  <FieldLabel htmlFor="dialog-label">名称</FieldLabel>
                  <Input id="dialog-label" defaultValue="日常阅读" />
                </Field>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline">取消</Button>} />
                  <DialogClose render={<Button>保存</Button>} />
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <AlertDialog>
              <AlertDialogTrigger
                render={<Button variant="destructive">解绑 Token（AlertDialog）</Button>}
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>解绑「日常阅读」？</AlertDialogTitle>
                  <AlertDialogDescription>
                    解绑后所有设备将停止使用此 Token，之后可以随时重新添加。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>取消</AlertDialogCancel>
                  <AlertDialogAction variant="destructive">
                    确认解绑
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            <Sheet>
              <SheetTrigger render={<Button variant="outline">打开毛玻璃 Sheet</Button>} />
              <SheetContent side="right">
                <SheetHeader>
                  <SheetTitle>文档原文</SheetTitle>
                  <SheetDescription>docs/project/specs/ui-kit/spec.md · 4a3b015</SheetDescription>
                </SheetHeader>
                <div className="flex-1 overflow-auto px-5 pb-6">
                  <pre className="type-mono rounded-lg bg-surface-subtle p-3.5 text-foreground shadow-[inset_0_0_0_0.5px_var(--border)]">
                    {`# 共享 UI 组件库\n\n基于 Tailwind v4 + shadcn (base-nova) + DESIGN.md。`}
                  </pre>
                </div>
              </SheetContent>
            </Sheet>

            <Popover>
              <PopoverTrigger render={<Button variant="outline">同步状态 Popover</Button>} />
              <PopoverContent>
                <PopoverHeader>
                  <PopoverTitle>读取来源</PopoverTitle>
                  <PopoverDescription>
                    develop · 4a3b015 · 刚刚同步
                  </PopoverDescription>
                </PopoverHeader>
                <div className="flex justify-end">
                  <PopoverClose render={<Button size="sm" variant="outline">关闭</Button>} />
                </div>
              </PopoverContent>
            </Popover>

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="outline">
                    <Filter data-icon="inline-start" />
                    筛选菜单
                  </Button>
                }
              />
              <DropdownMenuContent align="start">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>视图</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={menuView} onValueChange={setMenuView}>
                    <DropdownMenuRadioItem value="grouped">关联视图</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="board">阶段看板</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>标签</DropdownMenuLabel>
                  {["重构", "新功能", "体验"].map((tag) => (
                    <DropdownMenuCheckboxItem
                      key={tag}
                      checked={selectedTags.includes(tag)}
                      closeOnClick={false}
                      onCheckedChange={(checked) =>
                        setSelectedTags((prev) =>
                          checked ? [...prev, tag] : prev.filter((t) => t !== tag),
                        )
                      }
                    >
                      {tag}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onClick={() => toast.add({ title: "已复制阅读链接" })}
                  >
                    <Copy />
                    复制链接
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive">
                    <Unlink />
                    解绑 Token
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label="绑定 Token">
                    <KeyRound />
                  </Button>
                }
              />
              <TooltipContent>绑定 GitHub Token</TooltipContent>
            </Tooltip>

            <Sheet>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <SheetTrigger
                      render={
                        <Button variant="ghost" size="icon-sm" aria-label="快速关闭示例">
                          <X />
                        </Button>
                      }
                    />
                  }
                />
                <TooltipContent>复合触发器（Tooltip + Sheet）</TooltipContent>
              </Tooltip>
              <SheetContent side="right" showCloseButton={false}>
                <SheetHeader>
                  <SheetTitle>链式 render 触发示例</SheetTitle>
                  <SheetDescription>验证 Base UI Tooltip + Sheet 复合触发。</SheetDescription>
                </SheetHeader>
                <div className="px-5 pb-6">
                  <SheetClose render={<Button variant="outline">关闭抽屉</Button>} />
                </div>
              </SheetContent>
            </Sheet>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
