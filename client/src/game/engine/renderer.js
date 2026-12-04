/**
 * Canvas renderer for the exploration scene. It receives only the sanitised
 * world payload, so it cannot reveal puzzle solutions or hidden game state.
 *
 * Everything here is presentation: the server still owns geometry, collision,
 * proximity and every interaction. The renderer turns the abstract rectangles
 * in the world payload into readable scenery — concrete, pipes, fences, crates,
 * panels, doors, lamps and a survivor — without changing gameplay.
 */

import { themeFor } from '../themes.js';

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* colour helpers                                                      */
/* ------------------------------------------------------------------ */

function hexToRgb(hex) {
  if (typeof hex !== 'string') return { r: 0, g: 0, b: 0 };
  let value = hex.trim().replace('#', '');
  if (value.length === 3) {
    value = value
      .split('')
      .map((char) => char + char)
      .join('');
  }
  const number = Number.parseInt(value, 16);
  if (Number.isNaN(number)) return { r: 0, g: 0, b: 0 };
  return { r: (number >> 16) & 255, g: (number >> 8) & 255, b: number & 255 };
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function blend(hex, amount) {
  const { r, g, b } = hexToRgb(hex);
  const target = amount < 0 ? 0 : 255;
  const p = Math.abs(amount);
  return {
    r: clampByte(r + (target - r) * p),
    g: clampByte(g + (target - g) * p),
    b: clampByte(b + (target - b) * p),
  };
}

function css(color, alpha = 1) {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

function shade(hex, amount, alphaValue = 1) {
  return css(blend(hex, amount), alphaValue);
}

function tint(hex, alphaValue) {
  return shade(hex, 0, alphaValue);
}

function makePalette(theme) {
  return {
    ...theme,
    floorDeep: shade(theme.floor, -0.55),
    floorLight: shade(theme.floor, 0.14),
    floorSeam: shade(theme.floor, -0.7, 0.6),
    wallDeep: shade(theme.wall, -0.4),
    wallLight: shade(theme.wallTop, 0.18),
    metal: '#7f95a3',
    metalDark: '#3a4f5d',
    metalDeep: '#1d2a34',
    steel: '#5a707d',
    glass: 'rgba(150, 210, 232, 0.16)',
    paper: '#cfe0e8',
    paperDark: '#9fb3bf',
    paperLine: 'rgba(58, 82, 98, 0.5)',
    wood: '#2f3f4a',
    woodLight: '#465c6b',
    hazard: '#56d4e8',
    green: theme.green,
    red: theme.red,
    ink: '#0a0d10',
  };
}

/* Deterministic noise so texture never shimmers between frames. */
function hash2(x, y, seed = 0) {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

function noise1(index, seed = 0) {
  return hash2(index * 1.37 + 0.11, index * 0.71 + 3.3, seed);
}

/* ------------------------------------------------------------------ */
/* primitive helpers                                                   */
/* ------------------------------------------------------------------ */

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fillRound(ctx, x, y, width, height, radius, style) {
  ctx.fillStyle = style;
  roundRect(ctx, x, y, width, height, radius);
  ctx.fill();
}

function strokeRound(ctx, x, y, width, height, radius, style, lineWidth = 1) {
  ctx.strokeStyle = style;
  ctx.lineWidth = lineWidth;
  roundRect(ctx, x, y, width, height, radius);
  ctx.stroke();
}

function ellipse(ctx, x, y, rx, ry, style, rotation = 0) {
  ctx.fillStyle = style;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rotation, 0, TAU);
  ctx.fill();
}

function line(ctx, x1, y1, x2, y2, style, lineWidth = 1) {
  ctx.strokeStyle = style;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function glow(ctx, x, y, radius, color, inner = 0) {
  const gradient = ctx.createRadialGradient(x, y, Math.max(1, inner), x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function hazardStripes(ctx, x, y, width, height, pal, alphaValue = 0.75) {
  ctx.save();
  roundRect(ctx, x, y, width, height, 2);
  ctx.clip();
  ctx.fillStyle = shade(pal.hazard, -0.55);
  ctx.fillRect(x, y, width, height);
  ctx.globalAlpha = alphaValue;
  ctx.fillStyle = pal.hazard;
  for (let offset = -height; offset < width + height; offset += 16) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + height);
    ctx.lineTo(x + offset + height, y);
    ctx.lineTo(x + offset + height + 8, y);
    ctx.lineTo(x + offset + 8, y + height);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* floor                                                               */
/* ------------------------------------------------------------------ */

function drawTiledFloor(ctx, area, pal) {
  const size = 78;
  for (let ty = 0; ty < area.height; ty += size) {
    for (let tx = 0; tx < area.width; tx += size) {
      const n = hash2(tx, ty, 2.4);
      if (n > 0.52) {
        ctx.fillStyle = tint(pal.floorLight, 0.02 + n * 0.06);
        ctx.fillRect(tx, ty, size, size);
      } else if (n < 0.16) {
        ctx.fillStyle = tint(pal.floorDeep, 0.14);
        ctx.fillRect(tx, ty, size, size);
      }
      if (n > 0.82) {
        const crackX = tx + 10 + n * 40;
        line(ctx, crackX, ty + 8, crackX + 6, ty + size * 0.5, pal.floorSeam, 1);
        line(ctx, crackX + 6, ty + size * 0.5, crackX - 3, ty + size - 9, pal.floorSeam, 1);
      }
    }
  }

  ctx.strokeStyle = pal.floorSeam;
  ctx.lineWidth = 1;
  for (let x = 0; x <= area.width; x += size) {
    line(ctx, x, 0, x, area.height, pal.floorSeam, 1);
  }
  for (let y = 0; y <= area.height; y += size) {
    line(ctx, 0, y, area.width, y, pal.floorSeam, 1);
  }

  // Soft overhead light streaks on the concrete.
  for (let i = 0; i < 5; i += 1) {
    const x = noise1(i, 9) * area.width;
    const gradient = ctx.createLinearGradient(x, 0, x + 90, area.height);
    gradient.addColorStop(0, 'rgba(200, 235, 255, 0)');
    gradient.addColorStop(0.5, 'rgba(200, 235, 255, 0.026)');
    gradient.addColorStop(1, 'rgba(200, 235, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, 0, 90, area.height);
  }
}

function drawAsphaltFloor(ctx, area, pal) {
  for (let i = 0; i < 90; i += 1) {
    const x = noise1(i, 1) * area.width;
    const y = noise1(i, 2) * area.height;
    const r = 1 + noise1(i, 3) * 3.5;
    ctx.fillStyle = noise1(i, 4) > 0.5 ? tint(pal.floorLight, 0.12) : tint(pal.floorDeep, 0.2);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  // Cracks.
  for (let i = 0; i < 9; i += 1) {
    let x = noise1(i, 5) * area.width;
    let y = noise1(i, 6) * area.height;
    ctx.strokeStyle = tint(pal.floorDeep, 0.7);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 5; step += 1) {
      x += (noise1(i * 9 + step, 7) - 0.5) * 70;
      y += (noise1(i * 9 + step, 8) - 0.5) * 70;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Faded road markings.
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = '#9fc6d6';
  for (let y = 90; y < area.height - 60; y += 96) {
    ctx.fillRect(area.width * 0.5 - 5, y, 10, 42);
  }
  ctx.restore();

  // Puddles catching the sky.
  for (let i = 0; i < 4; i += 1) {
    const x = 120 + noise1(i, 11) * (area.width - 240);
    const y = 140 + noise1(i, 12) * (area.height - 280);
    const rx = 26 + noise1(i, 13) * 44;
    const ry = rx * (0.32 + noise1(i, 14) * 0.2);
    ctx.fillStyle = 'rgba(28, 42, 50, 0.55)';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(140, 190, 210, 0.12)';
    ctx.beginPath();
    ctx.ellipse(x - rx * 0.16, y - ry * 0.24, rx * 0.6, ry * 0.42, 0, 0, TAU);
    ctx.fill();
  }
}

function drawPolishedFloor(ctx, area, pal) {
  const size = 120;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, area.width, area.height);
  ctx.clip();
  ctx.translate(area.width / 2, area.height / 2);
  ctx.rotate(0.12);
  ctx.translate(-area.width / 2, -area.height / 2);
  for (let ty = -size; ty < area.height + size; ty += size) {
    for (let tx = -size; tx < area.width + size; tx += size) {
      const n = hash2(tx, ty, 6.1);
      ctx.fillStyle = n > 0.5 ? tint(pal.floorLight, 0.03) : tint(pal.floorDeep, 0.08);
      ctx.fillRect(tx, ty, size - 2, size - 2);
    }
  }
  ctx.strokeStyle = tint(pal.floorSeam, 0.4);
  ctx.lineWidth = 1;
  for (let x = -size; x < area.width + size; x += size) {
    line(ctx, x, -size, x, area.height + size, tint(pal.floorSeam, 0.4), 1);
  }
  for (let y = -size; y < area.height + size; y += size) {
    line(ctx, -size, y, area.width + size, y, tint(pal.floorSeam, 0.4), 1);
  }
  ctx.restore();

  // Long reflections from the tower windows.
  for (let i = 0; i < 3; i += 1) {
    const x = area.width * (0.26 + i * 0.22);
    const gradient = ctx.createLinearGradient(x, 0, x + 120, area.height);
    gradient.addColorStop(0, 'rgba(180, 210, 230, 0.00)');
    gradient.addColorStop(0.45, 'rgba(180, 210, 230, 0.05)');
    gradient.addColorStop(1, 'rgba(180, 210, 230, 0.00)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, 0, 120, area.height);
  }
}

function drawFloorWear(ctx, area, pal) {
  // Dust, grit and small marks.
  for (let i = 0; i < 170; i += 1) {
    const x = noise1(i, 21) * area.width;
    const y = noise1(i, 22) * area.height;
    const n = noise1(i, 23);
    if (n < 0.42) continue;
    ctx.fillStyle = n > 0.86 ? tint('#a8c4d2', 0.16) : tint(pal.floorDeep, 0.28);
    ctx.fillRect(x, y, 1.4 + n * 1.4, 1.4 + n * 1.1);
  }

  // Oil / water stains.
  for (let i = 0; i < 5; i += 1) {
    const x = 90 + noise1(i, 31) * (area.width - 180);
    const y = 90 + noise1(i, 32) * (area.height - 180);
    const r = 24 + noise1(i, 33) * 46;
    ctx.fillStyle = 'rgba(8, 10, 12, 0.22)';
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.5, noise1(i, 34) * Math.PI, 0, TAU);
    ctx.fill();
  }

  // Edge grime where the floor meets the structures.
  const edge = ctx.createLinearGradient(0, 0, 0, area.height);
  edge.addColorStop(0, 'rgba(0, 0, 0, 0.3)');
  edge.addColorStop(0.09, 'rgba(0, 0, 0, 0)');
  edge.addColorStop(0.91, 'rgba(0, 0, 0, 0)');
  edge.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, area.width, area.height);
}

function drawRoomFrame(ctx, area) {
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.lineWidth = 16;
  ctx.strokeRect(8, 8, area.width - 16, area.height - 16);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  ctx.strokeRect(16, 16, area.width - 32, area.height - 32);
}

function drawFloor(ctx, area, pal, themeName) {
  ctx.fillStyle = pal.floor;
  ctx.fillRect(0, 0, area.width, area.height);

  const gradient = ctx.createLinearGradient(0, 0, area.width * 0.4, area.height);
  gradient.addColorStop(0, tint(pal.floor, 0.5));
  gradient.addColorStop(0.6, tint(pal.floor, 0));
  gradient.addColorStop(1, tint(pal.floorDeep, 0.5));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, area.width, area.height);

  if (themeName === 'city') {
    drawAsphaltFloor(ctx, area, pal);
  } else if (themeName === 'tower') {
    drawPolishedFloor(ctx, area, pal);
  } else {
    drawTiledFloor(ctx, area, pal);
  }

  drawFloorWear(ctx, area, pal);
  drawRoomFrame(ctx, area);
}

/* ------------------------------------------------------------------ */
/* structures: walls and props                                         */
/* ------------------------------------------------------------------ */

function structureShadow(ctx, rect, radius = 10) {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  roundRect(ctx, rect.x + 5, rect.y + 8, rect.w, rect.h, radius);
  ctx.fill();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
  roundRect(ctx, rect.x + 12, rect.y + 14, rect.w, rect.h, radius);
  ctx.fill();
}

function drawWallBlock(ctx, rect, pal) {
  const gradient = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
  gradient.addColorStop(0, pal.wallLight);
  gradient.addColorStop(0.22, pal.wall);
  gradient.addColorStop(1, pal.wallDeep);
  fillRound(ctx, rect.x, rect.y, rect.w, rect.h, 8, gradient);

  // Top cap catches the overhead light.
  fillRound(ctx, rect.x + 3, rect.y + 3, rect.w - 6, 7, 3, tint(pal.wallTop, 0.85));
  fillRound(ctx, rect.x + 3, rect.y + 10, rect.w - 6, 2, 1, 'rgba(0, 0, 0, 0.35)');

  // Panel seams.
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.lineWidth = 1;
  for (let x = rect.x + 44; x < rect.x + rect.w - 8; x += 44) {
    line(ctx, x, rect.y + 14, x, rect.y + rect.h - 8, 'rgba(0, 0, 0, 0.28)', 1);
    line(ctx, x + 1, rect.y + 14, x + 1, rect.y + rect.h - 8, 'rgba(255, 255, 255, 0.04)', 1);
  }

  // Rivets.
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  for (let x = rect.x + 12; x < rect.x + rect.w - 8; x += 22) {
    ctx.beginPath();
    ctx.arc(x, rect.y + 14, 1.4, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, rect.y + rect.h - 10, 1.4, 0, TAU);
    ctx.fill();
  }

  // Baseboard grime.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.fillRect(rect.x + 3, rect.y + rect.h - 6, rect.w - 6, 3);

  if (rect.w > 150 && rect.h > 60) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    for (let i = 0; i < 4; i += 1) {
      ctx.fillRect(rect.x + rect.w - 46, rect.y + 22 + i * 7, 30, 3);
    }
  }
}

function drawBunk(ctx, rect, pal) {
  // Metal frame.
  fillRound(ctx, rect.x, rect.y, rect.w, rect.h, 7, shade(pal.metalDark, -0.35));
  strokeRound(ctx, rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2, 6, 'rgba(120, 132, 145, 0.45)', 1.4);

  // Mattress.
  const pad = 7;
  fillRound(ctx, rect.x + pad, rect.y + pad, rect.w - pad * 2, rect.h - pad * 2, 5, '#5c6c76');
  fillRound(ctx, rect.x + pad + 2, rect.y + pad + 2, rect.w - pad * 2 - 4, 6, 3, '#7b8d98');

  // Pillow.
  fillRound(ctx, rect.x + 12, rect.y + 12, 46, rect.h - 24, 8, '#aebfc9');
  fillRound(ctx, rect.x + 15, rect.y + 15, 40, 10, 4, 'rgba(255, 255, 255, 0.18)');

  // Folded blanket.
  ctx.fillStyle = '#3d5563';
  roundRect(ctx, rect.x + rect.w * 0.42, rect.y + 9, rect.w * 0.5, rect.h - 18, 5);
  ctx.fill();
  line(ctx, rect.x + rect.w * 0.5, rect.y + 12, rect.x + rect.w * 0.5, rect.y + rect.h - 12, 'rgba(0, 0, 0, 0.2)', 1);
  line(ctx, rect.x + rect.w * 0.62, rect.y + 12, rect.x + rect.w * 0.62, rect.y + rect.h - 12, 'rgba(0, 0, 0, 0.16)', 1);
}

function drawPipeBundle(ctx, rect, pal) {
  const horizontal = rect.w >= rect.h;
  const length = horizontal ? rect.w : rect.h;
  const span = horizontal ? rect.h : rect.w;
  const count = span > 100 ? 3 : 2;
  const radius = Math.max(6, Math.min(span / (count + 1) * 0.62, 16));

  for (let i = 0; i < count; i += 1) {
    const offset = ((i + 1) / (count + 1)) * span;
    if (horizontal) {
      const y = rect.y + offset;
      const gradient = ctx.createLinearGradient(0, y - radius, 0, y + radius);
      gradient.addColorStop(0, shade(pal.metal, -0.28));
      gradient.addColorStop(0.32, pal.metal);
      gradient.addColorStop(0.62, shade(pal.metalDark, 0.05));
      gradient.addColorStop(1, pal.metalDeep);
      fillRound(ctx, rect.x, y - radius, rect.w, radius * 2, radius, gradient);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fillRect(rect.x + 4, y - radius + 2, rect.w - 8, 2);
      if (i === 0) {
        for (let x = rect.x + 26; x < rect.x + rect.w - 20; x += 70) {
          fillRound(ctx, x, y - radius - 3, 5, radius * 2 + 6, 2, shade(pal.metalDark, -0.3));
        }
      }
    } else {
      const x = rect.x + offset;
      const gradient = ctx.createLinearGradient(x - radius, 0, x + radius, 0);
      gradient.addColorStop(0, shade(pal.metal, -0.28));
      gradient.addColorStop(0.32, pal.metal);
      gradient.addColorStop(0.62, shade(pal.metalDark, 0.05));
      gradient.addColorStop(1, pal.metalDeep);
      fillRound(ctx, x - radius, rect.y, radius * 2, rect.h, radius, gradient);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.fillRect(x - radius + 2, rect.y + 4, 2, rect.h - 8);
      if (i === 0) {
        for (let y = rect.y + 26; y < rect.y + rect.h - 20; y += 70) {
          fillRound(ctx, x - radius - 3, y, radius * 2 + 6, 5, 2, shade(pal.metalDark, -0.3));
        }
      }
    }
  }
}

function drawMachineBlock(ctx, rect, pal, time) {
  const gradient = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
  gradient.addColorStop(0, shade(pal.propTop, 0.16));
  gradient.addColorStop(0.4, pal.prop);
  gradient.addColorStop(1, shade(pal.prop, -0.35));
  fillRound(ctx, rect.x, rect.y, rect.w, rect.h, 8, gradient);

  // Top plate.
  fillRound(ctx, rect.x + 5, rect.y + 5, rect.w - 10, 10, 4, shade(pal.metalDark, -0.1));
  fillRound(ctx, rect.x + 6, rect.y + 6, rect.w - 12, 4, 2, 'rgba(255, 255, 255, 0.12)');

  // Vent grille.
  const ventX = rect.x + rect.w - 58;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  roundRect(ctx, ventX, rect.y + 24, 42, rect.h - 42, 4);
  ctx.fill();
  for (let y = rect.y + 28; y < rect.y + rect.h - 22; y += 6) {
    ctx.fillStyle = 'rgba(140, 150, 160, 0.18)';
    ctx.fillRect(ventX + 5, y, 32, 2);
  }

  // Warning plate.
  hazardStripes(ctx, rect.x + 14, rect.y + rect.h - 24, Math.max(12, Math.min(90, rect.w - 90)), 10, pal, 0.5);

  // Status lights.
  const blink = 0.35 + Math.sin(time * 2.4) * 0.25;
  ellipse(ctx, rect.x + 20, rect.y + 28, 3, 3, `rgba(110, 231, 168, ${blink})`);
  ellipse(ctx, rect.x + 32, rect.y + 28, 3, 3, `rgba(255, 140, 158, ${0.2 + blink * 0.3})`);

  // Side pipe.
  fillRound(ctx, rect.x + 12, rect.y + 38, 8, rect.h - 62, 4, shade(pal.metalDark, -0.15));
  fillRound(ctx, rect.x + 13, rect.y + 40, 2, rect.h - 66, 1, 'rgba(255, 255, 255, 0.14)');
}

function drawCrateStack(ctx, rect, pal) {
  const columns = rect.w > 160 ? 2 : 1;
  const rows = rect.h > 90 ? 2 : 1;
  const gap = 5;
  const cw = (rect.w - gap * (columns + 1)) / columns;
  const ch = (rect.h - gap * (rows + 1)) / rows;

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = rect.x + gap + column * (cw + gap);
      const y = rect.y + gap + row * (ch + gap);
      fillRound(ctx, x, y, cw, ch, 4, shade(pal.wood, -0.2));
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.lineWidth = 1;
      roundRect(ctx, x + 1, y + 1, cw - 2, ch - 2, 3);
      ctx.stroke();
      // Planks.
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.fillRect(x + 4, y + 4, cw - 8, 2);
      // Diagonal brace.
      line(ctx, x + 5, y + ch - 6, x + cw - 6, y + 5, shade(pal.woodLight, 0.5), 2);
      line(ctx, x + 5, y + ch - 8, x + cw - 8, y + 3, 'rgba(0, 0, 0, 0.25)', 1);
      // Nails.
      ctx.fillStyle = 'rgba(20, 20, 20, 0.6)';
      ctx.fillRect(x + 5, y + 5, 2, 2);
      ctx.fillRect(x + cw - 7, y + 5, 2, 2);
      ctx.fillRect(x + 5, y + ch - 7, 2, 2);
      ctx.fillRect(x + cw - 7, y + ch - 7, 2, 2);
    }
  }

  // Loose tarp / rope.
  ctx.strokeStyle = 'rgba(95, 120, 135, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(rect.x + 8, rect.y + rect.h * 0.7);
  ctx.quadraticCurveTo(rect.x + rect.w * 0.5, rect.y + rect.h + 4, rect.x + rect.w - 8, rect.y + rect.h * 0.6);
  ctx.stroke();
}

function drawLamp(ctx, rect, pal, time) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const flicker = 0.82 + Math.sin(time * 3.1 + cx * 0.02) * 0.08 + Math.sin(time * 13.7) * 0.02;

  glow(ctx, cx, cy + 10, Math.max(rect.w, rect.h) * 1.5, tint(pal.accent, 0.16 * flicker), 6);

  // Base.
  ellipse(ctx, cx, cy + rect.h * 0.28, rect.w * 0.34, rect.h * 0.18, shade(pal.metalDeep, 0.05));
  // Stand.
  fillRound(ctx, cx - 3, cy - rect.h * 0.2, 6, rect.h * 0.48, 3, pal.metalDark);
  // Housing.
  fillRound(ctx, cx - rect.w * 0.34, cy - rect.h * 0.36, rect.w * 0.68, rect.h * 0.26, 5, shade(pal.metalDark, -0.15));
  // Lens.
  const lensGradient = ctx.createLinearGradient(cx, cy - rect.h * 0.34, cx, cy - rect.h * 0.08);
  lensGradient.addColorStop(0, tint(pal.accent, 0.95));
  lensGradient.addColorStop(1, tint(pal.accent, 0.2));
  fillRound(ctx, cx - rect.w * 0.28, cy - rect.h * 0.33, rect.w * 0.56, 7, 3, lensGradient);
  glow(ctx, cx, cy - rect.h * 0.28, rect.w * 0.9, tint(pal.accent, 0.3 * flicker), 2);
}

function drawDeskTop(ctx, rect, pal) {
  structureShadow(ctx, rect, 6);
  // Legs visible under the top.
  ctx.fillStyle = shade(pal.metalDeep, -0.1);
  ctx.fillRect(rect.x + 6, rect.y + rect.h - 8, 6, 8);
  ctx.fillRect(rect.x + rect.w - 12, rect.y + rect.h - 8, 6, 8);

  const gradient = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
  gradient.addColorStop(0, pal.woodLight);
  gradient.addColorStop(0.6, pal.wood);
  gradient.addColorStop(1, shade(pal.wood, -0.3));
  fillRound(ctx, rect.x, rect.y, rect.w, rect.h, 5, gradient);
  fillRound(ctx, rect.x + 2, rect.y + 2, rect.w - 4, 3, 1, 'rgba(255, 255, 255, 0.1)');

  // Drawer line and handle.
  line(ctx, rect.x + rect.w - 42, rect.y + 4, rect.x + rect.w - 42, rect.y + rect.h - 4, 'rgba(0, 0, 0, 0.3)', 1);
  fillRound(ctx, rect.x + rect.w - 32, rect.y + rect.h / 2 - 2, 16, 4, 2, 'rgba(180, 180, 180, 0.4)');

  // Papers and mug.
  ctx.save();
  ctx.translate(rect.x + 22, rect.y + 14);
  ctx.rotate(-0.08);
  ctx.fillStyle = pal.paper;
  ctx.fillRect(0, 0, 30, 20);
  ctx.strokeStyle = pal.paperLine;
  ctx.lineWidth = 1;
  for (let i = 0; i < 4; i += 1) {
    line(ctx, 3, 4 + i * 4, 26, 4 + i * 4, pal.paperLine, 1);
  }
  ctx.restore();

  ellipse(ctx, rect.x + rect.w - 30, rect.y + 16, 6, 6, '#3a4b56');
  ellipse(ctx, rect.x + rect.w - 30, rect.y + 15, 4.2, 4.2, '#18242c');
  ctx.strokeStyle = 'rgba(190, 220, 235, 0.35)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(rect.x + rect.w - 21, rect.y + 16, 4, -1.2, 1.2);
  ctx.stroke();
}

function drawTurbine(ctx, rect, pal, time) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const radius = Math.min(rect.w, rect.h) * 0.46;
  const spin = time * 0.35;

  // Housing.
  const gradient = ctx.createRadialGradient(cx, cy - radius * 0.3, radius * 0.2, cx, cy, radius);
  gradient.addColorStop(0, shade(pal.metal, 0.06));
  gradient.addColorStop(1, shade(pal.metalDark, -0.25));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TAU);
  ctx.fill();
  strokeRound(ctx, cx - radius, cy - radius, radius * 2, radius * 2, radius, 'rgba(0, 0, 0, 0.3)', 2);

  // Intake slats.
  for (let i = 0; i < 10; i += 1) {
    const angle = spin + (i / 10) * TAU;
    ctx.strokeStyle = 'rgba(20, 24, 28, 0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * radius * 0.4, cy + Math.sin(angle) * radius * 0.4);
    ctx.lineTo(cx + Math.cos(angle) * radius * 0.9, cy + Math.sin(angle) * radius * 0.9);
    ctx.stroke();
  }

  // Hub.
  const hub = ctx.createRadialGradient(cx - 2, cy - 3, 1, cx, cy, radius * 0.3);
  hub.addColorStop(0, shade(pal.metal, 0.3));
  hub.addColorStop(1, pal.metalDeep);
  ctx.fillStyle = hub;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.3, 0, TAU);
  ctx.fill();
  ellipse(ctx, cx, cy, radius * 0.1, radius * 0.1, 'rgba(255, 255, 255, 0.22)');

  // Bolts around the rim.
  ctx.fillStyle = 'rgba(20, 22, 26, 0.6)';
  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * TAU;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * radius * 0.96, cy + Math.sin(angle) * radius * 0.96, 1.8, 0, TAU);
    ctx.fill();
  }
}

