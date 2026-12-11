import {
  pointerWithin,
  rectIntersection,
  type ClientRect,
  type CollisionDetection,
} from "@dnd-kit/core";

/** Whether `inner` lies wholly inside `outer`. */
function contains(outer: ClientRect, inner: ClientRect): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.left + inner.width <= outer.left + outer.width &&
    inner.top + inner.height <= outer.top + outer.height
  );
}

/**
 * The board's collision detection: the zone under the pointer, and of zones
 * nested one inside another, the innermost.
 *
 * A lane may hold a zone of its own — a date's waitlist inside the date — and
 * the pointer over that zone is over the lane around it too. dnd-kit's
 * default answers by overlap, which knows nothing of nesting, so the lane
 * could win a drop aimed at the zone inside it. Here every zone the pointer is
 * within is a hit, and the one wanted is the hit contained in every other —
 * the smallest, failing exact containment. With no zone under the pointer (a
 * card let go in the gap between two lanes) it falls back to the overlap
 * dnd-kit would have used, so a board with no nested zone drops where it
 * always did.
 */
export const innermostCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  if (hits.length === 0) return rectIntersection(args);
  if (hits.length === 1) return hits;

  const rectOf = (id: string | number) => args.droppableRects.get(id);
  const area = (rect: ClientRect | undefined) =>
    rect === undefined ? Number.POSITIVE_INFINITY : rect.width * rect.height;

  const innermost = hits.find((hit) => {
    const rect = rectOf(hit.id);
    if (rect === undefined) return false;
    return hits.every((other) => {
      if (other.id === hit.id) return true;
      const outer = rectOf(other.id);
      return outer !== undefined && contains(outer, rect);
    });
  });
  if (innermost !== undefined) return [innermost];

  const smallest = hits.reduce((best, hit) =>
    area(rectOf(hit.id)) < area(rectOf(best.id)) ? hit : best,
  );
  return [smallest];
};
