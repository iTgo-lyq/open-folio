"use client";
import { useWorkspace } from "./context";
import { TrailDetail } from "./trail-detail";
import { TrailsDirectory } from "./trails-directory";

export default function Trails() {
  const { q } = useWorkspace();
  return q.trail ? <TrailDetail trailRef={q.trail} /> : <TrailsDirectory />;
}
