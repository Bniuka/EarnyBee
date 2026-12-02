"use client";

/**
 * Uses crisp native browser scrolling (`scroll-behavior: smooth` in globals.css)
 * instead of JS wheel-hijacking so trackpad/mouse scrolling responds at locked 60fps.
 */
export function SmoothScrollProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
