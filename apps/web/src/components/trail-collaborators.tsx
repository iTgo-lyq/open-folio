"use client";
import { useId } from "react";
import { X } from "lucide-react";
import {
  AvatarGroup,
  AvatarGroupCount,
} from "@open-folio/ui/components/ui/avatar";
import { Button } from "@open-folio/ui/components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "@open-folio/ui/components/ui/popover";
import { cn } from "@open-folio/ui/lib/utils";
import type { TrailRecord } from "@/lib/model";
import { NamedAvatar } from "./named-avatar";

export function TrailCollaborators({
  trail,
  variant = "default",
}: {
  trail: TrailRecord;
  variant?: "default" | "avatars";
}) {
  const heading = useId();
  const members = trail.collaborators.length
    ? trail.collaborators
    : trail.creator
      ? [trail.creator]
      : [];
  const compact = variant === "avatars";
  if (!members.length) {
    return (
      <span
        className={cn("text-muted-foreground", compact && "w-5 text-center")}
      >
        —
      </span>
    );
  }

  // A compact stack never exceeds three circles, so one large team cannot widen the column.
  const shown = compact && members.length > 3 ? 2 : 3;
  const hidden = members.length - shown;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "h-auto min-h-8 max-w-full gap-1.5 px-1.5 py-0.5",
              compact && "-m-[7px] max-w-none",
            )}
            aria-label={`查看 ${members.length} 位协作者：${trail.title}`}
            onClick={(e) => e.stopPropagation()}
          />
        }
      >
        <AvatarGroup className={cn("shrink-0", compact && "-space-x-1")}>
          {members.slice(0, shown).map((member, i) => (
            <NamedAvatar
              key={i}
              name={member.name}
              title={compact ? member.name : undefined}
              size="xs"
            />
          ))}
          {compact && hidden > 0 && (
            <AvatarGroupCount className="size-5 text-[10px]">
              +{hidden}
            </AvatarGroupCount>
          )}
        </AvatarGroup>
        {compact ? null : hidden > 0 ? (
          <span className="min-w-[22px] text-[11px] font-semibold">
            +{hidden}
          </span>
        ) : members.length === 1 ? (
          <span className="truncate text-xs leading-normal">
            {members[0].name}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[312px] max-w-[calc(100vw-40px)] gap-0 p-3"
        aria-labelledby={heading}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <strong id={heading} className="text-[13.5px] font-semibold">
            协作者{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {members.length}
            </span>
          </strong>
          <PopoverClose
            render={
              <Button variant="ghost" size="icon-sm" aria-label="关闭协作者" />
            }
          >
            <X aria-hidden="true" />
          </PopoverClose>
        </div>
        <p className="mt-1 mb-3 text-xs text-muted-foreground">
          创建者排第一，其余为参与推进的成员
        </p>
        <ul
          aria-label="完整协作者名单"
          className="m-0 max-h-[min(296px,calc(var(--available-height,400px)-100px))] list-none overflow-y-auto overscroll-contain p-0"
        >
          {members.map((member, i) => (
            <li
              key={i}
              className="flex items-center gap-2.5 border-t-[0.5px] border-border px-0.5 py-2.5"
            >
              <NamedAvatar name={member.name} size="sm" />
              <span className="min-w-0 flex-1 break-words">
                <strong className="block text-[13px] font-medium">
                  {member.name}
                </strong>
                {member.login && (
                  <small className="block text-[11px] text-muted-foreground">
                    @{member.login}
                  </small>
                )}
              </span>
              <span className="text-[11px] whitespace-nowrap text-foreground-secondary">
                {i === 0 && trail.creator ? "创建者" : "参与推进"}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
