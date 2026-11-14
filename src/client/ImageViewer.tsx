import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';

interface ViewState {
  scale: number;
  x: number;
  y: number;
}

type Gesture =
  | {
      mode: 'pan';
      pointerId: number;
      clientX: number;
      clientY: number;
      x: number;
      y: number;
    }
  | {
      mode: 'pinch';
      distance: number;
      centerX: number;
      centerY: number;
      scale: number;
      x: number;
      y: number;
    };

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

function clampZoom(scale: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

function distanceBetween(first: { x: number; y: number }, second: { x: number; y: number }) {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

export function ImageViewer({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | undefined>(undefined);
  const [view, setView] = useState<ViewState>({ scale: 1, x: 0, y: 0 });
  const viewRef = useRef(view);

  const updateView = (next: ViewState) => {
    viewRef.current = next;
    setView(next);
  };

  const updateZoom = (requestedScale: number) => {
    const scale = clampZoom(requestedScale);
    updateView({
      scale,
      x: scale === MIN_ZOOM ? 0 : viewRef.current.x,
      y: scale === MIN_ZOOM ? 0 : viewRef.current.y,
    });
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => {
      document.body.style.overflow = previousOverflow;
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    };
  }, []);

  const startGesture = () => {
    const current = [...pointers.current.entries()];
    const first = current[0];
    if (!first) {
      gesture.current = undefined;
      return;
    }
    const second = current[1];
    const pinchDistance = second ? distanceBetween(first[1], second[1]) : 0;
    if (second && pinchDistance > 0) {
      gesture.current = {
        mode: 'pinch',
        distance: pinchDistance,
        centerX: (first[1].x + second[1].x) / 2,
        centerY: (first[1].y + second[1].y) / 2,
        ...viewRef.current,
      };
    } else {
      gesture.current = {
        mode: 'pan',
        pointerId: first[0],
        clientX: first[1].x,
        clientY: first[1].y,
        x: viewRef.current.x,
        y: viewRef.current.y,
      };
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    startGesture();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const currentGesture = gesture.current;
    if (currentGesture?.mode === 'pinch') {
      const current = [...pointers.current.values()];
      const first = current[0];
      const second = current[1];
      if (!first || !second) return;
      const centerX = (first.x + second.x) / 2;
      const centerY = (first.y + second.y) / 2;
      const scale = clampZoom(
        currentGesture.scale * (distanceBetween(first, second) / currentGesture.distance),
      );
      updateView({
        scale,
        x: scale === MIN_ZOOM ? 0 : currentGesture.x + centerX - currentGesture.centerX,
        y: scale === MIN_ZOOM ? 0 : currentGesture.y + centerY - currentGesture.centerY,
      });
    } else if (
      currentGesture?.mode === 'pan' &&
      currentGesture.pointerId === event.pointerId &&
      viewRef.current.scale > MIN_ZOOM
    ) {
      updateView({
        scale: viewRef.current.scale,
        x: currentGesture.x + event.clientX - currentGesture.clientX,
        y: currentGesture.y + event.clientY - currentGesture.clientY,
      });
    }
  };

  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    startGesture();
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    updateZoom(viewRef.current.scale * Math.exp(-event.deltaY * 0.0015));
  };

  return (
    <dialog
      ref={dialogRef}
      className="image-viewer"
      aria-label={alt}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (['Escape', '+', '=', '-', '0'].includes(event.key)) event.preventDefault();
        if (event.key === 'Escape') onClose();
        if (event.key === '+' || event.key === '=') updateZoom(viewRef.current.scale + 0.25);
        if (event.key === '-') updateZoom(viewRef.current.scale - 0.25);
        if (event.key === '0') updateZoom(1);
      }}
    >
      <div className="image-viewer-toolbar">
        <span className="image-viewer-title">{alt}</span>
        <div className="image-viewer-actions">
          <output className="image-viewer-zoom" aria-label="Zoom level">
            {Math.round(view.scale * 100)}%
          </output>
          <button
            className="image-viewer-control"
            type="button"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={view.scale <= MIN_ZOOM}
            onClick={() => updateZoom(viewRef.current.scale - 0.25)}
          >
            <span aria-hidden="true">−</span>
          </button>
          <button
            className="image-viewer-control"
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={view.scale >= MAX_ZOOM}
            onClick={() => updateZoom(viewRef.current.scale + 0.25)}
          >
            <span aria-hidden="true">+</span>
          </button>
          <button
            className="image-viewer-control image-viewer-reset"
            type="button"
            onClick={() => updateZoom(1)}
          >
            Reset
          </button>
          <button
            className="image-viewer-control"
            type="button"
            aria-label="Close image viewer"
            title="Close image viewer"
            autoFocus
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </div>
      <div
        className={`image-viewer-stage${view.scale > MIN_ZOOM ? ' is-zoomed' : ''}`}
        tabIndex={0}
        aria-label="Image pan and zoom area"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onWheel={onWheel}
        onDoubleClick={() => updateZoom(viewRef.current.scale === 1 ? 2 : 1)}
      >
        <img
          className="image-viewer-image"
          src={src}
          alt={alt}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        />
      </div>
      <p className="image-viewer-hint">
        Drag to pan · Pinch or scroll to zoom · Double-click to toggle zoom
      </p>
    </dialog>
  );
}