function drawHatch(ctx, rect, pal) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rx = rect.w / 2;
  const ry = rect.h / 2;

  ellipse(ctx, cx + 3, cy + 5, rx, ry, 'rgba(0, 0, 0, 0.45)');
  ellipse(ctx, cx, cy, rx, ry, shade(pal.metalDark, -0.2));
  ellipse(ctx, cx, cy, rx * 0.86, ry * 0.86, shade(pal.metal, -0.16));
  strokeRound(ctx, cx - rx, cy - ry, rx * 2, ry * 2, Math.min(rx, ry), 'rgba(0, 0, 0, 0.4)', 2);

  // Spokes.
  for (let i = 0; i < 4; i += 1) {
    const angle = (i / 4) * Math.PI + Math.PI / 4;
    line(
      ctx,
      cx - Math.cos(angle) * rx * 0.8,
      cy - Math.sin(angle) * ry * 0.8,
      cx + Math.cos(angle) * rx * 0.8,
      cy + Math.sin(angle) * ry * 0.8,
      'rgba(0, 0, 0, 0.32)',
      3,
    );
  }
  ellipse(ctx, cx, cy, rx * 0.18, ry * 0.18, shade(pal.metalDark, -0.1));
  ellipse(ctx, cx - 2, cy - 2, rx * 0.07, ry * 0.07, 'rgba(255, 255, 255, 0.25)');
}

