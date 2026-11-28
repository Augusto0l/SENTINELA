import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { focusMapFrame, moveMapFrame, parseMapFrame, streetSceneTransform, type MapFrame, type ScreenPoint } from "@/components/map/streetViewport";

const DISTANCE_THRESHOLD = 5;
const distance = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: ScreenPoint, b: ScreenPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function useStreetNavigation(svgRef: RefObject<SVGSVGElement | null>, enabled: boolean, fittedViewBox: string,
  onMove: () => void, focus?: ScreenPoint, sceneRef?: RefObject<SVGGElement | null>) {
  const focusX = focus?.x;
  const focusY = focus?.y;
  const saved = useRef<{ fit: string; focusX?: number; focusY?: number; frame: MapFrame } | null>(null);
  const controls = useRef<{ zoom: (factor: number) => void; reset: () => void } | null>(null);
  const [level, setLevel] = useState<{ fit: string; value: number }>();

  useLayoutEffect(() => {
    const element = svgRef.current;
    if (!enabled || !element) return;
    const svg = element;
    const fit = parseMapFrame(fittedViewBox);
    const scene = sceneRef?.current;
    const cacheBounds = Boolean(scene);
    const point = focusX === undefined || focusY === undefined ? undefined : { x: focusX, y: focusY };
    let measured = svg.getBoundingClientRect();
    const measure = () => { measured = svg.getBoundingClientRect(); };
    const bounds = () => cacheBounds ? measured : svg.getBoundingClientRect();
    const viewport = () => {
      const { width, height } = bounds();
      return { width, height };
    };
    const home = () => point ? focusMapFrame(fit, viewport(), point) : fit;
    const previous = saved.current;
    let current = previous?.fit === fittedViewBox && previous.focusX === focusX && previous.focusY === focusY
      ? previous.frame : home();
    let target = current;
    let animation = 0;
    let lastTime = 0;
    let lastLevel = -1;
    let gesture = false;
    let suppressClick = false;
    let start: ScreenPoint | undefined;
    const pointers = new Map<number, ScreenPoint>();

    const local = (event: MouseEvent) => {
      const { left, top } = bounds();
      return { x: event.clientX - left, y: event.clientY - top };
    };
    const center = () => {
      const { width, height } = viewport();
      return { x: width / 2, y: height / 2 };
    };

    function apply(frame: MapFrame) {
      current = frame;
      saved.current = { fit: fittedViewBox, focusX, focusY, frame };
      const viewBox = `${frame.x} ${frame.y} ${frame.width} ${frame.height}`;
      if (scene) {
        if (svg.getAttribute("viewBox") !== fittedViewBox) svg.setAttribute("viewBox", fittedViewBox);
        if (svg.dataset.pointCamera !== viewBox) {
          const { scale, x, y } = streetSceneTransform(fit, frame);
          scene.setAttribute("transform", `matrix(${scale} 0 0 ${scale} ${x} ${y})`);
          svg.dataset.pointCamera = viewBox;
        }
      } else if (svg.getAttribute("viewBox") !== viewBox) svg.setAttribute("viewBox", viewBox);
      const ratio = frame.width / fit.width;
      const zoomed = String(ratio < 1 - 1e-6);
      if (svg.dataset.zoomed !== zoomed) svg.dataset.zoomed = zoomed;
      // In Points/WebGL no SVG symbol radii or cluster levels depend on the camera.
      if (cacheBounds) return;
      svg.style.setProperty("--street-fit-ratio", String(ratio));
      const nextLevel = Math.floor(Math.log2(1 / ratio));
      if (nextLevel !== lastLevel) {
        lastLevel = nextLevel;
        setLevel(previous => previous?.fit === fittedViewBox && previous.value === nextLevel
          ? previous : { fit: fittedViewBox, value: nextLevel });
      }
    }

    function beginMovement() {
      if (svg.dataset.navigating === "true") return;
      svg.dataset.navigating = "true";
      onMove();
    }

    function stopAnimation() {
      cancelAnimationFrame(animation);
      animation = 0;
      lastTime = 0;
      target = current;
      delete svg.dataset.navigating;
    }

    function draw(time: number) {
      animation = 0;
      if (gesture) {
        apply(target);
        return;
      }
      const ease = 1 - Math.exp(-Math.min(time - (lastTime || time - 16), 32) / 44);
      lastTime = time;
      const complete = Math.max(
        Math.abs(current.x - target.x), Math.abs(current.y - target.y), Math.abs(current.width - target.width),
      ) < current.width / Math.max(1, cacheBounds ? Math.round(measured.width) : svg.clientWidth) / 4;
      if (complete) {
        apply(target);
        stopAnimation();
        return;
      }
      apply({
        x: current.x + (target.x - current.x) * ease,
        y: current.y + (target.y - current.y) * ease,
        width: current.width + (target.width - current.width) * ease,
        height: current.height + (target.height - current.height) * ease,
      });
      schedule();
    }

    function schedule() {
      if (!animation) animation = requestAnimationFrame(draw);
    }

    function zoom(factor: number, anchor = center()) {
      if (pointers.size) return;
      target = moveMapFrame(target, fit, viewport(), anchor, anchor, factor, point);
      if (target.width === current.width && target.x === current.x && target.y === current.y) return;
      beginMovement();
      schedule();
    }

    function onWheel(event: WheelEvent) {
      if (!event.deltaY) return;
      event.preventDefault();
      if (cacheBounds && svg.dataset.navigating !== "true") measure();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? svg.clientHeight : 1;
      const delta = Math.max(-300, Math.min(300, event.deltaY * units));
      zoom(Math.exp(-delta * (event.ctrlKey ? .007 : .0025)), local(event));
    }

    function capturePointers() {
      gesture = true;
      suppressClick = true;
      beginMovement();
      for (const id of pointers.keys()) svg.setPointerCapture(id);
    }

    function onPointerDown(event: PointerEvent) {
      if (event.button !== 0 || pointers.size >= 2 || (pointers.size && event.pointerType !== "touch")) return;
      if (cacheBounds && !pointers.size) measure();
      const point = local(event);
      if (!pointers.size) {
        stopAnimation();
        suppressClick = false;
        start = point;
      }
      pointers.set(event.pointerId, point);
      if (pointers.size === 2 && !gesture) capturePointers();
      else if (gesture) svg.setPointerCapture(event.pointerId);
    }

    function onPointerMove(event: PointerEvent) {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const next = local(event);
      pointers.set(event.pointerId, next);
      if (!gesture) {
        if (!start || distance(start, next) < DISTANCE_THRESHOLD) return;
        capturePointers();
      }
      event.preventDefault();
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      if (other) {
        const ratio = distance(next, other) / Math.max(1, distance(previous, other));
        target = moveMapFrame(target, fit, viewport(), midpoint(previous, other), midpoint(next, other), Math.max(.1, ratio), point);
      } else {
        target = moveMapFrame(target, fit, viewport(), previous, next, 1, point);
      }
      schedule();
    }

    function onPointerEnd(event: PointerEvent) {
      if (!pointers.delete(event.pointerId) || pointers.size) return;
      if (gesture) apply(target);
      gesture = false;
      start = undefined;
      stopAnimation();
    }

    function onLostCapture(event: PointerEvent) {
      if (event.target === svg) onPointerEnd(event);
    }

    function onClick(event: MouseEvent) {
      if (suppressClick && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function reset() {
      stopAnimation();
      target = home();
      apply(target);
      onMove();
    }

    function constrainToViewport() {
      const size = viewport();
      const anchor = { x: size.width / 2, y: size.height / 2 };
      const adjusted = moveMapFrame(current, fit, size, anchor, anchor, 1, point);
      target = moveMapFrame(target, fit, size, anchor, anchor, 1, point);
      apply(adjusted);
    }

    constrainToViewport();
    const resize = new ResizeObserver(() => {
      if (cacheBounds) measure();
      constrainToViewport();
    });
    resize.observe(svg);
    if (cacheBounds) window.addEventListener("scroll", measure, true);
    controls.current = { zoom, reset };
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    svg.addEventListener("lostpointercapture", onLostCapture);
    svg.addEventListener("click", onClick, true);
    return () => {
      resize.disconnect();
      if (cacheBounds) window.removeEventListener("scroll", measure, true);
      stopAnimation();
      if (scene) {
        scene.removeAttribute("transform");
        if (svg.dataset.pointCamera) svg.setAttribute("viewBox", svg.dataset.pointCamera);
        delete svg.dataset.pointCamera;
      }
      controls.current = null;
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      svg.removeEventListener("lostpointercapture", onLostCapture);
      svg.removeEventListener("click", onClick, true);
    };
  }, [enabled, fittedViewBox, focusX, focusY, onMove, svgRef, sceneRef]);

  return {
    zoom: (factor: number) => controls.current?.zoom(factor),
    reset: () => controls.current?.reset(),
    clusterDetail: level?.fit === fittedViewBox ? 2 ** -level.value : 1,
  };
}
