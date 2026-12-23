// SPDX-License-Identifier: Apache-2.0
// OpenAI Codex
// Copyright 2025 OpenAI
// Adapted from OpenAI Codex CLI (rust-v0.179.0), codex-rs/tui/src/bottom_pane/chat_composer/
// sparkle_field.rs and sparkle.rs. Apache-2.0 terms: https://www.apache.org/licenses/LICENSE-2.0
// Changes: ported the field and clock to JavaScript. Canvas dots replace Braille glyphs,
// empty padding bands protect page content, and browser visibility/hover gates redraws.
// The site loops the original 15-second effect only in the page header.
// https://github.com/openai/codex/tree/rust-v0.179.0/codex-rs/tui/src/bottom_pane/chat_composer

export const FRAME_TICK_MS = 150;
export const FADE_START_MS = 14_000;
export const END_MS = 15_000;

const CELL_WIDTH = 13;
const CELL_HEIGHT = 7;
// ⠁ ⠂ ⠄ ⠈ ⠐ ⠠ ⡀ ⢀ in the same order as the CLI's Braille dots.
const DOT_OFFSETS = [[-2, -2.1], [-2, -.7], [-2, .7], [2, -2.1],
  [2, -.7], [2, .7], [-2, 2.1], [2, 2.1]];

export function starAt(column, row) {
  let hash = BigInt(row) * 65537n + BigInt(column);
  hash = BigInt.asUintN(64, (hash ^ (hash >> 16n)) * 0x45d9f3bn);
  hash = BigInt.asUintN(64, (hash ^ (hash >> 16n)) * 0x45d9f3bn);
  hash ^= hash >> 16n;
  if (hash % 5n !== 0n) return null;

  const [offsetX, offsetY] = DOT_OFFSETS[Number(hash / 161n % 8n)];
  return {
    offsetX,
    offsetY,
    period: 4 + Number(hash % 31n) / 10,
    phaseOffset: Number(hash % 997n) / 997,
  };
}

export function starBrightness(star, elapsedMs) {
  const time = Math.min(elapsedMs, FADE_START_MS) / 1000;
  const visibility = Math.min(1, (END_MS - elapsedMs) / (END_MS - FADE_START_MS));
  const phase = (time / star.period + star.phaseOffset) % 1;
  const brightness = Math.sin(phase * Math.PI) ** 12 * .55 * visibility;
  return brightness >= .04 ? brightness : 0;
}

export function headerFrameElapsed(age) {
  const elapsed = age % END_MS;
  // Paint a clear frame at the seam before the next swell of the field.
  return age >= END_MS && elapsed < FRAME_TICK_MS ? END_MS : elapsed;
}

function starsInPadding(width, height, isCard) {
  const positions = [];
  const rows = isCard ? 4 : 2;
  for (let row = 0; row < rows; row++) {
    // The bottom pair is anchored to the card's bottom padding, independently of text height.
    const y = CELL_HEIGHT * (row + .5) + (row >= 2 ? height - rows * CELL_HEIGHT : 0);
    for (let column = 0; column < Math.floor(width / CELL_WIDTH); column++) {
      const star = starAt(column, row);
      if (star) positions.push({
        ...star,
        x: CELL_WIDTH * (column + .5) + star.offsetX,
        y: y + star.offsetY,
      });
    }
  }
  return positions;
}

function runField(canvas, host, isCard, motion) {
  const context = canvas.getContext('2d');
  if (!context) {
    canvas.remove();
    return () => {};
  }

  let timer;
  let startedAt;
  let finished = false;
  let visible = false;
  let width, height, scale, stars;
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });

  function finish() {
    finished = true;
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    motion?.removeEventListener('change', updateMotion);
    canvas.remove();
  }

  function draw(elapsed) {
    const nextWidth = canvas.clientWidth;
    const nextHeight = canvas.clientHeight;
    const nextScale = Math.min(window.devicePixelRatio || 1, 2);
    if (nextWidth !== width || nextHeight !== height || nextScale !== scale) {
      width = nextWidth;
      height = nextHeight;
      scale = nextScale;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      stars = starsInPadding(width, height, isCard);
    }

    context.clearRect(0, 0, width, height);
    context.fillStyle = getComputedStyle(canvas).color;
    for (const star of stars) {
      const brightness = starBrightness(star, elapsed);
      if (!brightness) continue;
      context.globalAlpha = brightness;
      context.beginPath();
      context.arc(star.x, star.y, .95, 0, 2 * Math.PI);
      context.fill();
    }
  }

  function update() {
    clearTimeout(timer);
    if (finished || !visible || document.hidden || motion?.matches) return;
    const now = performance.now();
    startedAt ??= now;
    const age = now - startedAt;
    if ((isCard && age >= END_MS) || !host.isConnected) {
      finish();
      return;
    }
    const elapsed = isCard ? age : age % END_MS;
    draw(isCard ? elapsed : headerFrameElapsed(age));
    timer = setTimeout(update, Math.min(FRAME_TICK_MS, END_MS - elapsed));
  }

  function updateMotion() {
    // Keep the canvas available for preference changes, but start a fresh cycle when re-enabled.
    canvas.hidden = motion.matches;
    startedAt = undefined;
    update();
  }

  if (motion) {
    canvas.hidden = motion.matches;
    motion.addEventListener('change', updateMotion);
  }
  document.addEventListener('visibilitychange', update);
  observer.observe(host);
  return finish;
}

export function attachStarfield(headerCanvas, newsList) {
  if (!newsList || !window.IntersectionObserver) return;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  const desktopHover = matchMedia('(hover: hover) and (pointer: fine)');
  const stopHeader = headerCanvas
    ? runField(headerCanvas, headerCanvas.parentElement, false, motion)
    : null;
  let activeCard;
  let stopCard;

  function leaveCard() {
    stopCard?.();
    stopCard = null;
    activeCard = null;
  }

  function containsRelatedTarget(card, event) {
    return event.relatedTarget instanceof Node && card.contains(event.relatedTarget);
  }

  newsList.addEventListener('pointerover', event => {
    if (motion.matches || !desktopHover.matches || event.pointerType === 'touch') return;
    const card = event.target instanceof Element && event.target.closest('.card');
    if (!card || !newsList.contains(card) || card === activeCard ||
        containsRelatedTarget(card, event)) return;
    leaveCard();
    activeCard = card;
    const canvas = document.createElement('canvas');
    canvas.className = 'card-starfield';
    canvas.setAttribute('aria-hidden', 'true');
    card.append(canvas);
    stopCard = runField(canvas, card, true);
  }, { signal });

  newsList.addEventListener('pointerout', event => {
    if (activeCard?.contains(event.target) && !containsRelatedTarget(activeCard, event)) leaveCard();
  }, { signal });

  // Replacing the article list during language, period or filter changes may not dispatch
  // pointerout on the removed card.
  const cardObserver = new MutationObserver(() => {
    if (activeCard && !newsList.contains(activeCard)) leaveCard();
  });
  cardObserver.observe(newsList, { childList: true });

  motion.addEventListener('change', () => {
    if (motion.matches) leaveCard();
  }, { signal });
  desktopHover.addEventListener('change', () => {
    if (!desktopHover.matches) leaveCard();
  }, { signal });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    stopHeader?.();
    leaveCard();
    cardObserver.disconnect();
    listeners.abort();
  }, { signal });
}
