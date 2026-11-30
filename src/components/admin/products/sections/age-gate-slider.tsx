"use client";

import { useId, useRef } from "react";
import { useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";
import {
  AGE_GATE_HANDLES,
  AGE_LINE_AGES,
  ageToFraction,
  dragHandleFor,
  fractionToAge,
  handleBounds,
  keyTargetAge,
  moveHandle,
  setSoftEnd,
  summarizeAgeGate,
  zoneOf,
  type AgeGate,
  type AgeGateEnd,
  type AgeGateHandle,
} from "../age-gate";

/**
 * **The age gate on a number line**: the core range a product is made for, an
 * optional soft zone at either end, and everything beyond it out.
 *
 * A prototype the owner is trying before deciding the model behind it, so it
 * stays in the app rather than in SOG-UI: the library takes a construct once it
 * is settled, with its states in the demo and a ruling behind it, and this one
 * is here to get that ruling.
 *
 * **Each age is a point, and a handle stands on its age's point**, right above
 * the label. A range runs from one handle's point to the other's, so a
 * one-year core puts both its handles on the same point; a press there is
 * settled by which way the drag goes (`dragHandleFor`), while the keyboard
 * reaches each handle as its own slider.
 *
 * **A soft zone is added with the checkbox under its end, not by dragging a
 * handle off the core.** A handle resting on the core's edge to mean "none"
 * would put two handles on one spot and make "no soft zone" a position a
 * keyboard user has to find; a checkbox says the choice in words and leaves
 * every handle on the line a real age.
 *
 * The line is drawn in the tone grammar's control colours: the core is act, the
 * pressed fill a native range control gives its chosen span; a soft zone is the
 * same act as a dashed edge around the well, so it reads as part of the gate
 * without claiming the core's weight; out is the bare well, edged in the quiet
 * ink like an unticked checkbox, since the lifted ground alone sits too close
 * to the card's to be found. The numbers never
 * depend on the drawing: the sliders announce their own ages, and the summary
 * under the line states the whole gate in words.
 */
export function AgeGateSlider({
  gate,
  onChange,
  labelId,
}: {
  gate: AgeGate;
  /** The gate after one move or toggle; `ageGateWrites` turns it into fields. */
  onChange: (gate: AgeGate) => void;
  /** The field label naming the whole control. */
  labelId: string;
}) {
  const t = useTranslations("admin.products.ageGate");
  const summaryId = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  const handleEls = useRef(new Map<AgeGateHandle, HTMLDivElement>());
  // The drag in progress: the handle pressed, and the one it moves once the
  // first move has decided between handles stacked on one point.
  const drag = useRef<{ pressed: AgeGateHandle; moving: AgeGateHandle | null } | null>(
    null,
  );
  const summary = summarizeAgeGate(gate);

  // Only the handles that exist: a hard end has no soft handle to draw. In line
  // order, so Tab walks the line left to right; a core handle is stacked above
  // a soft one by z-index instead, where their hit areas meet.
  const handles = AGE_GATE_HANDLES.flatMap((handle) => {
    const age = gate[handle];
    return age === null ? [] : [{ handle, age }];
  });

  function move(handle: AgeGateHandle, age: number) {
    const next = moveHandle(gate, handle, age);
    if (next[handle] !== gate[handle]) onChange(next);
  }

  function ageAtPointer(clientX: number): number {
    const track = trackRef.current;
    if (!track) throw new Error("The age line is not mounted");
    const rect = track.getBoundingClientRect();
    return fractionToAge((clientX - rect.left) / rect.width);
  }

  function dragTo(clientX: number) {
    const current = drag.current;
    if (!current) return;
    const age = ageAtPointer(clientX);
    if (current.moving === null) {
      current.moving = dragHandleFor(gate, current.pressed, age);
      if (current.moving === null) return;
      // Focus follows the handle the drag took, so the arrow keys carry on
      // with it.
      handleEls.current.get(current.moving)?.focus();
    }
    move(current.moving, age);
  }

  const segments: {
    key: string;
    from: number;
    to: number;
    zone: "core" | "soft";
  }[] = [
    ...(gate.softMin === null
      ? []
      : [{ key: "soft-below", from: gate.softMin, to: gate.coreMin, zone: "soft" as const }]),
    { key: "core", from: gate.coreMin, to: gate.coreMax, zone: "core" },
    ...(gate.softMax === null
      ? []
      : [{ key: "soft-above", from: gate.coreMax, to: gate.softMax, zone: "soft" as const }]),
  ];

  const softEnds: { end: AgeGateEnd; on: boolean }[] = [
    { end: "below", on: gate.softMin !== null },
    { end: "above", on: gate.softMax !== null },
  ];

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={summaryId}
      className="space-y-3"
    >
      {/* The first and last ages stand on the line's very ends, so side
          padding of half a handle's width keeps their handles' hit areas and
          labels inside the card. Not selectable, so a drag that strays off a handle moves it rather
          than selecting the ages under the line. */}
      <div className="select-none px-3">
        <div ref={trackRef} className="relative h-10">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 rounded-full border border-muted-foreground bg-lifted"
          />
          {segments.map(({ key, from, to, zone }) => {
            const left = ageToFraction(from);
            const right = ageToFraction(to);
            return (
              <div
                key={key}
                aria-hidden="true"
                className={cn(
                  "absolute top-1/2 h-3 -translate-y-1/2",
                  zone === "core"
                    ? "rounded-sm bg-act"
                    : "rounded-sm border-2 border-dashed border-act bg-lifted",
                )}
                style={{
                  left: `${left * 100}%`,
                  width: `${(right - left) * 100}%`,
                }}
              />
            );
          })}
          {handles.map(({ handle, age }) => {
            const { min, max } = handleBounds(gate, handle);
            const core = handle === "coreMin" || handle === "coreMax";
            return (
              <div
                key={handle}
                ref={(el) => {
                  if (!el) return;
                  handleEls.current.set(handle, el);
                  return () => {
                    handleEls.current.delete(handle);
                  };
                }}
                role="slider"
                tabIndex={0}
                aria-label={t(`handles.${handle}`)}
                aria-orientation="horizontal"
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={age}
                aria-valuetext={t("valueText", { age })}
                className={cn(
                  "absolute top-0 flex h-10 w-6 -translate-x-1/2 cursor-grab touch-none items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act active:cursor-grabbing",
                  core ? "z-20" : "z-10",
                )}
                style={{ left: `${ageToFraction(age) * 100}%` }}
                onKeyDown={(e) => {
                  const target = keyTargetAge(gate, handle, e.key);
                  if (target === null) return;
                  e.preventDefault();
                  move(handle, target);
                }}
                onPointerDown={(e) => {
                  // The primary button alone drags; a right-click opens the
                  // context menu and leaves the handle where it is.
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  e.currentTarget.focus();
                  drag.current = { pressed: handle, moving: null };
                }}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  dragTo(e.clientX);
                }}
                onLostPointerCapture={() => {
                  drag.current = null;
                }}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "w-3 rounded-full",
                    core
                      ? "h-8 border-2 border-card bg-act"
                      : "h-6 border-2 border-act bg-card",
                  )}
                />
              </div>
            );
          })}
        </div>
        {/* The ages, each centred under its point. Hidden from assistive tech,
            which hears each handle's own age and the summary instead. */}
        <div aria-hidden="true" className="relative h-4">
          {AGE_LINE_AGES.map((age) => (
            <span
              key={age}
              className={cn(
                "absolute top-0 -translate-x-1/2 text-xs tabular-nums",
                zoneOf(gate, age) === "core"
                  ? "font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              style={{ left: `${ageToFraction(age) * 100}%` }}
            >
              {age}
            </span>
          ))}
        </div>
      </div>

      <p id={summaryId} className="text-sm">
        {t("summary", {
          core:
            summary.core.kind === "range"
              ? t("core.range", { min: summary.core.min, max: summary.core.max })
              : t("core.single", { age: summary.core.age }),
          below: t(`below.${summary.below.kind}`, { age: summary.below.age }),
          above: t(`above.${summary.above.kind}`, { age: summary.above.age }),
        })}
      </p>

      <div
        aria-hidden="true"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-5 rounded-sm bg-act" />
          {t("legend.core")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-5 rounded-sm border-2 border-dashed border-act bg-lifted" />
          {t("legend.soft")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-5 rounded-sm border border-muted-foreground bg-lifted" />
          {t("legend.out")}
        </span>
      </div>

      {/* One toggle under each end of the line, so the left one adds the zone
          on the left. */}
      <div className="flex flex-wrap justify-between gap-x-6 gap-y-2">
        {softEnds.map(({ end, on }) => (
          <label
            key={end}
            className="inline-flex cursor-pointer items-center gap-2 text-sm"
          >
            <Checkbox
              checked={on}
              onChange={(e) => onChange(setSoftEnd(gate, end, e.target.checked))}
            />
            {t(`softToggle.${end}`)}
          </label>
        ))}
      </div>
    </div>
  );
}