function drawStructure(ctx, rect, pal, time) {
  const kind = rect.kind || 'wall';

  if (kind === 'lamp') {
    drawLamp(ctx, rect, pal, time);
    return;
  }

  structureShadow(ctx, rect, kind === 'hatch' || kind === 'turbine' ? 20 : 9);

  switch (kind) {
    case 'bunk':
      drawBunk(ctx, rect, pal);
      break;
    case 'pipe':
      drawPipeBundle(ctx, rect, pal);
      break;
    case 'machine':
      drawMachineBlock(ctx, rect, pal, time);
      break;
    case 'crate':
      drawCrateStack(ctx, rect, pal);
      break;
    case 'desk':
      drawDeskTop(ctx, rect, pal);
      break;
    case 'turbine':
      drawTurbine(ctx, rect, pal, time);
      break;
    case 'hatch':
      drawHatch(ctx, rect, pal);
      break;
    default:
      drawWallBlock(ctx, rect, pal);
      break;
  }
}

/* ------------------------------------------------------------------ */
/* interactive objects                                                 */
/* ------------------------------------------------------------------ */

function statusColor(object, pal) {
  if (object.status === 'locked') return pal.red;
  if (object.status === 'completed' || object.status === 'unlocked') return pal.green;
  return pal.accent;
}

function isLocked(object) {
  return object.status === 'locked';
}

function isDone(object) {
  return object.status === 'completed' || object.status === 'unlocked';
}

function drawLabel(ctx, text, x, y, pal, { accent = false } = {}) {
  ctx.font = '600 11px "Avenir Next", system-ui, sans-serif';
  const width = Math.min(230, ctx.measureText(text).width + 20);
  const left = x - width / 2;
  ctx.fillStyle = 'rgba(6, 8, 10, 0.88)';
  roundRect(ctx, left, y - 11, width, 22, 7);
  ctx.fill();
  ctx.strokeStyle = accent ? pal.accent : 'rgba(255, 255, 255, 0.13)';
  ctx.lineWidth = 1;
  roundRect(ctx, left, y - 11, width, 22, 7);
  ctx.stroke();
  ctx.fillStyle = accent ? pal.accent : 'rgba(225, 240, 247, 0.84)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5, width - 14);

  ctx.fillStyle = accent ? pal.accent : 'rgba(255, 255, 255, 0.13)';
  ctx.beginPath();
  ctx.moveTo(x - 4, y + 11);
  ctx.lineTo(x + 4, y + 11);
  ctx.lineTo(x, y + 15);
  ctx.closePath();
  ctx.fill();
}

function drawDoor(ctx, object, pal, near, time) {
  const open = isDone(object);
  const locked = isLocked(object);
  const w = object.w || 44;
  const h = object.h || 104;
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const color = statusColor(object, pal);

  if (!locked && !open) {
    const pulse = 0.2 + Math.sin(time * 2.4) * 0.08;
    glow(ctx, object.x, object.y, 74, tint(pal.accent, pulse), 8);
  }

  // Recess and frame.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  roundRect(ctx, x - 4, y - 4, w + 8, h + 8, 8);
  ctx.fill();
  fillRound(ctx, x, y, w, h, 6, shade(pal.metalDark, -0.35));

  // Sliding panels.
  const gap = open ? w * 0.26 : 1.5;
  const panelW = open ? w * 0.34 : (w - 4) / 2;
  const panelGradient = ctx.createLinearGradient(0, y, 0, y + h);
  panelGradient.addColorStop(0, shade(pal.metal, -0.12));
  panelGradient.addColorStop(0.5, shade(pal.metalDark, 0.08));
  panelGradient.addColorStop(1, shade(pal.metalDark, -0.28));

  const leftX = open ? x + 2 : x + 2;
  fillRound(ctx, leftX, y + 2, panelW, h - 4, 4, panelGradient);
  fillRound(ctx, x + w - 2 - panelW, y + 2, panelW, h - 4, 4, panelGradient);

  if (!open) {
    line(ctx, object.x, y + 4, object.x, y + h - 4, 'rgba(0, 0, 0, 0.5)', 2);
  } else {
    const opening = ctx.createLinearGradient(0, y, 0, y + h);
    opening.addColorStop(0, 'rgba(110, 231, 168, 0.05)');
    opening.addColorStop(0.55, 'rgba(110, 231, 168, 0.28)');
    opening.addColorStop(1, 'rgba(110, 231, 168, 0.6)');
    ctx.fillStyle = opening;
    ctx.fillRect(x + w * 0.34, y + 6, w * 0.32, h - 12);
    const shimmer = 0.3 + Math.sin(time * 3.4) * 0.16;
    glow(ctx, object.x, y + h * 0.7, 60, `rgba(110, 231, 168, ${shimmer * 0.4})`, 4);
  }

  // Warning stripes at the base.
  hazardStripes(ctx, x + 3, y + h - 16, w - 6, 9, pal, 0.55);

  // Status light.
  const blink = 0.45 + Math.sin(time * 2.8 + object.x) * 0.25;
  glow(ctx, object.x, y - 2, 22, tint(color, blink * 0.5), 2);
  ellipse(ctx, object.x, y - 2, 4, 4, color);
  ellipse(ctx, object.x - 1, y - 3, 1.6, 1.6, 'rgba(255, 255, 255, 0.5)');

  // Handle.
  fillRound(ctx, x + w / 2 - 10, y + h * 0.48, 20, 4, 2, 'rgba(220, 225, 230, 0.35)');

  if (near) drawLabel(ctx, object.label, object.x, y - 20, pal, { accent: true });
}

function drawExit(ctx, object, pal, near, time) {
  const w = object.w || 58;
  const h = object.h || 106;
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const color = isLocked(object) ? pal.red : pal.green;
  const pulse = 0.45 + Math.sin(time * 2.4) * 0.18;

  glow(ctx, object.x, object.y, 118, tint(color, pulse * 0.28), 10);

  // Heavy frame.
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x - 8, y + h);
  ctx.lineTo(x - 8, y + 16);
  ctx.quadraticCurveTo(x - 8, y - 6, x + 12, y - 6);
  ctx.lineTo(x + w - 12, y - 6);
  ctx.quadraticCurveTo(x + w + 8, y - 6, x + w + 8, y + 16);
  ctx.lineTo(x + w + 8, y + h);
  ctx.closePath();
  ctx.fillStyle = shade(pal.metalDark, -0.4);
  ctx.fill();
  ctx.strokeStyle = tint(color, 0.5);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  // Opening with light gradient.
  const opening = ctx.createLinearGradient(0, y, 0, y + h);
  opening.addColorStop(0, tint(color, 0.12));
  opening.addColorStop(0.5, tint(color, 0.42));
  opening.addColorStop(1, tint(color, 0.9));
  fillRound(ctx, x + 2, y + 6, w - 4, h - 8, 7, opening);

  // Chevrons pulling the eye out.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i += 1) {
    const cy = y + h * 0.34 + i * 16 + ((time * 18) % 16);
    ctx.globalAlpha = Math.max(0, 0.5 - i * 0.12);
    ctx.beginPath();
    ctx.moveTo(object.x - 10, cy);
    ctx.lineTo(object.x, cy + 8);
    ctx.lineTo(object.x + 10, cy);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Frame bolts.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  for (let i = 0; i < 4; i += 1) {
    ctx.beginPath();
    ctx.arc(x - 1, y + 18 + i * ((h - 24) / 3), 2, 0, TAU);
    ctx.arc(x + w + 1, y + 18 + i * ((h - 24) / 3), 2, 0, TAU);
    ctx.fill();
  }

  if (near) drawLabel(ctx, object.label, object.x, y - 20, pal, { accent: true });
}

