import React, { useEffect, useRef } from 'react';
import BrandLogo from './BrandLogo';

const COPIES = 4;
const SCROLL_SPEED_PX = 44;
const MIN_SCALE = 0.78;
const MAX_SCALE = 1.32;
const MIN_OPACITY = 0.48;

export default function LogoCarousel({ logos }) {
  const viewportRef = useRef(null);
  const trackRef = useRef(null);
  const itemRefs = useRef([]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track || !logos.length) return undefined;

    let viewportWidth = viewport.clientWidth;
    let slotWidth = itemRefs.current[0]?.offsetWidth || 225;
    let offset = 0;
    let rafId = 0;
    let lastTime = performance.now();

    const measure = () => {
      viewportWidth = viewport.clientWidth;
      slotWidth = itemRefs.current[0]?.offsetWidth || 225;
    };

    const applyFrame = (currentOffset) => {
      track.style.transform = `translate3d(${-currentOffset}px, 0, 0)`;
      const viewportCenter = viewportWidth / 2;
      const radius = Math.min(viewportWidth * 0.44, slotWidth * 1.95);

      for (let i = 0; i < itemRefs.current.length; i += 1) {
        const el = itemRefs.current[i];
        if (!el) continue;
        const itemCenter = i * slotWidth + slotWidth / 2 - currentOffset;
        const dist = Math.abs(itemCenter - viewportCenter);
        const t = radius > 0 ? Math.max(0, 1 - dist / radius) : 0;
        const eased = t * t * (3 - 2 * t);
        const scale = MIN_SCALE + (MAX_SCALE - MIN_SCALE) * eased;
        const opacity = MIN_OPACITY + (1 - MIN_OPACITY) * eased;
        el.style.transform = `scale(${scale.toFixed(4)})`;
        el.style.opacity = opacity.toFixed(4);
      }
    };

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    measure();
    applyFrame(offset);

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          measure();
          if (reducedMotion) applyFrame(offset);
        })
      : null;
    observer?.observe(viewport);

    if (!reducedMotion) {
      const tick = (now) => {
        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;
        const setWidth = slotWidth * logos.length;
        if (setWidth > 0) {
          offset = (offset + SCROLL_SPEED_PX * dt) % setWidth;
        }
        applyFrame(offset);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [logos]);

  const items = Array.from({ length: COPIES }, (_, copyIndex) =>
    logos.map((logo, logoIndex) => ({
      ...logo,
      key: `${copyIndex}-${logo.id}`,
      isDuplicate: copyIndex > 0,
      index: copyIndex * logos.length + logoIndex,
    }))
  ).flat();

  return (
    <div className="logo-carousel-viewport" ref={viewportRef}>
      <div className="logo-carousel-track" ref={trackRef}>
        {items.map((item) => (
          <div
            key={item.key}
            className="logo-carousel-item"
            aria-hidden={item.isDuplicate || undefined}
            ref={(el) => { itemRefs.current[item.index] = el; }}
          >
            <BrandLogo kind={item.kind} name={item.name} />
          </div>
        ))}
      </div>
    </div>
  );
}
