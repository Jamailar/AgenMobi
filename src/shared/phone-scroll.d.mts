export interface ScrollDrag {
  from: { x: number; y: number };
  to: { x: number; y: number };
  steps: number;
  durationMs: number;
}

export function computeScrollDrag(input: {
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
}): ScrollDrag | null;