function drawPanel(ctx, object, pal, near, time) {
  const locked = isLocked(object);
  const done = isDone(object);
  const color = statusColor(object, pal);
  const w = Math.max(46, Math.min(object.w || 58, 92));
  const h = Math.max(52, Math.min(object.h || 68, 96));
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const consoleStyle = object.kind === 'console' || object.kind === 'rack';

  if (!locked) {
    const pulse = done ? 0.18 : 0.3 + Math.sin(time * 3.2 + object.x * 0.02) * 0.12;
    glow(ctx, object.x, object.y, Math.max(w, h) * 1.3, tint(color, pulse), 6);
  }

  // Mount / housing.
  const body = ctx.createLinearGradient(x, y, x, y + h);
  body.addColorStop(0, shade(pal.metal, -0.06));
  body.addColorStop(0.35, shade(pal.metalDark, 0.02));
  body.addColorStop(1, shade(pal.metalDark, -0.34));
  fillRound(ctx, x, y, w, h, 6, body);
  strokeRound(ctx, x, y, w, h, 6, 'rgba(0, 0, 0, 0.45)', 1.5);

  if (consoleStyle) {
    // Angled console screen and keyboard.
    const screenX = x + 7;
    const screenY = y + 7;
    const screenW = w - 14;
    const screenH = h * 0.55;
    drawScreen(ctx, screenX, screenY, screenW, screenH, color, locked, done, time);
    ctx.fillStyle = 'rgba(10, 12, 14, 0.8)';
    roundRect(ctx, x + 6, y + h - 17, w - 12, 11, 3);
    ctx.fill();
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 6; j += 1) {
        ctx.fillStyle = 'rgba(160, 170, 180, 0.28)';
        ctx.fillRect(x + 9 + j * ((w - 18) / 6), y + h - 14 + i * 2.4, 2, 1.4);
      }
    }
  } else {
    // Bezel and screen.
    fillRound(ctx, x + 5, y + 5, w - 10, h * 0.52, 4, 'rgba(0, 0, 0, 0.55)');
    drawScreen(ctx, x + 8, y + 8, w - 16, h * 0.52 - 6, color, locked, done, time);

    // Keypad.
    const padY = y + h * 0.62;
    for (let row = 0; row < 2; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        ctx.fillStyle = 'rgba(190, 198, 206, 0.28)';
        roundRect(ctx, x + 10 + col * ((w - 20) / 3), padY + row * 10, 7, 6, 1.5);
        ctx.fill();
      }
    }

    // Status LED.
    const blink = 0.5 + Math.sin(time * 3.6) * 0.3;
    ellipse(ctx, x + w - 12, y + h - 12, 2.6, 2.6, tint(color, locked ? 0.4 : blink));

    // Cable.
    ctx.strokeStyle = 'rgba(10, 12, 14, 0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(object.x, y + h);
    ctx.quadraticCurveTo(object.x + 6, y + h + 12, object.x - 2, y + h + 18);
    ctx.stroke();
  }

  if (object.terminal) {
    // Security terminal marker: a small shield on the bezel.
    const sx = x + w - 12;
    const sy = y + 9;
    ctx.fillStyle = tint(color, 0.8);
    ctx.beginPath();
    ctx.moveTo(sx, sy - 4);
    ctx.lineTo(sx + 5, sy - 2);
    ctx.lineTo(sx + 5, sy + 3);
    ctx.lineTo(sx, sy + 6);
    ctx.lineTo(sx - 5, sy + 3);
    ctx.lineTo(sx - 5, sy - 2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(10, 12, 14, 0.7)';
    ctx.fillRect(sx - 1, sy - 1, 2, 4);
  }

  if (near) drawLabel(ctx, object.label, object.x, y - 18, pal, { accent: true });
  else if (object.terminal) drawLabel(ctx, object.label, object.x, y - 18, pal);
}

function drawScreen(ctx, x, y, w, h, color, locked, done, time) {
  const base = locked ? 'rgba(18, 20, 22, 0.95)' : tint(color, 0.18);
  fillRound(ctx, x, y, w, h, 3, base);

  if (!locked) {
    const gradient = ctx.createLinearGradient(x, y, x, y + h);
    gradient.addColorStop(0, tint(color, 0.05));
    gradient.addColorStop(0.5, tint(color, 0.24));
    gradient.addColorStop(1, tint(color, 0.08));
    fillRound(ctx, x + 1, y + 1, w - 2, h - 2, 2, gradient);

    // Scanlines.
    ctx.globalAlpha = 0.25;
    for (let sy = y + 2; sy < y + h - 2; sy += 3) {
      ctx.fillStyle = tint(color, 0.4);
      ctx.fillRect(x + 2, sy, w - 4, 1);
    }
    ctx.globalAlpha = 1;

    // Moving readout bar.
    const barY = y + 3 + ((time * 22) % Math.max(4, h - 8));
    ctx.fillStyle = tint(color, 0.55);
    ctx.fillRect(x + 3, barY, w - 6, 1.5);

    if (done) {
      // Check mark.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + w * 0.34, y + h * 0.52);
      ctx.lineTo(x + w * 0.46, y + h * 0.66);
      ctx.lineTo(x + w * 0.68, y + h * 0.36);
      ctx.stroke();
    } else {
      // Blinking cursor.
      if (Math.sin(time * 5) > 0) {
        ctx.fillStyle = tint(color, 0.9);
        ctx.fillRect(x + w * 0.58, y + h * 0.46, w * 0.18, 2);
      }
      ctx.fillStyle = tint(color, 0.5);
      ctx.fillRect(x + w * 0.22, y + h * 0.32, w * 0.36, 2);
    }
  } else {
    // Dead glass with a faint red cross.
    ctx.strokeStyle = 'rgba(255, 140, 158, 0.35)';
    ctx.lineWidth = 1.4;
    line(ctx, x + w * 0.4, y + h * 0.42, x + w * 0.6, y + h * 0.58, 'rgba(255, 140, 158, 0.35)', 1.4);
    line(ctx, x + w * 0.6, y + h * 0.42, x + w * 0.4, y + h * 0.58, 'rgba(255, 140, 158, 0.35)', 1.4);
  }

  // Glass reflection.
  const glass = ctx.createLinearGradient(x, y, x + w, y + h);
  glass.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  glass.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)');
  glass.addColorStop(1, 'rgba(255, 255, 255, 0)');
  fillRound(ctx, x + 1, y + 1, w - 2, h - 2, 2, glass);
}

function drawLock(ctx, object, pal, near, time) {
  const locked = isLocked(object);
  const done = isDone(object);
  const color = locked ? pal.red : done ? pal.green : pal.accent;
  const w = Math.max(34, object.w || 56);
  const h = Math.max(38, object.h || 66);
  const bodyW = w * 0.72;
  const bodyH = h * 0.56;
  const x = object.x - bodyW / 2;
  const y = object.y - bodyH * 0.35;

  if (!locked) glow(ctx, object.x, object.y, 56, tint(color, 0.22 + Math.sin(time * 2.5) * 0.08), 6);

  // Shackle.
  ctx.strokeStyle = shade(pal.metal, -0.14);
  ctx.lineWidth = Math.max(5, w * 0.11);
  ctx.beginPath();
  ctx.arc(object.x, y - bodyH * 0.08, bodyW * 0.32, Math.PI, TAU);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(object.x, y - bodyH * 0.1, bodyW * 0.32, Math.PI * 1.15, TAU * 0.95);
  ctx.stroke();

  // Body.
  const gradient = ctx.createLinearGradient(x, y, x, y + bodyH);
  gradient.addColorStop(0, shade(pal.metal, -0.02));
  gradient.addColorStop(0.5, shade(pal.metalDark, 0.05));
  gradient.addColorStop(1, shade(pal.metalDark, -0.35));
  fillRound(ctx, x, y, bodyW, bodyH, 7, gradient);
  strokeRound(ctx, x, y, bodyW, bodyH, 7, tint(color, 0.45), 1.5);

  // Keyhole / indicator.
  if (locked) {
    ellipse(ctx, object.x, y + bodyH * 0.42, 3, 3, 'rgba(8, 10, 12, 0.8)');
    ctx.fillStyle = 'rgba(8, 10, 12, 0.8)';
    ctx.fillRect(object.x - 1, y + bodyH * 0.42, 2, bodyH * 0.2);
  } else {
    const blink = 0.55 + Math.sin(time * 4) * 0.3;
    ellipse(ctx, object.x, y + bodyH * 0.5, 4, 4, tint(color, blink));
    glow(ctx, object.x, y + bodyH * 0.5, 22, tint(color, 0.3), 2);
  }

  // Rivets.
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  for (const [rx, ry] of [
    [0.16, 0.2],
    [0.84, 0.2],
    [0.16, 0.8],
    [0.84, 0.8],
  ]) {
    ctx.beginPath();
    ctx.arc(x + bodyW * rx, y + bodyH * ry, 1.4, 0, TAU);
    ctx.fill();
  }

  if (near) drawLabel(ctx, object.label, object.x, y - bodyH * 0.55, pal, { accent: true });
}

function drawLocker(ctx, object, pal, near, time) {
  const locked = isLocked(object);
  const done = isDone(object);
  const color = statusColor(object, pal);
  const w = Math.max(40, object.w || 54);
  const h = Math.max(50, object.h || 62);
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const medical = /medical/i.test(object.key) || /medical/i.test(object.label);

  if (!locked) glow(ctx, object.x, object.y, 52, tint(color, 0.14), 6);

  // Cabinet.
  const gradient = ctx.createLinearGradient(x, y, x, y + h);
  gradient.addColorStop(0, shade(pal.metal, -0.04));
  gradient.addColorStop(0.4, shade(pal.metalDark, 0.04));
  gradient.addColorStop(1, shade(pal.metalDark, -0.32));
  fillRound(ctx, x, y, w, h, 5, gradient);
  strokeRound(ctx, x, y, w, h, 5, 'rgba(0, 0, 0, 0.4)', 1.4);

  // Door seam.
  line(ctx, x + 6, y + 6, x + 6, y + h - 6, 'rgba(0, 0, 0, 0.28)', 1);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.strokeRect(x + 8, y + 8, w - 16, h - 24);

  // Vents.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  for (let i = 0; i < 3; i += 1) {
    ctx.fillRect(x + 12, y + 12 + i * 5, w - 24, 2);
  }

  // Medical cross.
  if (medical) {
    ctx.fillStyle = 'rgba(220, 105, 120, 0.7)';
    ctx.fillRect(object.x - 3, y + h - 30, 6, 18);
    ctx.fillRect(object.x - 9, y + h - 24, 18, 6);
  }

  // Handle + status.
  fillRound(ctx, x + w - 16, object.y - 6, 5, 12, 2, 'rgba(210, 216, 222, 0.4)');
  const blink = 0.4 + Math.sin(time * 3.2) * 0.22;
  ellipse(ctx, x + 13, y + h - 9, 2.4, 2.4, tint(color, locked ? 0.4 : blink));

  if (near) drawLabel(ctx, object.label, object.x, y - 16, pal, { accent: true });
}

