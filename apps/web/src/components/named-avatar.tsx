"use client";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@open-folio/ui/components/ui/avatar";
import { avatarHueStyle, initialOf } from "@open-folio/ui/lib/avatar-hue";

export function NamedAvatar({
  name,
  title,
  src,
  shape = "circle",
  size = "default",
  className,
}: {
  name: string;
  title?: string;
  src?: string | null;
  shape?: "circle" | "square";
  size?: "xs" | "sm" | "default" | "lg" | "xl";
  className?: string;
}) {
  return (
    <Avatar
      shape={shape}
      size={size}
      title={title}
      className={className}
      aria-hidden="true"
    >
      {src ? <AvatarImage src={src} alt={name} /> : null}
      <AvatarFallback
        className={shape === "square" ? "of-avatar-square" : "of-avatar-tint"}
        style={avatarHueStyle(name)}
      >
        {initialOf(name)}
      </AvatarFallback>
    </Avatar>
  );
}
