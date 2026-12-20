/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import { Icon } from "@openrin/ui/ssr";
import { Download, Globe } from "lucide";
import { PLATFORM_VECTOR_PATHS, type ProductPlatformOs } from "../lib/platform-icons.ts";

export function PlatformIcon({
  os,
  size = 13,
}: {
  os: ProductPlatformOs;
  size?: number;
}): SsrNode {
  if (os === "web") {
    return <Icon icon={Globe} size={size} class="rin-circle-platform-svg" />;
  }
  if (os === "direct") {
    return <Icon icon={Download} size={size} class="rin-circle-platform-svg" />;
  }
  const vec = PLATFORM_VECTOR_PATHS[os];
  if (!vec) {
    return <Icon icon={Download} size={size} class="rin-circle-platform-svg" />;
  }
  return (
    <svg
      class="rin-circle-platform-svg"
      viewBox={vec.viewBox}
      width={String(size)}
      height={String(size)}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={vec.d} />
    </svg>
  );
}