function drawContainer(ctx, object, pal, near, time) {
  const locked = isLocked(object);
  const done = isDone(object);
  const color = statusColor(object, pal);
  const w = Math.max(40, object.w || 62);
  const h = Math.max(38, object.h || 58);
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  if (!locked) glow(ctx, object.x, object.y, 56, tint(color, 0.18 + (done ? 0 : Math.sin(time * 2.6) * 0.07)), 6);

  // Crate body.
  const gradient = ctx.createLinearGradient(x, y, x, y + h);
  gradient.addColorStop(0, pal.woodLight);
  gradient.addColorStop(0.5, pal.wood);
  gradient.addColorStop(1, shade(pal.wood, -0.4));
  fillRound(ctx, x, y, w, h, 5, gradient);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.lineWidth = 1.4;
  roundRect(ctx, x, y, w, h, 5);
  ctx.stroke();

  // Metal straps.
  const strap = shade(pal.metal, -0.12);
  ctx.fillStyle = strap;
  ctx.fillRect(x + w * 0.18, y, 5, h);
  ctx.fillRect(x + w * 0.78, y, 5, h);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(x + w * 0.18 + 1, y, 1.5, h);
  ctx.fillRect(x + w * 0.78 + 1, y, 1.5, h);

  // Lid seam.
  line(ctx, x + 2, y + h * 0.26, x + w - 2, y + h * 0.26, 'rgba(0, 0, 0, 0.4)', 1.5);

  // Electronic seal keypad.
  fillRound(ctx, object.x - 9, y + h * 0.4, 18, 13, 2, 'rgba(10, 12, 14, 0.85)');
  const blink = 0.45 + Math.sin(time * 3.8) * 0.25;
  ellipse(ctx, object.x - 5, y + h * 0.4 + 6, 1.8, 1.8, tint(color, blink));
  ellipse(ctx, object.x, y + h * 0.4 + 4, 1.2, 1.2, 'rgba(180, 190, 200, 0.4)');
  ellipse(ctx, object.x + 5, y + h * 0.4 + 6, 1.2, 1.2, 'rgba(180, 190, 200, 0.4)');

  // If unlocked, show the lid ajar with a warm interior.
  if (done) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    roundRect(ctx, x + 6, y + h * 0.3, w - 12, h * 0.2, 3);
    ctx.fill();
    glow(ctx, object.x, y + h * 0.35, 28, tint(color, 0.28), 2);
  }

  if (near) drawLabel(ctx, object.label, object.x, y - 16, pal, { accent: true });
}

function drawNote(ctx, object, pal, near) {
  const w = object.w || 42;
  const h = object.h || 48;
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(x + 3, y + 5, w, h);

  // Paper stack.
  ctx.save();
  ctx.translate(object.x, object.y);
  ctx.rotate(-0.06);
  ctx.fillStyle = pal.paperDark;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = pal.paper;
  ctx.fillRect(-w / 2 + 2, -h / 2 - 1, w - 3, h - 2);
  // Folded corner.
  ctx.fillStyle = pal.paperDark;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 8, -h / 2 - 1);
  ctx.lineTo(w / 2 - 1, -h / 2 + 6);
  ctx.lineTo(w / 2 - 8, -h / 2 + 6);
  ctx.closePath();
  ctx.fill();
  // Text lines.
  ctx.strokeStyle = pal.paperLine;
  ctx.lineWidth = 1;
  for (let i = 0; i < 5; i += 1) {
    line(ctx, -w / 2 + 6, -h / 2 + 10 + i * 6, w / 2 - 7 - (i === 4 ? 8 : 0), -h / 2 + 10 + i * 6, pal.paperLine, 1);
  }
  ctx.restore();

  // Pin.
  ellipse(ctx, object.x, y + 4, 2.2, 2.2, '#5d8fa3');
  ellipse(ctx, object.x - 0.6, y + 3.4, 0.8, 0.8, 'rgba(255, 255, 255, 0.5)');

  if (near) drawLabel(ctx, object.label, object.x, y - 14, pal, { accent: true });
}

function drawBoard(ctx, object, pal, near) {
  const w = object.w || 52;
  const h = object.h || 58;
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  roundRect(ctx, x + 4, y + 6, w, h, 4);
  ctx.fill();
  fillRound(ctx, x, y, w, h, 4, shade(pal.wood, -0.1));
  strokeRound(ctx, x, y, w, h, 4, 'rgba(0, 0, 0, 0.5)', 1.4);
  ctx.fillStyle = 'rgba(15, 30, 42, 0.35)';
  ctx.fillRect(x + 4, y + 4, w - 8, h - 8);

  // Pinned notes.
  const colors = [pal.paper, '#b9ccd6', '#cfe0e8'];
  for (let i = 0; i < 3; i += 1) {
    const nx = x + 7 + (i % 2) * (w * 0.46);
    const ny = y + 8 + Math.floor(i / 2) * (h * 0.44);
    const nw = w * 0.36;
    const nh = h * 0.34;
    ctx.fillStyle = colors[i];
    ctx.fillRect(nx, ny, nw, nh);
    ctx.strokeStyle = 'rgba(50, 75, 92, 0.4)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(nx + 2, ny + 2, nw - 4, nh - 4);
    line(ctx, nx + 4, ny + 6, nx + nw - 4, ny + 6, 'rgba(50, 75, 92, 0.35)', 0.8);
    line(ctx, nx + 4, ny + 10, nx + nw - 6, ny + 10, 'rgba(50, 75, 92, 0.3)', 0.8);
    ellipse(ctx, nx + nw / 2, ny + 3, 1.6, 1.6, '#5d8fa3');
  }

  if (near) drawLabel(ctx, object.label, object.x, y - 15, pal, { accent: true });
}

function drawRadio(ctx, object, pal, near, time) {
  const w = Math.max(36, object.w || 52);
  const h = Math.max(30, object.h || 44);
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  roundRect(ctx, x + 3, y + 5, w, h, 5);
  ctx.fill();
  const body = ctx.createLinearGradient(x, y, x, y + h);
  body.addColorStop(0, shade(pal.metalDark, 0.16));
  body.addColorStop(1, shade(pal.metalDark, -0.3));
  fillRound(ctx, x, y, w, h, 5, body);
  strokeRound(ctx, x, y, w, h, 5, 'rgba(0, 0, 0, 0.45)', 1.2);

  // Speaker grille.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  roundRect(ctx, x + 5, y + 6, w * 0.44, h - 12, 3);
  ctx.fill();
  ctx.fillStyle = 'rgba(160, 170, 180, 0.25)';
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      ctx.beginPath();
      ctx.arc(x + 9 + j * 6, y + 10 + i * ((h - 20) / 3), 1.2, 0, TAU);
      ctx.fill();
    }
  }

  // Dial and LED.
  ellipse(ctx, x + w * 0.72, y + h * 0.42, 5, 5, shade(pal.metal, -0.16));
  line(ctx, x + w * 0.72, y + h * 0.42, x + w * 0.72 + 3, y + h * 0.42 - 2, 'rgba(210, 235, 245, 0.6)', 1.2);
  const blink = 0.3 + Math.sin(time * 4.2) * 0.25;
  ellipse(ctx, x + w * 0.72, y + h * 0.7, 2, 2, tint(pal.green, blink));

  // Antenna.
  line(ctx, x + w - 8, y + 4, x + w - 2, y - 10, 'rgba(180, 190, 200, 0.6)', 2);
  ellipse(ctx, x + w - 2, y - 10, 1.8, 1.8, 'rgba(200, 210, 220, 0.7)');

  if (near) drawLabel(ctx, object.label, object.x, y - 15, pal, { accent: true });
}

function drawDeskObject(ctx, object, pal, near) {
  const w = object.w || 70;
  const h = object.h || 58;
  const rect = { x: object.x - w / 2, y: object.y - h / 2, w, h };
  const color = statusColor(object, pal);

  if (!isLocked(object)) glow(ctx, object.x, object.y, 62, tint(color, 0.12), 6);
  drawDeskTop(ctx, rect, pal);

  // Photograph / letter highlighted.
  ctx.save();
  ctx.translate(rect.x + w * 0.6, rect.y + 12);
  ctx.rotate(0.08);
  ctx.fillStyle = '#d3e2ea';
  ctx.fillRect(0, 0, 18, 14);
  ctx.fillStyle = 'rgba(70, 80, 90, 0.5)';
  ctx.fillRect(2, 2, 14, 8);
  ctx.restore();

  if (near) drawLabel(ctx, object.label, object.x, rect.y - 14, pal, { accent: true });
}

function drawBus(ctx, object, pal, near) {
  const w = object.w || 110;
  const h = object.h || 66;
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const color = statusColor(object, pal);

  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  roundRect(ctx, x + 4, y + 6, w, h, 10);
  ctx.fill();

  // Tilted, rusted hull.
  ctx.save();
  ctx.translate(object.x, object.y);
  ctx.rotate(-0.05);
  const body = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  body.addColorStop(0, '#4c6473');
  body.addColorStop(0.45, '#3a4f5c');
  body.addColorStop(1, '#26343d');
  fillRound(ctx, -w / 2, -h / 2, w, h, 8, body);

  // Windows.
  ctx.fillStyle = 'rgba(150, 195, 210, 0.28)';
  for (let i = 0; i < 4; i += 1) {
    roundRect(ctx, -w / 2 + 10 + i * ((w - 24) / 4), -h / 2 + 8, (w - 34) / 4, h * 0.34, 3);
    ctx.fill();
  }
  // Window frames.
  ctx.strokeStyle = 'rgba(20, 32, 40, 0.6)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 4; i += 1) {
    ctx.strokeRect(-w / 2 + 10 + i * ((w - 24) / 4), -h / 2 + 8, (w - 34) / 4, h * 0.34);
  }

  // Route stripe and door.
  ctx.fillStyle = 'rgba(190, 220, 235, 0.2)';
  ctx.fillRect(-w / 2 + 4, h * 0.1, w - 8, 4);
  ctx.fillStyle = 'rgba(20, 22, 24, 0.55)';
  ctx.fillRect(w * 0.18, -h * 0.1, w * 0.2, h * 0.5);
  ctx.fillStyle = 'rgba(190, 220, 235, 0.28)';
  ctx.fillRect(w * 0.2, -h * 0.04, w * 0.16, 2);

  // Wheels.
  ellipse(ctx, -w * 0.3, h / 2 - 2, 10, 5, '#141516');
  ellipse(ctx, w * 0.3, h / 2 - 2, 10, 5, '#141516');
  ctx.restore();

  // Rust patches.
  for (let i = 0; i < 4; i += 1) {
    ellipse(ctx, x + 14 + noise1(i, 44) * (w - 28), y + h * 0.7 + noise1(i, 45) * 8, 4 + noise1(i, 46) * 6, 2.4, 'rgba(70, 110, 125, 0.35)');
  }

  if (!isLocked(object)) glow(ctx, object.x, object.y, 74, tint(color, 0.1), 10);
  if (near) drawLabel(ctx, object.label, object.x, y - 14, pal, { accent: true });
}

