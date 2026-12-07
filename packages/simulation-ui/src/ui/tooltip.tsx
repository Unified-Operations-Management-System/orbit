"use client";

import * as TooltipPrimitive from "@radix-ui/react-tooltip";

export type TooltipProviderProps = TooltipPrimitive.TooltipProviderProps;
export type TooltipContentProps = TooltipPrimitive.TooltipContentProps;

export function TooltipProvider({
  children,
  ...props
}: TooltipPrimitive.TooltipProviderProps) {
  return (
    <TooltipPrimitive.Provider
      delayDuration={450}
      skipDelayDuration={200}
      disableHoverableContent
      {...props}
    >
      {children}
    </TooltipPrimitive.Provider>
  );
}

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  children,
  className = "",
  sideOffset = 6,
  ...props
}: TooltipPrimitive.TooltipContentProps) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        collisionPadding={8}
        className={`z-50 max-w-64 rounded-md bg-neutral-900 px-2.5 py-1.5 text-xs leading-relaxed text-white opacity-0 shadow-lg transition-opacity data-[state=delayed-open]:opacity-100 data-[state=instant-open]:opacity-100 ${className}`}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="fill-neutral-900" width={10} height={5} />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