function drawRack(ctx, object, pal, near, time) {
  const w = Math.max(36, object.w || 68);
  const h = Math.max(36, object.h || 54);
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const isServer = object.kind === 'rack';
  const color = statusColor(object, pal);

  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  ctx.fillRect(x + 4, y + 6, w, h);
  fillRound(ctx, x, y, w, h, 4, shade(pal.metalDark, -0.28));
  strokeRound(ctx, x, y, w, h, 4, 'rgba(0, 0, 0, 0.5)', 1.2);

  if (isServer) {
    // Stacked server units.
    const units = Math.max(3, Math.floor(h / 14));
    for (let i = 0; i < units; i += 1) {
      const uy = y + 5 + i * ((h - 10) / units);
      fillRound(ctx, x + 5, uy, w - 10, (h - 10) / units - 3, 2, 'rgba(20, 24, 28, 0.85)');
      ctx.fillStyle = 'rgba(160, 170, 180, 0.28)';
      ctx.fillRect(x + 8, uy + 3, 10, 1.4);
      const blink = 0.25 + Math.sin(time * 3 + i * 1.7) * 0.22;
      ellipse(ctx, x + w - 11, uy + 4, 1.6, 1.6, `rgba(110, 231, 168, ${blink})`);
    }
  } else {
    // Shelving with empty slots.
    const rows = 3;
    for (let i = 0; i < rows; i += 1) {
      const sy = y + 8 + i * ((h - 16) / rows);
      ctx.fillStyle = 'rgba(70, 100, 120, 0.5)';
      ctx.fillRect(x + 5, sy, w - 10, 2);
      // A few remaining items.
      if (i === 0) {
        ctx.fillStyle = 'rgba(150, 175, 190, 0.45)';
        ctx.fillRect(x + 10, sy - 9, 9, 8);
        ctx.fillRect(x + 24, sy - 7, 7, 6);
      }
      if (i === 2) {
        ctx.fillStyle = 'rgba(120, 150, 165, 0.4)';
        ctx.fillRect(x + 16, sy - 10, 12, 9);
      }
    }
  }

  if (!isLocked(object)) glow(ctx, object.x, object.y, 52, tint(color, 0.1), 6);
  if (near) drawLabel(ctx, object.label, object.x, y - 15, pal, { accent: true });
}

function drawDebris(ctx, object, pal, near) {
  const w = object.w || 70;
  const h = object.h || 44;
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.beginPath();
  ctx.ellipse(object.x, object.y + h * 0.24, w * 0.5, h * 0.22, 0, 0, TAU);
  ctx.fill();

  // Rubble chunks.
  for (let i = 0; i < 9; i += 1) {
    const rx = x + 8 + noise1(i, 51) * (w - 16);
    const ry = y + 8 + noise1(i, 52) * (h - 10);
    const size = 4 + noise1(i, 53) * 8;
    ctx.fillStyle = i % 3 === 0 ? shade(pal.metalDark, 0.08) : shade(pal.wall, -0.15);
    ctx.beginPath();
    ctx.moveTo(rx, ry - size);
    ctx.lineTo(rx + size, ry - size * 0.4);
    ctx.lineTo(rx + size * 0.7, ry + size * 0.6);
    ctx.lineTo(rx - size * 0.5, ry + size * 0.4);
    ctx.closePath();
    ctx.fill();
  }

  // Broken planks / rebar.
  line(ctx, x + 10, y + h * 0.7, x + w * 0.6, y + h * 0.3, shade(pal.woodLight, 0.3), 3);
  line(ctx, x + w * 0.5, y + h * 0.8, x + w - 8, y + h * 0.4, 'rgba(130, 160, 175, 0.4)', 2);

  if (near) drawLabel(ctx, object.label, object.x, y - 12, pal, { accent: true });
}

function drawSign(ctx, object, pal, near) {
  const w = object.w || 48;
  const h = object.h || 54;
  const x = object.x - w / 2;
  const y = object.y - h / 2;

  // Post.
  ctx.fillStyle = shade(pal.metalDark, -0.1);
  ctx.fillRect(object.x - 2.5, object.y, 5, h / 2);

  // Board.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
  roundRect(ctx, x + 3, y + 4, w, h * 0.6, 3);
  ctx.fill();
  fillRound(ctx, x, y, w, h * 0.6, 3, shade(pal.hazard, -0.5));
  strokeRound(ctx, x, y, w, h * 0.6, 3, 'rgba(110, 220, 244, 0.35)', 1.2);

  // Warning triangle + text lines.
  ctx.strokeStyle = 'rgba(150, 235, 250, 0.75)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(object.x, y + 7);
  ctx.lineTo(object.x + 9, y + h * 0.6 - 8);
  ctx.lineTo(object.x - 9, y + h * 0.6 - 8);
  ctx.closePath();
  ctx.stroke();
  line(ctx, object.x, y + 12, object.x, y + h * 0.6 - 13, 'rgba(150, 235, 250, 0.75)', 1.4);
  ellipse(ctx, object.x, y + h * 0.6 - 11, 1.2, 1.2, 'rgba(150, 235, 250, 0.75)');

  if (near) drawLabel(ctx, object.label, object.x, y - 12, pal, { accent: true });
}

function drawAntenna(ctx, object, pal, near, time) {
  const w = object.w || 60;
  const h = object.h || 86;
  const x = object.x - w / 2;
  const color = isDone(object) ? pal.green : pal.accent;

  // Mast.
  fillRound(ctx, object.x - 3, object.y - h / 2, 6, h, 3, shade(pal.metalDark, 0.05));
  line(ctx, object.x - 1, object.y - h / 2 + 4, object.x - 1, object.y + h / 2 - 4, 'rgba(255, 255, 255, 0.12)', 1);

  // Dish.
  ctx.save();
  ctx.translate(object.x, object.y - h * 0.18);
  ctx.rotate(-0.5);
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.44, h * 0.2, 0, 0, TAU);
  ctx.fillStyle = shade(pal.metal, -0.12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.3, h * 0.13, 0, 0, TAU);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.stroke();
  line(ctx, 0, 0, w * 0.3, -h * 0.06, 'rgba(200, 210, 220, 0.6)', 2);
  ellipse(ctx, w * 0.3, -h * 0.06, 3, 3, tint(color, 0.8));
  ctx.restore();

  if (!isLocked(object)) {
    // Signal arcs.
    for (let i = 0; i < 3; i += 1) {
      const radius = 14 + i * 12 + ((time * 10) % 12);
      ctx.strokeStyle = tint(color, Math.max(0, 0.42 - i * 0.1));
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(object.x + 10, object.y - h * 0.32, radius, -1.2, 0.2);
      ctx.stroke();
    }
  }

  if (near) drawLabel(ctx, object.label, object.x, object.y - h / 2 - 14, pal, { accent: true });
}

function drawBeacon(ctx, object, pal, near, time) {
  const w = object.w || 54;
  const h = object.h || 62;
  const color = isDone(object) ? pal.green : isLocked(object) ? pal.red : pal.accent;
  const pulse = 0.4 + Math.sin(time * 2.4) * 0.22;

  // Base.
  ellipse(ctx, object.x, object.y + h * 0.34, w * 0.36, h * 0.12, shade(pal.metalDark, -0.15));
  fillRound(ctx, object.x - 5, object.y - h * 0.1, 10, h * 0.46, 4, shade(pal.metalDark, -0.05));

  // Housing and lens.
  glow(ctx, object.x, object.y - h * 0.2, w * 1.1, tint(color, pulse * 0.3), 4);
  fillRound(ctx, object.x - w * 0.28, object.y - h * 0.36, w * 0.56, h * 0.3, 6, shade(pal.metal, -0.18));
  const lens = ctx.createLinearGradient(0, object.y - h * 0.34, 0, object.y - h * 0.08);
  lens.addColorStop(0, tint(color, 0.95));
  lens.addColorStop(1, tint(color, 0.3));
  fillRound(ctx, object.x - w * 0.22, object.y - h * 0.33, w * 0.44, h * 0.2, 4, lens);

  // Cage bars.
  ctx.strokeStyle = 'rgba(20, 22, 24, 0.55)';
  ctx.lineWidth = 1.4;
  for (let i = -1; i <= 1; i += 1) {
    line(ctx, object.x + i * 9, object.y - h * 0.35, object.x + i * 9, object.y - h * 0.08, 'rgba(20, 22, 24, 0.55)', 1.4);
  }

  if (near) drawLabel(ctx, object.label, object.x, object.y - h / 2 - 14, pal, { accent: true });
}

function drawTransmitter(ctx, object, pal, near, time, locked) {
  const h = object.h || 94;
  const color = locked ? pal.red : pal.green;
  const pulse = 0.4 + Math.sin(time * 2.2) * 0.2;

  glow(ctx, object.x, object.y, 120, tint(color, pulse * 0.3), 10);

  // Lattice mast.
  ctx.strokeStyle = shade(pal.metal, -0.2);
  ctx.lineWidth = 2.4;
  const top = object.y - h / 2;
  const bottom = object.y + h / 2;
  for (let i = 0; i < 4; i += 1) {
    const y1 = top + (i / 4) * h;
    const y2 = top + ((i + 1) / 4) * h;
    line(ctx, object.x - 12, y1, object.x + 12, y2, shade(pal.metal, -0.2), 2);
    line(ctx, object.x + 12, y1, object.x - 12, y2, shade(pal.metal, -0.2), 2);
  }
  line(ctx, object.x - 12, top, object.x - 12, bottom, shade(pal.metal, -0.12), 2.4);
  line(ctx, object.x + 12, top, object.x + 12, bottom, shade(pal.metal, -0.12), 2.4);

  // Emitter head.
  ellipse(ctx, object.x, top + 6, 9, 9, shade(pal.metalDark, -0.1));
  ellipse(ctx, object.x, top + 6, 5, 5, tint(color, 0.85));
  glow(ctx, object.x, top + 6, 30, tint(color, pulse * 0.5), 4);

  // Signal rings.
  for (let i = 0; i < 4; i += 1) {
    const radius = 18 + i * 16 + ((time * 14) % 16);
    ctx.strokeStyle = tint(color, Math.max(0, 0.4 - i * 0.08));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(object.x, top + 6, radius, 0, TAU);
    ctx.stroke();
  }

  if (near) drawLabel(ctx, object.label, object.x, top - 16, pal, { accent: true });
}

function drawGenerator(ctx, object, pal, near, time) {
  const w = Math.max(50, object.w || 100);
  const h = Math.max(44, object.h || 86);
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const color = statusColor(object, pal);

  if (!isLocked(object)) glow(ctx, object.x, object.y, 80, tint(color, 0.12), 8);

  // Skid and body.
  fillRound(ctx, x, y, w, h, 8, shade(pal.metalDark, -0.18));
  const body = ctx.createLinearGradient(0, y, 0, y + h);
  body.addColorStop(0, shade(pal.metal, -0.02));
  body.addColorStop(0.45, shade(pal.metalDark, 0.06));
  body.addColorStop(1, shade(pal.metalDark, -0.4));
  fillRound(ctx, x + 4, y + 4, w - 8, h - 8, 6, body);

  // Engine block vents.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  roundRect(ctx, x + 12, y + 18, w * 0.42, h - 34, 4);
  ctx.fill();
  for (let i = 0; i < 5; i += 1) {
    ctx.fillStyle = 'rgba(150, 158, 166, 0.2)';
    ctx.fillRect(x + 16, y + 24 + i * ((h - 44) / 5), w * 0.34, 2);
  }

  // Control box.
  fillRound(ctx, x + w * 0.62, y + 14, w * 0.28, h * 0.34, 3, 'rgba(10, 12, 14, 0.8)');
  ctx.fillStyle = tint(color, isLocked(object) ? 0.25 : 0.6);
  ctx.fillRect(x + w * 0.65, y + 18, w * 0.22, 4);
  ellipse(ctx, x + w * 0.71, y + 30, 2.2, 2.2, tint(color, 0.65));
  ellipse(ctx, x + w * 0.8, y + 30, 2.2, 2.2, 'rgba(255, 140, 158, 0.55)');

  // Fuel cap and pipe.
  ellipse(ctx, x + w * 0.8, y + h - 16, 7, 7, shade(pal.metal, -0.2));
  ellipse(ctx, x + w * 0.8, y + h - 16, 4, 4, shade(pal.metalDark, -0.1));
  ctx.strokeStyle = shade(pal.metal, -0.2);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x + 8, y + h - 10);
  ctx.lineTo(x + 4, y + h - 26);
  ctx.stroke();

  // Exhaust pipe.
  fillRound(ctx, x + w - 12, y - 6, 7, 18, 3, shade(pal.metal, -0.25));

  if (near) drawLabel(ctx, object.label, object.x, y - 16, pal, { accent: true });
}

function drawPickupIcon(ctx, object, pal, cx, cy, size) {
  const key = object.key || '';
  const scale = size / 30;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  if (/flashlight/.test(key)) {
    fillRound(ctx, -12, -4, 20, 8, 3, '#3d3f42');
    fillRound(ctx, -14, -5, 8, 10, 2, pal.accent);
    fillRound(ctx, -13, -3, 6, 6, 1.5, tint(pal.accent, 0.9));
    ctx.fillStyle = 'rgba(180, 235, 250, 0.35)';
    ctx.beginPath();
    ctx.moveTo(8, -6);
    ctx.lineTo(20, -11);
    ctx.lineTo(20, 11);
    ctx.lineTo(8, 6);
    ctx.closePath();
    ctx.fill();
    fillRound(ctx, -2, -6, 4, 12, 1.5, '#5b5e62');
  } else if (/fuel|canister/.test(key)) {
    fillRound(ctx, -9, -12, 18, 24, 3, '#38556b');
    fillRound(ctx, -7, -9, 14, 18, 2, '#4d7590');
    ctx.strokeStyle = 'rgba(20, 20, 20, 0.5)';
    ctx.lineWidth = 1.2;
    line(ctx, -5, -7, 5, 7, 'rgba(20, 20, 20, 0.5)', 1.2);
    line(ctx, 5, -7, -5, 7, 'rgba(20, 20, 20, 0.5)', 1.2);
    fillRound(ctx, -3, -15, 6, 4, 1.5, '#333');
  } else if (/parts|circuit|board/.test(key)) {
    fillRound(ctx, -11, -8, 22, 16, 2, '#1f5f5a');
    ctx.fillStyle = '#8fe0e8';
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 2; j += 1) {
        ctx.fillRect(-7 + i * 7, -4 + j * 7, 3, 3);
      }
    }
    ctx.strokeStyle = 'rgba(150, 230, 245, 0.4)';
    ctx.lineWidth = 1;
    ctx.strokeRect(-7, -2, 14, 6);
  } else if (/equipment|kit|case/.test(key)) {
    fillRound(ctx, -12, -9, 24, 18, 3, '#334b58');
    strokeRound(ctx, -12, -9, 24, 18, 3, 'rgba(140, 220, 240, 0.45)', 1.2);
    fillRound(ctx, -4, -11, 8, 4, 1.5, '#22333d');
    ctx.fillStyle = pal.accent;
    ctx.fillRect(-2, -4, 4, 8);
    ctx.fillRect(-5, -1, 10, 4);
  } else if (/food|ration|can/.test(key)) {
    fillRound(ctx, -8, -11, 16, 22, 4, '#8c8f92');
    fillRound(ctx, -7, -9, 14, 18, 3, '#b0b3b6');
    fillRound(ctx, -6, -5, 12, 10, 2, '#3f8899');
    ctx.fillStyle = 'rgba(220, 240, 250, 0.6)';
    ctx.fillRect(-4, -2, 8, 1.5);
    ellipse(ctx, 0, -10, 7, 2, 'rgba(40, 40, 40, 0.5)');
  } else if (/medicine|medical|medkit/.test(key)) {
    fillRound(ctx, -11, -8, 22, 16, 3, '#cfd4d6');
    strokeRound(ctx, -11, -8, 22, 16, 3, 'rgba(130, 50, 65, 0.3)', 1);
    ctx.fillStyle = '#c44d62';
    ctx.fillRect(-2, -5, 4, 10);
    ctx.fillRect(-5, -2, 10, 4);
    fillRound(ctx, -3, -11, 6, 3, 1, '#8a9094');
  } else if (/batter/.test(key)) {
    fillRound(ctx, -10, -6, 9, 14, 2, '#2f6d4d');
    fillRound(ctx, -1, -6, 9, 14, 2, '#2f6d4d');
    fillRound(ctx, -8, -8, 5, 2, 1, '#c8c8c8');
    fillRound(ctx, 1, -8, 5, 2, 1, '#c8c8c8');
    ctx.fillStyle = 'rgba(200, 240, 250, 0.7)';
    ctx.fillRect(-8, -2, 5, 3);
    ctx.fillRect(1, -2, 5, 3);
  } else {
    // Generic supply pouch.
    fillRound(ctx, -10, -8, 20, 17, 5, '#374a52');
    fillRound(ctx, -6, -11, 12, 5, 2, '#283840');
    ctx.strokeStyle = 'rgba(150, 220, 240, 0.5)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(-7, -4, 14, 7);
    ellipse(ctx, 0, 0, 2, 2, 'rgba(200, 240, 250, 0.7)');
  }

  ctx.restore();
}

function drawPickup(ctx, object, pal, near, time) {
  const w = object.w || 46;
  const bob = Math.sin(time * 2.3 + object.x * 0.02) * 2.2;
  const color = pal.accent;

  glow(ctx, object.x, object.y, w * 1.4, tint(color, 0.24 + Math.sin(time * 2.6) * 0.08), 5);
  // Light pool on the floor.
  ellipse(ctx, object.x, object.y + w * 0.34, w * 0.42, w * 0.14, tint(color, 0.12));

  // Pedestal sparkles.
  for (let i = 0; i < 3; i += 1) {
    const angle = time * 0.9 + (i / 3) * TAU;
    const radius = w * 0.42;
    const sx = object.x + Math.cos(angle) * radius;
    const sy = object.y + bob + Math.sin(angle) * radius * 0.32;
    ellipse(ctx, sx, sy, 1.2, 1.2, tint(color, 0.5 + Math.sin(time * 4 + i) * 0.3));
  }

  drawPickupIcon(ctx, object, pal, object.x, object.y + bob - 3, w * 0.62);

  if (near) drawLabel(ctx, object.label, object.x, object.y - w * 0.72, pal, { accent: true });
}

function drawGenericObject(ctx, object, pal, near) {
  const w = Math.max(28, object.w || 42);
  const h = Math.max(28, object.h || 42);
  const x = object.x - w / 2;
  const y = object.y - h / 2;
  const color = statusColor(object, pal);

  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  roundRect(ctx, x + 3, y + 5, w, h, 7);
  ctx.fill();
  fillRound(ctx, x, y, w, h, 7, shade(pal.prop, -0.05));
  strokeRound(ctx, x, y, w, h, 7, isLocked(object) ? 'rgba(255, 140, 158, 0.4)' : tint(color, 0.55), 1.5);

  // A simple status glyph: concentric rings.
  ctx.strokeStyle = tint(color, isLocked(object) ? 0.4 : 0.7);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(object.x, object.y, Math.min(w, h) * 0.2, 0, TAU);
  ctx.stroke();
  ellipse(ctx, object.x, object.y, 2, 2, tint(color, 0.7));

  if (near) drawLabel(ctx, object.label, object.x, y - 15, pal, { accent: true });
}

function drawObject(ctx, object, pal, near, time) {
  if (object.status === 'collected') return;
  const kind = object.kind;

  if (kind === 'transmitter') {
    drawTransmitter(ctx, object, pal, near, time, isLocked(object));
    return;
  }
  if (object.action === 'transition' || kind === 'door') {
    drawDoor(ctx, object, pal, near, time);
    return;
  }
  if (object.action === 'exit' || kind === 'exit') {
    drawExit(ctx, object, pal, near, time);
    return;
  }

  switch (kind) {
    case 'panel':
    case 'console':
      drawPanel(ctx, object, pal, near, time);
      break;
    case 'lock':
      drawLock(ctx, object, pal, near, time);
      break;
    case 'locker':
      drawLocker(ctx, object, pal, near, time);
      break;
    case 'container':
      drawContainer(ctx, object, pal, near, time);
      break;
    case 'note':
      drawNote(ctx, object, pal, near);
      break;
    case 'board':
      drawBoard(ctx, object, pal, near);
      break;
    case 'radio':
      drawRadio(ctx, object, pal, near, time);
      break;
    case 'desk':
      drawDeskObject(ctx, object, pal, near);
      break;
    case 'bus':
      drawBus(ctx, object, pal, near);
      break;
    case 'shelf':
    case 'rack':
      drawRack(ctx, object, pal, near, time);
      break;
    case 'debris':
      drawDebris(ctx, object, pal, near);
      break;
    case 'sign':
      drawSign(ctx, object, pal, near);
      break;
    case 'antenna':
      drawAntenna(ctx, object, pal, near, time);
      break;
    case 'beacon':
      drawBeacon(ctx, object, pal, near, time);
      break;
    case 'pickup':
      drawPickup(ctx, object, pal, near, time);
      break;
    case 'machine':
      if (/turbine/i.test(object.key) || /turbine/i.test(object.label)) {
        structureShadow(ctx, {
          x: object.x - (object.w || 80) / 2,
          y: object.y - (object.h || 56) / 2,
          w: object.w || 80,
          h: object.h || 56,
        }, 18);
        drawTurbine(ctx, {
          x: object.x - (object.w || 80) / 2,
          y: object.y - (object.h || 56) / 2,
          w: object.w || 80,
          h: object.h || 56,
        }, pal, time);
        if (near) {
          drawLabel(ctx, object.label, object.x, object.y - (object.h || 56) / 2 - 14, pal, { accent: true });
        }
      } else {
        drawGenerator(ctx, object, pal, near, time);
      }
      break;
    default:
      drawGenericObject(ctx, object, pal, near);
      break;
  }
}

/* ------------------------------------------------------------------ */
/* survivor                                                            */
/* ------------------------------------------------------------------ */

function drawPlayer(ctx, player, pal, time, moving, facing) {
  const bob = moving ? Math.sin(time * 11) * 1.7 : Math.sin(time * 2.2) * 0.55;
  const x = player.x;
  const y = player.y;
  const step = moving ? Math.sin(time * 11) : 0;

  // Contact shadow.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  ctx.beginPath();
  ctx.ellipse(x, y + 13, 16, 6.5, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
  ctx.beginPath();
  ctx.ellipse(x, y + 14, 22, 8, 0, 0, TAU);
  ctx.fill();

  // Feet / legs.
  const legSwing = step * 4.5;
  ctx.strokeStyle = pal.playerDark;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 4, y + 1);
  ctx.lineTo(x - 4 - legSwing * 0.35, y + 11);
  ctx.moveTo(x + 4, y + 1);
  ctx.lineTo(x + 4 + legSwing * 0.35, y + 11);
  ctx.stroke();
  ctx.strokeStyle = '#1c2a33';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x - 4 - legSwing * 0.35 - 1, y + 11);
  ctx.lineTo(x - 4 - legSwing * 0.35 + 3, y + 11);
  ctx.moveTo(x + 4 + legSwing * 0.35 - 1, y + 11);
  ctx.lineTo(x + 4 + legSwing * 0.35 + 3, y + 11);
  ctx.stroke();

  // Backpack when facing away / sideways.
  if (facing === 'up' || facing === 'left' || facing === 'right') {
    const packX = facing === 'left' ? x + 5 : facing === 'right' ? x - 5 : x;
    fillRound(ctx, packX - 8, y - 15 + bob, 16, 19, 5, pal.playerPack);
    fillRound(ctx, packX - 6, y - 12 + bob, 12, 5, 2, 'rgba(255, 255, 255, 0.08)');
    line(ctx, packX - 5, y - 6 + bob, packX + 5, y - 6 + bob, 'rgba(0, 0, 0, 0.3)', 1.4);
  }

  // Coat / torso.
  const coat = ctx.createLinearGradient(x - 11, y - 15, x + 11, y + 8);
  coat.addColorStop(0, shade(pal.player, 0.06));
  coat.addColorStop(0.55, pal.player);
  coat.addColorStop(1, shade(pal.player, -0.2));
  fillRound(ctx, x - 11, y - 15 + bob, 22, 25, 7, coat);

  // Belt and pouches.
  ctx.fillStyle = shade(pal.playerDark, -0.2);
  ctx.fillRect(x - 10, y + 3 + bob, 20, 4);
  fillRound(ctx, x - 12, y + 1 + bob, 5, 7, 2, shade(pal.playerPack, 0.05));

  // Shoulders / arms.
  const armSwing = step * 2.5;
  ctx.strokeStyle = shade(pal.player, -0.12);
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(x - 9, y - 9 + bob);
  ctx.lineTo(x - 12, y + 2 + bob + armSwing);
  ctx.moveTo(x + 9, y - 9 + bob);
  ctx.lineTo(x + 12, y + 2 + bob - armSwing);
  ctx.stroke();

  // Collar.
  fillRound(ctx, x - 6, y - 14 + bob, 12, 4, 2, shade(pal.playerDark, 0.1));

  // Head.
  const headY = y - 20 + bob;
  ctx.fillStyle = shade(pal.player, 0.04);
  ctx.beginPath();
  ctx.arc(x, headY, 7.6, 0, TAU);
  ctx.fill();

  // Hood / hair.
  ctx.fillStyle = shade(pal.playerPack, -0.08);
  ctx.beginPath();
  ctx.arc(x, headY - 1.4, 7.8, Math.PI * 1.02, Math.PI * 1.98);
  ctx.fill();

  // Face details by direction.
  ctx.fillStyle = '#1a2830';
  if (facing === 'down') {
    ctx.beginPath();
    ctx.arc(x - 2.8, headY + 1, 1.25, 0, TAU);
    ctx.arc(x + 2.8, headY + 1, 1.25, 0, TAU);
    ctx.fill();
    line(ctx, x - 1.5, headY + 4.2, x + 1.5, headY + 4.2, 'rgba(70, 95, 110, 0.6)', 1);
  } else if (facing === 'left') {
    ctx.fillRect(x - 5, headY + 0.5, 2.6, 1.5);
    ctx.fillRect(x - 5, headY + 4, 1.8, 1.2);
  } else if (facing === 'right') {
    ctx.fillRect(x + 2.4, headY + 0.5, 2.6, 1.5);
    ctx.fillRect(x + 3.2, headY + 4, 1.8, 1.2);
  } else {
    fillRound(ctx, x - 5, headY - 4, 10, 5, 2.5, shade(pal.playerPack, -0.18));
  }

  // Rim light from the environment.
  ctx.strokeStyle = pal.accentSoft;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(x, y - 6 + bob, 16, Math.PI * 1.12, Math.PI * 1.88);
  ctx.stroke();

  // Moving dust at the feet.
  if (moving) {
    for (let i = 0; i < 3; i += 1) {
      const a = time * 3 + i * 2.1;
      const left = Math.sin(a) > 0;
      const fx = x + (left ? -6 : 6) + Math.sin(a) * 2;
      const fy = y + 12 + Math.cos(a) * 1.5;
      ellipse(ctx, fx, fy, 2.4, 1.2, 'rgba(175, 215, 235, 0.14)');
    }
  }
}

/* ------------------------------------------------------------------ */
/* lighting and atmosphere                                             */
/* ------------------------------------------------------------------ */

function facingAngle(facing) {
  if (facing === 'left') return Math.PI;
  if (facing === 'up') return -Math.PI / 2;
  if (facing === 'right') return 0;
  return Math.PI / 2;
}

let lightCanvas = null;

function getLightCanvas(width, height) {
  if (!lightCanvas) lightCanvas = document.createElement('canvas');
  if (lightCanvas.width !== width || lightCanvas.height !== height) {
    lightCanvas.width = width;
    lightCanvas.height = height;
  }
  return lightCanvas;
}

function drawLighting(ctx, { viewport, player, camera, dark, flashlight, time, pal, facing }) {
  const vw = viewport.width;
  const vh = viewport.height;
  const px = player.x - camera.x;
  const py = player.y - camera.y;

  // Warm pools from the surviving fixtures.
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i += 1) {
    const lx = vw * (0.16 + i * 0.23);
    const ly = vh * (0.18 + (i % 2) * 0.42);
    const flicker = 0.72 + Math.sin(time * 1.6 + i * 2.1) * 0.12 + Math.sin(time * 9.1 + i) * 0.03;
    const radius = vw * 0.17;
    const gradient = ctx.createRadialGradient(lx, ly, 2, lx, ly, radius);
    gradient.addColorStop(0, tint(pal.accent, 0.055 * flicker));
    gradient.addColorStop(0.55, tint(pal.accent, 0.018 * flicker));
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(lx - radius, ly - radius, radius * 2, radius * 2);
  }
  ctx.restore();

  if (dark) {
    const angle = facingAngle(facing);
    const ambient = flashlight ? 150 : 104;
    const length = Math.max(vw, vh) * 0.95;
    const halfWidth = Math.tan(0.4) * length;
    const mask = getLightCanvas(vw, vh);
    const maskCtx = mask.getContext('2d');

    maskCtx.clearRect(0, 0, vw, vh);
    maskCtx.fillStyle = 'rgba(2, 5, 8, 0.94)';
    maskCtx.fillRect(0, 0, vw, vh);

    // Punch the visible area out of the darkness instead of painting glow on
    // top of it, so the flashlight actually reveals the scene ahead.
    maskCtx.globalCompositeOperation = 'destination-out';

    const reveal = maskCtx.createRadialGradient(px, py, 4, px, py, ambient);
    reveal.addColorStop(0, 'rgba(0, 0, 0, 0.92)');
    reveal.addColorStop(0.55, 'rgba(0, 0, 0, 0.62)');
    reveal.addColorStop(1, 'rgba(0, 0, 0, 0)');
    maskCtx.fillStyle = reveal;
    maskCtx.fillRect(px - ambient, py - ambient, ambient * 2, ambient * 2);

    if (flashlight) {
      maskCtx.save();
      maskCtx.translate(px, py - 4);
      maskCtx.rotate(angle);
      const cone = maskCtx.createLinearGradient(0, 0, length, 0);
      cone.addColorStop(0, 'rgba(0, 0, 0, 0.9)');
      cone.addColorStop(0.55, 'rgba(0, 0, 0, 0.72)');
      cone.addColorStop(1, 'rgba(0, 0, 0, 0)');
      maskCtx.fillStyle = cone;
      maskCtx.beginPath();
      maskCtx.moveTo(-6, -8);
      maskCtx.lineTo(length, -halfWidth);
      maskCtx.lineTo(length, halfWidth);
      maskCtx.lineTo(-6, 8);
      maskCtx.closePath();
      maskCtx.fill();
      maskCtx.restore();
    }

    maskCtx.globalCompositeOperation = 'source-over';
    ctx.drawImage(mask, 0, 0);

    // Warm light tint on top of the revealed scene.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (flashlight) {
      ctx.translate(px, py - 4);
      ctx.rotate(angle);
      const warm = ctx.createLinearGradient(0, 0, length, 0);
      warm.addColorStop(0, 'rgba(200, 240, 255, 0.22)');
      warm.addColorStop(0.35, 'rgba(190, 235, 255, 0.1)');
      warm.addColorStop(1, 'rgba(185, 230, 255, 0)');
      ctx.fillStyle = warm;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(length, -halfWidth);
      ctx.lineTo(length, halfWidth);
      ctx.closePath();
      ctx.fill();

      // Dust floating in the beam.
      for (let i = 0; i < 22; i += 1) {
        const distance = noise1(i, 61) * length * 0.85;
        const offset = (noise1(i, 62) - 0.5) * distance * 0.5;
        const drift = Math.sin(time * 0.6 + i) * 6;
        ctx.fillStyle = `rgba(210, 245, 255, ${0.05 + noise1(i, 63) * 0.14})`;
        ctx.beginPath();
        ctx.arc(distance, offset + drift, 0.7 + noise1(i, 64) * 1.2, 0, TAU);
        ctx.fill();
      }
    } else {
      const halo = ctx.createRadialGradient(px, py, 6, px, py, 130);
      halo.addColorStop(0, tint(pal.accent, 0.07));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(px - 130, py - 130, 260, 260);
    }
    ctx.restore();
  } else {
    // Soft daylight / powered light around the player.
    const halo = ctx.createRadialGradient(px, py, 10, px, py, Math.max(vw, vh) * 0.5);
    halo.addColorStop(0, tint(pal.accent, 0.03));
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, vw, vh);
  }
}

function drawAtmosphere(ctx, { viewport, time, pal, dark }) {
  const vw = viewport.width;
  const vh = viewport.height;

  // Slow dust drift across the whole view.
  for (let i = 0; i < 34; i += 1) {
    const speed = 3 + noise1(i, 71) * 9;
    const x = ((noise1(i, 72) * vw + time * speed) % (vw + 20)) - 10;
    const y = (noise1(i, 73) * vh + Math.sin(time * 0.35 + i) * 14 + vh) % vh;
    const size = 0.6 + noise1(i, 74) * 1.4;
    const alphaValue = (0.03 + noise1(i, 75) * 0.08) * (dark ? 1 : 0.7);
    ctx.fillStyle = `rgba(195, 225, 245, ${alphaValue})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.fill();
  }

  // Haze bands.
  const top = ctx.createLinearGradient(0, 0, 0, vh * 0.4);
  top.addColorStop(0, dark ? 'rgba(4, 8, 12, 0.28)' : 'rgba(30, 40, 50, 0.16)');
  top.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, vw, vh * 0.4);
}

function drawVignette(ctx, viewport) {
  const vw = viewport.width;
  const vh = viewport.height;
  const vignette = ctx.createRadialGradient(
    vw / 2,
    vh / 2,
    Math.min(vw, vh) * 0.34,
    vw / 2,
    vh / 2,
    Math.max(vw, vh) * 0.76,
  );
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(0.7, 'rgba(0, 0, 0, 0.16)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.5)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, vw, vh);
}

/* ------------------------------------------------------------------ */
/* scene                                                               */
/* ------------------------------------------------------------------ */

export function drawScene(ctx, options) {
  const {
    area,
    areaKey,
    objects,
    player,
    camera,
    viewport,
    time,
    moving,
    facing,
    dark,
    flashlight,
    nearKey,
    width,
    height,
  } = options;

  const themeName = options.theme;
  const theme = themeFor(themeName);
  const pal = makePalette(theme);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(-camera.x, -camera.y);

  drawFloor(ctx, area, pal, themeName);

  const structures = [
    ...(area.walls ?? []).map((rect) => ({ rect, wall: true })),
    ...(area.props ?? []).map((rect) => ({ rect, wall: false })),
  ].sort((a, b) => a.rect.y + a.rect.h - (b.rect.y + b.rect.h));

  for (const structure of structures) {
    drawStructure(ctx, structure.rect, pal, time);
  }

  const localObjects = objects.filter(
    (object) => object.areaKey === areaKey && object.status !== 'undiscovered',
  );
  const nearby = localObjects.filter((object) => object.y <= player.y);
  const distant = localObjects.filter((object) => object.y > player.y);

  for (const object of nearby) {
    drawObject(ctx, object, pal, object.key === nearKey, time);
  }

  drawPlayer(ctx, player, pal, time, moving, facing);

  for (const object of distant) {
    drawObject(ctx, object, pal, object.key === nearKey, time);
  }

  ctx.restore();

  drawLighting(ctx, { viewport, player, camera, dark, flashlight, time, pal, facing });
  drawAtmosphere(ctx, { viewport, time, pal, dark });
  drawVignette(ctx, viewport);
}
