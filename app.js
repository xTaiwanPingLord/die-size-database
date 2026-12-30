/**
 * Silicon Die & Desktop IHS Database — Static Reference UI
 * Zero external dependencies; fetches ./dist/database.json directly.
 */

const PLATFORM_LABELS = {
  desktop: '桌機',
  mobile: '筆電',
  handheld: '掌機',
  tablet: '平板',
  workstation: '工作站 / HEDT',
  server: '伺服器 / DC',
  universal: '通用'
};

const PLATFORM_ORDER = {
  desktop: 1,
  mobile: 2,
  handheld: 3,
  tablet: 4,
  workstation: 5,
  server: 6,
  universal: 7
};

const PRODUCT_SORT_DEFAULTS = {
  name: 'asc',
  platform: 'asc',
  year: 'desc',
  area: 'desc',
  ihs: 'desc',
  status: 'desc'
};

const DIE_SORT_DEFAULTS = {
  name: 'asc',
  process: 'asc',
  year: 'desc',
  lxw: 'desc',
  area: 'desc',
  shared: 'desc'
};

const CATEGORY_LABELS = {
  gpu: 'GPU',
  cpu: 'CPU',
  apu: 'APU',
  soc: 'SoC',
  chipset: 'Chipset'
};

const STATUS_LABELS = {
  primary: '主力版',
  secondary: '混用版',
  mixed: '混用批次',
  revision: '改版',
  regional: '區域版'
};

const SHAPE_LABELS = {
  square: '正方形平面頂蓋',
  rectangular: '長方形平面頂蓋',
  notched_square: '八爪魚缺口頂蓋（Notched）'
};

let DB = null;
let productSearchCache = new Map();
let dieSearchCache = new Map();

const state = {
  tab: 'products',
  q: '',
  // Products filters
  pCategory: '',
  pVendor: '',
  pPlatform: '',
  pSort: 'year_desc',
  pOnlyMixed: false,
  pOnlyIhs: false,
  // Dies filters
  dVendor: '',
  dCategory: '',
  dPrecision: '',
  dSort: 'shared_desc',
  dOnlyShared: false,
  // Mixed filters
  mCategory: '',
  mVendor: '',
  // Drawer history stack: [{ type: 'product'|'die'|'package', id }]
  drawerStack: []
};

const $ = (sel) => document.querySelector(sel);

function esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(n, digits = 2) {
  if (n === null || n === undefined) return '—';
  const fixed = Number(n).toFixed(digits);
  return fixed.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

function formatDieDimShort(die) {
  const d = die.dimensions;
  if (d.length_mm && d.width_mm) {
    return `${fmtNum(d.length_mm)} × ${fmtNum(d.width_mm)} mm`;
  }
  if (d.area_mm2) {
    return `${fmtNum(d.area_mm2, 1)} mm²`;
  }
  return '面積未公開';
}

function formatDiePrecisionBadge(die) {
  const p = die.dimensions.precision;
  if (p === 'measured' || p === 'die_shot' || p === 'official') {
    return '<span class="badge badge-measured">實測</span>';
  }
  return '<span class="badge badge-area">僅面積</span>';
}

function getConfigPrimaryArea(cfg) {
  if (cfg.assembly_dimensions?.area_mm2) return cfg.assembly_dimensions.area_mm2;
  let sum = 0;
  for (const ref of cfg.dies) {
    const die = DB.dies[ref.die_id];
    const a = die?.dimensions?.area_mm2 ?? die?.dimensions?.measured_area_mm2 ?? 0;
    sum += a * ref.count;
  }
  return sum;
}

function getProductMaxArea(product) {
  return Math.max(...product.die_configs.map(getConfigPrimaryArea), 0);
}

function tokenize(query) {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(haystack, tokens) {
  if (tokens.length === 0) return true;
  for (const t of tokens) {
    if (!haystack.includes(t)) return false;
  }
  return true;
}

function buildSearchCaches() {
  for (const p of Object.values(DB.products)) {
    const pkg = DB.packages[p.package_id];
    const parts = [
      p.id,
      p.name,
      ...(p.aliases ?? []),
      p.vendor,
      p.category,
      p.platform,
      PLATFORM_LABELS[p.platform] ?? '',
      p.series,
      String(p.release_year),
      pkg?.name ?? '',
      pkg?.socket ?? ''
    ];
    for (const cfg of p.die_configs) {
      parts.push(cfg.label, cfg.variant_id, cfg.die_signature ?? '', cfg.notes ?? '');
      if (cfg.identifiers) {
        parts.push(
          ...(cfg.identifiers.chip_marking ?? []),
          ...(cfg.identifiers.stepping ?? []),
          ...(cfg.identifiers.s_spec ?? [])
        );
      }
      for (const ref of cfg.dies) {
        const die = DB.dies[ref.die_id];
        if (die) {
          parts.push(die.id, die.codename, die.architecture, die.stepping ?? '', die.process.node);
        }
      }
    }
    productSearchCache.set(p.id, parts.join(' ').toLowerCase());
  }

  for (const d of Object.values(DB.dies)) {
    const linked = DB.indexes.products_by_die[d.id] ?? [];
    const parts = [
      d.id,
      d.vendor,
      d.category,
      d.codename,
      d.stepping ?? '',
      d.architecture,
      d.process.foundry,
      d.process.node,
      String(d.release_year),
      ...linked.map((x) => x.product_name)
    ];
    dieSearchCache.set(d.id, parts.join(' ').toLowerCase());
  }
}

/* ==================== Precision Blueprint SVG Renderers ==================== */

function shortSvgLabel(txt, max = 18) {
  if (!txt) return '';
  return txt.length > max ? `${txt.slice(0, max - 1)}…` : txt;
}

function getDieApproxSize(die) {
  const d = die?.dimensions;
  if (d?.length_mm && d?.width_mm) {
    return {
      w: d.length_mm,
      h: d.width_mm,
      measured: true,
      area: d.area_mm2 ?? d.measured_area_mm2 ?? d.length_mm * d.width_mm
    };
  }
  const area = d?.area_mm2 ?? d?.measured_area_mm2 ?? 100;
  const side = Math.sqrt(area);
  return { w: side, h: side, measured: false, area };
}

function shortTileRoleName(die) {
  if (!die) return 'Die';
  const roleMap = {
    cpu_compute_tile: 'Compute',
    cpu_soc_tile: 'SoC',
    cpu_gpu_tile: 'GPU',
    cpu_io_tile: 'I/O',
    pch_die: 'PCH',
    cpu_ccd: 'CCD',
    cpu_iod: 'IOD',
    gpu_gcd: 'GCD',
    gpu_mcd: 'MCD',
    gpu_xcd: 'XCD',
    gpu_iod: 'IOD'
  };
  if (roleMap[die.role]) return roleMap[die.role];
  const cleaned = die.codename
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/^(AMD|Intel|NVIDIA|Apple)\s+/i, '')
    .trim();
  return shortSvgLabel(cleaned, 14);
}

function renderIhsShapeSvg(elements, s, x, y, rw, rh, cx, cy, baselineY, effectiveScale) {
  const shapeType = s.ihsData.shape;
  if (shapeType === 'notched_square') {
    const n = rw * 0.14;
    const c = rw * 0.27;
    const pts = [
      [x + c, y], [x + rw - c, y],
      [x + rw - c, y + n], [x + rw - n, y + n], [x + rw - n, y + c], [x + rw, y + c],
      [x + rw, y + rh - c], [x + rw - n, y + rh - c], [x + rw - n, y + rh - n], [x + rw - c, y + rh - n],
      [x + rw - c, y + rh], [x + c, y + rh],
      [x + c, y + rh - n], [x + n, y + rh - n], [x + n, y + rh - c], [x, y + rh - c],
      [x, y + c], [x + n, y + c], [x + n, y + n], [x + c, y + n]
    ]
      .map((pt) => `${pt[0].toFixed(1)},${pt[1].toFixed(1)}`)
      .join(' ');
    elements.push(
      `<polygon points="${pts}" fill="var(--svg-ihs-fill)" stroke="var(--svg-ihs-stroke)" stroke-width="1.5" />`
    );
    if (s.ihsData.contact_length_mm && s.ihsData.contact_width_mm) {
      const cw = s.ihsData.contact_length_mm * effectiveScale;
      const ch = s.ihsData.contact_width_mm * effectiveScale;
      elements.push(
        `<rect x="${(cx - cw / 2).toFixed(1)}" y="${(cy - ch / 2).toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" fill="none" stroke="var(--accent)" stroke-width="1" stroke-dasharray="3 2" />`
      );
    }
  } else {
    elements.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="3" fill="var(--svg-ihs-fill)" stroke="var(--svg-ihs-stroke)" stroke-width="1.5" />`
    );
  }

  elements.push(
    `<text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-secondary)">${esc(shortSvgLabel(s.label, 20))}</text>`
  );
  elements.push(
    `<text x="${cx.toFixed(1)}" y="${(cy + 3).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--text-secondary)">${fmtNum(s.w)}×${fmtNum(s.h)}</text>`
  );
  elements.push(
    `<text x="${cx.toFixed(1)}" y="${(baselineY + 15).toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${esc(s.sublabel || '')}</text>`
  );
}

/**
 * Builds a 2D physical layout model (in mm) for a multi-die / multi-tile configuration.
 * Returns { envW, envH, isMeasuredEnv, isContiguous, tiles: [{x,y,w,h,label,measured,isFiller}], topTitle, bottomDim }.
 */
function buildMultiDieLayoutModel(cfg) {
  const ad = cfg.assembly_dimensions ?? null;
  const arrangement = ad?.arrangement ?? null;
  const isContiguous = ad?.layout === 'contiguous';
  const hasMeasuredEnv = Boolean(ad?.length_mm && ad?.width_mm);
  const totalDiesCount = cfg.dies.reduce((acc, r) => acc + r.count, 0);

  const byRole = (role) => {
    const ref = cfg.dies.find((r) => DB.dies[r.die_id]?.role === role);
    return ref ? { ref, die: DB.dies[ref.die_id], sz: getDieApproxSize(DB.dies[ref.die_id]) } : null;
  };

  let tiles = [];
  let rawW = 0;
  let rawH = 0;

  if (arrangement === 'foveros_mtl_4strip') {
    // Meteor Lake-H Foveros physical floorplan: 4 vertical strips side-by-side
    // Left -> Right: GPU | Compute (+ filler) | SoC | I/O (+ filler)
    const comp = byRole('cpu_compute_tile');
    const soc = byRole('cpu_soc_tile');
    const gpu = byRole('cpu_gpu_tile');
    const io = byRole('cpu_io_tile');
    const gap = 0.35;
    // Each strip stands vertically (shorter side = X width, longer side = Y height)
    const gW = gpu ? gpu.sz.h : 4.2;
    const gH = gpu ? gpu.sz.w : 9.97;
    const cW = comp ? comp.sz.h : 7.93;
    const cH = comp ? comp.sz.w : 8.59;
    const sW = soc ? soc.sz.h : 9.07;
    const sH = soc ? soc.sz.w : 10.67;
    const iW = io ? io.sz.h : 2.98;
    const iH = io ? io.sz.w : 9.2;

    rawH = Math.max(gH, cH, sH, iH);
    let xCur = 0;
    const strips = [
      { obj: gpu, w: gW, h: gH, label: 'GPU' },
      { obj: comp, w: cW, h: cH, label: 'Compute' },
      { obj: soc, w: sW, h: sH, label: 'SoC' },
      { obj: io, w: iW, h: iH, label: 'I/O' }
    ];
    for (const st of strips) {
      if (!st.obj) continue;
      tiles.push({ x: xCur, y: 0, w: st.w, h: st.h, label: st.label, measured: st.obj.sz.measured });
      if (rawH - st.h > 0.6) {
        tiles.push({ x: xCur, y: st.h + gap * 0.6, w: st.w, h: rawH - st.h - gap * 0.6, label: '', isFiller: true });
      }
      xCur += st.w + gap;
    }
    rawW = Math.max(0, xCur - gap);
  } else if (arrangement === 'foveros_4tile') {
    const comp = byRole('cpu_compute_tile');
    const soc = byRole('cpu_soc_tile');
    const gpu = byRole('cpu_gpu_tile');
    const io = byRole('cpu_io_tile');
    const gap = 0.4;
    // Arrow Lake-S / -HX Foveros 4-tile floorplan:
    // Top row: Compute (15.01×7.82) + SoC (10.85×7.98); Bottom row: I/O + GPU + Fillers
    const cW = comp ? comp.sz.w : 15.01;
    const cH = comp ? comp.sz.h : 7.82;
    const sW = soc ? soc.sz.w : 10.85;
    const sH = soc ? soc.sz.h : 7.98;
    const gW = gpu ? gpu.sz.w : 10.15;
    const gH = gpu ? gpu.sz.h : 2.28;
    const iW = io ? io.sz.w : 9.04;
    const iH = io ? io.sz.h : 2.73;

    const topW = cW + gap + sW;
    const topH = Math.max(cH, sH);
    const botH = Math.max(gH, iH);
    rawW = Math.max(topW, iW + gap + gW);
    rawH = topH + gap + botH;

    if (comp) tiles.push({ x: 0, y: 0, w: cW, h: cH, label: 'Compute', measured: comp.sz.measured });
    if (soc) tiles.push({ x: cW + gap, y: 0, w: sW, h: sH, label: 'SoC', measured: soc.sz.measured });
    if (io) tiles.push({ x: 0, y: topH + gap, w: iW, h: iH, label: 'I/O', measured: io.sz.measured });
    if (gpu) tiles.push({ x: rawW - gW, y: topH + gap, w: gW, h: gH, label: 'GPU', measured: gpu.sz.measured });
    const midFillerW = rawW - iW - gW - gap * 2;
    if (midFillerW > 0.8) {
      tiles.push({ x: iW + gap, y: topH + gap, w: midFillerW, h: botH, label: 'Filler', isFiller: true });
    }
  } else if (arrangement === 'foveros_3tile') {
    const comp = byRole('cpu_compute_tile');
    const gpu = byRole('cpu_gpu_tile');
    const io = byRole('cpu_io_tile');
    const gap = 0.4;
    // Panther Lake Foveros-S floorplan (21.78 × 12.59 mm for 12Xe3):
    // Top: Compute (14.32×8.04) + GPU (6.76×8.10); Bottom: PCT/IO (12.44×4.00) + Fillers
    const cW = comp ? comp.sz.w : 14.32;
    const cH = comp ? comp.sz.h : 8.04;
    const gW = gpu ? gpu.sz.h : 6.76;
    const gH = gpu ? gpu.sz.w : 8.10;
    const iW = io ? io.sz.w : 12.44;
    const iH = io ? io.sz.h : 4.0;
    const topW = cW + gap + gW;
    const topH = Math.max(cH, gH);
    rawW = Math.max(topW, iW);
    rawH = topH + gap + iH;
    if (comp) tiles.push({ x: 0, y: 0, w: cW, h: cH, label: 'Compute', measured: comp.sz.measured });
    if (gpu) tiles.push({ x: cW + gap, y: 0, w: gW, h: gH, label: 'GPU', measured: gpu.sz.measured });
    if (io) tiles.push({ x: 0, y: topH + gap, w: iW, h: iH, label: 'I/O', measured: io.sz.measured });
    if (rawW - iW > 0.8) {
      tiles.push({ x: iW + gap, y: topH + gap, w: rawW - iW - gap, h: iH, label: 'Filler', isFiller: true });
    }
  } else if (arrangement === 'foveros_2tile') {
    const comp = byRole('cpu_compute_tile');
    const pct = byRole('cpu_soc_tile') || byRole('cpu_io_tile');
    const gap = 0.4;
    // Lunar Lake (16.77 × 13.10 mm): Compute (16.27×8.58) top + PCT (11.51×3.97) bottom-left + Filler bottom-right
    const cW = comp ? comp.sz.w : 16.27;
    const cH = comp ? comp.sz.h : 8.58;
    const pW = pct ? pct.sz.w : 11.51;
    const pH = pct ? pct.sz.h : 3.97;
    rawW = Math.max(cW, pW);
    rawH = cH + gap + pH;
    if (comp) tiles.push({ x: 0, y: 0, w: cW, h: cH, label: 'Compute', measured: comp.sz.measured });
    if (pct) tiles.push({ x: 0, y: cH + gap, w: pW, h: pH, label: 'PCT', measured: pct.sz.measured });
    if (rawW - pW > 0.8) {
      tiles.push({ x: pW + gap, y: cH + gap, w: rawW - pW - gap, h: pH, label: 'Filler', isFiller: true });
    }
  } else if (arrangement === 'navi31_6mcd' || arrangement === 'navi31_4mcd' || arrangement === 'navi32_4mcd') {
    const gcd = byRole('gpu_gcd');
    const mcd = byRole('gpu_mcd');
    const mcdCount = mcd?.ref.count ?? (arrangement === 'navi31_6mcd' ? 6 : 4);
    const perSide = Math.ceil(mcdCount / 2);
    const gap = 0.45;
    // On RDNA 3, GCD long side is vertical (parallel to the column of MCDs)
    const gcdH = gcd ? gcd.sz.w : 23;
    const gcdW = gcd ? gcd.sz.h : 13;
    const mcdH = mcd ? mcd.sz.w : 7.3;
    const mcdW = mcd ? mcd.sz.h : 5.0;
    const colH = perSide * mcdH + (perSide - 1) * gap;
    rawH = Math.max(gcdH, colH);
    rawW = mcdW + gap + gcdW + gap + mcdW;
    const mcdStartY = (rawH - colH) / 2;
    const gcdStartY = (rawH - gcdH) / 2;
    for (let i = 0; i < perSide; i++) {
      const yy = mcdStartY + i * (mcdH + gap);
      tiles.push({ x: 0, y: yy, w: mcdW, h: mcdH, label: 'MCD', measured: mcd?.sz.measured ?? true });
      tiles.push({ x: mcdW + gap + gcdW + gap, y: yy, w: mcdW, h: mcdH, label: 'MCD', measured: mcd?.sz.measured ?? true });
    }
    tiles.push({ x: mcdW + gap, y: gcdStartY, w: gcdW, h: gcdH, label: 'GCD', measured: gcd?.sz.measured ?? true });
  } else if (arrangement === 'ryzen_2ccd' || arrangement === 'ryzen_1ccd' || arrangement === 'strix_halo_2ccd' || arrangement === 'strix_halo_1ccd') {
    const ccd = byRole('cpu_ccd');
    const iod = byRole('cpu_iod') || byRole('cpu_soc_tile') || byRole('gpu_iod');
    const ccdCount = ccd?.ref.count ?? 1;

    if (arrangement.startsWith('strix_halo')) {
      // Strix Halo physical floorplan (24.03 × 19.78 mm):
      // Two CCDs stacked vertically on left (7.33×9.06 each), large IOD/iGPU vertically on right (16.02×19.18)
      const gap = 0.65;
      const cW = ccd ? ccd.sz.h : 7.33;
      const cH = ccd ? ccd.sz.w : 9.06;
      const iW = iod ? iod.sz.h : 16.02;
      const iH = iod ? iod.sz.w : 19.18;
      const leftH = ccdCount * cH + (ccdCount - 1) * gap;
      rawH = Math.max(leftH, iH);
      rawW = cW + gap + iW;
      const startY = ccdCount > 1 ? (rawH - leftH) / 2 : 0;
      for (let i = 0; i < ccdCount; i++) {
        tiles.push({ x: 0, y: startY + i * (cH + gap), w: cW, h: cH, label: ccdCount > 1 ? `CCD #${i + 1}` : 'CCD', measured: ccd?.sz.measured ?? true });
      }
      tiles.push({ x: cW + gap, y: (rawH - iH) / 2, w: iW, h: iH, label: 'IOD/iGPU', measured: iod?.sz.measured ?? true });
    } else {
      // Authentic AM4 / AM5 / FL1 (Dragon Range / Fire Range) physical floorplan:
      // Large cIOD horizontally on top; 1 or 2 CCDs placed side-by-side below with physical gap
      const gapX = 1.8;
      const gapY = 2.4;
      const cW = ccd ? ccd.sz.w : 10.36;
      const cH = ccd ? ccd.sz.h : 6.71;
      const iW = iod ? iod.sz.w : 12.75;
      const iH = iod ? iod.sz.h : 9.83;
      const botW = ccdCount * cW + (ccdCount - 1) * gapX;
      rawW = Math.max(iW, botW);
      rawH = iH + gapY + cH;
      tiles.push({ x: (rawW - iW) / 2, y: 0, w: iW, h: iH, label: 'cIOD', measured: iod?.sz.measured ?? true });
      if (ccdCount === 1) {
        // Single CCD sits offset to one side on AM4/AM5 substrates
        tiles.push({ x: 0, y: iH + gapY, w: cW, h: cH, label: 'CCD', measured: ccd?.sz.measured ?? true });
      } else {
        const startX = (rawW - botW) / 2;
        for (let i = 0; i < ccdCount; i++) {
          tiles.push({ x: startX + i * (cW + gapX), y: iH + gapY, w: cW, h: cH, label: `CCD #${i + 1}`, measured: ccd?.sz.measured ?? true });
        }
      }
    }
  } else if (arrangement === 'epyc_ccds_siod') {
    const ccd = byRole('cpu_ccd');
    const siod = byRole('cpu_iod');
    const ccdCount = ccd?.ref.count ?? 8;
    const gap = 1.6;
    const cW = ccd ? ccd.sz.w : 10.4;
    const cH = ccd ? ccd.sz.h : 6.7;
    // sIOD sits vertically in center
    const iH = siod ? siod.sz.w : 24.8;
    const iW = siod ? siod.sz.h : 16.0;
    const perSide = Math.ceil(ccdCount / 2);
    const colsPerSide = perSide > 4 ? 2 : 1;
    const rowsPerCol = Math.ceil(perSide / colsPerSide);
    const bankW = colsPerSide * cW + (colsPerSide - 1) * gap;
    const bankH = rowsPerCol * cH + (rowsPerCol - 1) * gap;
    rawH = Math.max(bankH, iH);
    rawW = bankW + gap * 1.5 + iW + gap * 1.5 + bankW;
    const startY = (rawH - bankH) / 2;
    let placed = 0;
    for (let side = 0; side < 2; side++) {
      const baseX = side === 0 ? 0 : bankW + gap * 1.5 + iW + gap * 1.5;
      for (let col = 0; col < colsPerSide; col++) {
        for (let row = 0; row < rowsPerCol; row++) {
          if (placed >= ccdCount) break;
          tiles.push({
            x: baseX + col * (cW + gap),
            y: startY + row * (cH + gap),
            w: cW,
            h: cH,
            label: 'CCD',
            measured: ccd?.sz.measured ?? true
          });
          placed++;
        }
      }
    }
    tiles.push({
      x: bankW + gap * 1.5,
      y: (rawH - iH) / 2,
      w: iW,
      h: iH,
      label: 'sIOD',
      measured: siod?.sz.measured ?? false
    });
  } else if (arrangement === 'side_by_side_2') {
    const ref = cfg.dies[0];
    const die = DB.dies[ref.die_id];
    const sz = getDieApproxSize(die);
    const gap = isContiguous ? 0.4 : 2.5;
    // Place side-by-side along long axis (like UltraFusion / B200 / MI250X / EMR 2-tile)
    const tileW = sz.h;
    const tileH = sz.w;
    rawW = tileW * 2 + gap;
    rawH = tileH;
    const nm = shortTileRoleName(die);
    tiles.push({ x: 0, y: 0, w: tileW, h: tileH, label: `${nm} #1`, measured: sz.measured });
    tiles.push({ x: tileW + gap, y: 0, w: tileW, h: tileH, label: `${nm} #2`, measured: sz.measured });
  } else if (arrangement === 'quad_2x2') {
    const ref = cfg.dies[0];
    const die = DB.dies[ref.die_id];
    const sz = getDieApproxSize(die);
    const gap = isContiguous ? 0.5 : 2.0;
    const nm = shortTileRoleName(die);
    rawW = sz.w * 2 + gap;
    rawH = sz.h * 2 + gap;
    let idx = 1;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 2; c++) {
        tiles.push({ x: c * (sz.w + gap), y: r * (sz.h + gap), w: sz.w, h: sz.h, label: `${nm} #${idx++}`, measured: sz.measured });
      }
    }
  } else if (arrangement === 'cpu_pch_pair') {
    const cpuRef = cfg.dies.find((r) => DB.dies[r.die_id]?.role !== 'pch_die') ?? cfg.dies[0];
    const pchRef = cfg.dies.find((r) => DB.dies[r.die_id]?.role === 'pch_die') ?? cfg.dies[1];
    const cDie = DB.dies[cpuRef.die_id];
    const pDie = DB.dies[pchRef.die_id];
    const cSz = getDieApproxSize(cDie);
    const pSz = getDieApproxSize(pDie);
    const gap = 4.5; // Clearly separated on 50x25 BGA substrate
    rawW = cSz.w + gap + pSz.w;
    rawH = Math.max(cSz.h, pSz.h);
    tiles.push({ x: 0, y: (rawH - cSz.h) / 2, w: cSz.w, h: cSz.h, label: 'CPU', measured: cSz.measured });
    tiles.push({ x: cSz.w + gap, y: (rawH - pSz.h) / 2, w: pSz.w, h: pSz.h, label: 'PCH', measured: pSz.measured });
  } else if (arrangement === 'xeon_tiles_io') {
    const comp = byRole('cpu_compute_tile');
    const io = byRole('cpu_io_tile');
    const cCount = comp?.ref.count ?? 2;
    const gap = 1.0;
    const cW = comp ? comp.sz.w : 24;
    const cH = comp ? comp.sz.h : 24;
    const iW = io ? Math.max(io.sz.w, cW) : cW;
    const iH = io ? Math.min(io.sz.h, 11) : 10;
    rawW = Math.max(cW, iW);
    rawH = iH + gap + cCount * cH + (cCount - 1) * gap + gap + iH;
    tiles.push({ x: (rawW - iW) / 2, y: 0, w: iW, h: iH, label: 'I/O #1', measured: io?.sz.measured ?? false });
    let curY = iH + gap;
    for (let i = 0; i < cCount; i++) {
      tiles.push({ x: (rawW - cW) / 2, y: curY, w: cW, h: cH, label: `Compute #${i + 1}`, measured: comp?.sz.measured ?? false });
      curY += cH + gap;
    }
    tiles.push({ x: (rawW - iW) / 2, y: curY, w: iW, h: iH, label: 'I/O #2', measured: io?.sz.measured ?? false });
  } else if (arrangement === 'dual_tile_m5' || arrangement === 'quad_tile_m5_ultra') {
    const cpu = byRole('cpu_compute_tile') || { die: DB.dies[cfg.dies[0].die_id], sz: getDieApproxSize(DB.dies[cfg.dies[0].die_id]) };
    const gpu = byRole('cpu_gpu_tile') || { die: DB.dies[cfg.dies[1]?.die_id], sz: getDieApproxSize(DB.dies[cfg.dies[1]?.die_id]) };
    const gap = 0.45;
    const pairCount = arrangement === 'quad_tile_m5_ultra' ? 2 : 1;
    const pairW = Math.max(cpu.sz.w, gpu.sz.w);
    const pairH = cpu.sz.h + gap + gpu.sz.h;
    rawW = pairCount * pairW + (pairCount - 1) * 0.6;
    rawH = pairH;
    for (let p = 0; p < pairCount; p++) {
      const bx = p * (pairW + 0.6);
      tiles.push({ x: bx, y: 0, w: cpu.sz.w, h: cpu.sz.h, label: pairCount > 1 ? `CPU #${p + 1}` : 'CPU Tile', measured: cpu.sz.measured });
      tiles.push({ x: bx, y: cpu.sz.h + gap, w: gpu.sz.w, h: gpu.sz.h, label: pairCount > 1 ? `GPU #${p + 1}` : 'GPU Tile', measured: gpu.sz.measured });
    }
  } else if (arrangement === 'mi300_3d') {
    const iod = byRole('gpu_iod');
    const xcd = byRole('gpu_xcd');
    const ccd = byRole('cpu_ccd');
    const iCount = iod?.ref.count ?? 4;
    const gap = 1.2;
    const iW = iod ? iod.sz.w : 29;
    const iH = iod ? iod.sz.h : 13;
    const cols = 2;
    const rows = Math.ceil(iCount / cols);
    rawW = cols * iW + (cols - 1) * gap;
    rawH = rows * iH + (rows - 1) * gap;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r * cols + c >= iCount) break;
        const bx = c * (iW + gap);
        const by = r * (iH + gap);
        tiles.push({ x: bx, y: by, w: iW, h: iH, label: 'IOD', measured: iod?.sz.measured ?? true, isFiller: true });
        // Stacked XCD / CCD top label
        const topLabel = ccd && r === 0 ? 'XCD/CCD' : '2× XCD';
        tiles.push({ x: bx + 2, y: by + 2, w: iW - 4, h: iH - 4, label: topLabel, measured: xcd?.sz.measured ?? false });
      }
    }
  } else {
    // Generic multi-die schematic fallback: draw every real die instance (up to 16) in a clean grid
    const instances = [];
    for (const ref of cfg.dies) {
      const die = DB.dies[ref.die_id];
      const sz = getDieApproxSize(die);
      const shortName = shortTileRoleName(die);
      for (let i = 0; i < ref.count; i++) {
        instances.push({
          w: sz.w,
          h: sz.h,
          measured: sz.measured,
          label: ref.count > 1 ? `${shortName} #${i + 1}` : shortName
        });
      }
    }
    const gap = isContiguous ? 0.5 : 2.2;
    const maxCols = instances.length <= 3 ? instances.length : Math.ceil(Math.sqrt(instances.length));
    let curX = 0;
    let curY = 0;
    let rowH = 0;
    for (let i = 0; i < instances.length; i++) {
      if (i > 0 && i % maxCols === 0) {
        curX = 0;
        curY += rowH + gap;
        rowH = 0;
      }
      const inst = instances[i];
      tiles.push({ x: curX, y: curY, w: inst.w, h: inst.h, label: inst.label, measured: inst.measured });
      curX += inst.w + gap;
      rawW = Math.max(rawW, curX - gap);
      rowH = Math.max(rowH, inst.h);
    }
    rawH = curY + rowH;
  }

  // Fit internal tile schematic smoothly inside verified outer assembly dimensions (if present)
  let envW = rawW;
  let envH = rawH;
  if (hasMeasuredEnv) {
    // Preserve orientation consistency: if internal layout is wider than tall, put length_mm on X; else adapt
    const targetW = rawW >= rawH ? ad.length_mm : ad.width_mm;
    const targetH = rawW >= rawH ? ad.width_mm : ad.length_mm;
    const pad = isContiguous ? 0.35 : 0.8;
    const innerTargetW = Math.max(1, targetW - pad * 2);
    const innerTargetH = Math.max(1, targetH - pad * 2);
    const sx = innerTargetW / Math.max(rawW, 1);
    const sy = innerTargetH / Math.max(rawH, 1);
    tiles = tiles.map((t) => ({
      ...t,
      x: pad + t.x * sx,
      y: pad + t.y * sy,
      w: t.w * sx,
      h: t.h * sy
    }));
    envW = targetW;
    envH = targetH;
  } else {
    const pad = isContiguous ? 0.5 : 1.5;
    tiles = tiles.map((t) => ({ ...t, x: t.x + pad, y: t.y + pad }));
    envW = rawW + pad * 2;
    envH = rawH + pad * 2;
  }

  const totalArea = ad?.area_mm2 ?? getConfigPrimaryArea(cfg);
  const topTitle = isContiguous
    ? (hasMeasuredEnv ? '整體拼接裸晶' : '緊密拼接組合（示意）')
    : (hasMeasuredEnv ? '多 Die 包絡外框' : '多 Die 分散排列示意');
  const bottomDim = hasMeasuredEnv
    ? `${fmtNum(ad.length_mm)} × ${fmtNum(ad.width_mm)} mm`
    : (totalArea ? `總矽面積約 ${fmtNum(totalArea, 1)} mm²（外框未實測）` : `共 ${totalDiesCount} 顆晶粒`);

  return {
    envW,
    envH,
    isMeasuredEnv: hasMeasuredEnv,
    isContiguous,
    tiles,
    topTitle,
    bottomDim,
    totalDiesCount,
    totalArea
  };
}

function renderMultiDieBlueprintSvg(cfg, { ihs = null } = {}) {
  const layout = buildMultiDieLayoutModel(cfg);
  const ad = cfg.assembly_dimensions ?? null;

  const dieSummaryParts = cfg.dies.map((ref) => {
    const die = DB.dies[ref.die_id];
    const name = shortTileRoleName(die);
    return `${ref.count}× ${name}`;
  });
  const totalCount = layout.totalDiesCount;
  const headerBadge = layout.isContiguous
    ? '<span class="badge badge-assembly">緊密拼接單一平面</span>'
    : '<span class="badge badge-mixed">多 Die 獨立分散組合</span>';
  const headerDimText = layout.isMeasuredEnv
    ? `${layout.isContiguous ? '整體拼接' : '包絡範圍'} ${fmtNum(ad.length_mm)} × ${fmtNum(ad.width_mm)} mm`
    : (layout.totalArea ? `合計矽面積 ${fmtNum(layout.totalArea, 1)} mm²` : '');

  const blocks = [];
  if (ihs) {
    blocks.push({
      kind: 'ihs',
      label: ihs.title,
      sublabel: ihs.subtitle,
      w: ihs.outer_length_mm,
      h: ihs.outer_width_mm,
      ihsData: ihs
    });
  }
  blocks.push({
    kind: 'assembly',
    w: layout.envW,
    h: layout.envH,
    layout
  });

  const pxPerMm = 5.4;
  const padX = 28;
  const padTop = 36;
  const padBottom = 46;
  const gapMm = 12;

  const slotWidthsMm = blocks.map((b) => Math.max(b.w, 34));
  const totalMmW = slotWidthsMm.reduce((a, b) => a + b, 0) + gapMm * Math.max(0, blocks.length - 1);
  const maxMmH = Math.max(...blocks.map((b) => b.h), 14);

  const targetMaxW = 560;
  const effectiveScale = Math.min(pxPerMm, (targetMaxW - padX * 2) / Math.max(totalMmW, 1));
  const contentW = totalMmW * effectiveScale;
  const svgW = Math.max(360, Math.round(contentW + padX * 2));
  const svgH = Math.round(maxMmH * effectiveScale + padTop + padBottom);

  const baselineY = padTop + maxMmH * effectiveScale;
  const elements = [];

  // Subtle 10mm reference grid
  const gridStep = 10 * effectiveScale;
  if (gridStep >= 14) {
    for (let x = padX; x <= svgW - padX + 1; x += gridStep) {
      elements.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop - 8}" x2="${x.toFixed(1)}" y2="${baselineY}" stroke="var(--svg-grid)" stroke-width="0.75" />`
      );
    }
    for (let y = baselineY; y >= padTop - 8; y -= gridStep) {
      elements.push(
        `<line x1="${padX}" y1="${y.toFixed(1)}" x2="${svgW - padX}" y2="${y.toFixed(1)}" stroke="var(--svg-grid)" stroke-width="0.75" />`
      );
    }
  }

  let cursorX = Math.max(padX, (svgW - contentW) / 2);
  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx];
    const slotW = slotWidthsMm[idx] * effectiveScale;
    const rw = b.w * effectiveScale;
    const rh = b.h * effectiveScale;
    const x = cursorX + (slotW - rw) / 2;
    const y = baselineY - rh;
    const cx = cursorX + slotW / 2;
    const cy = y + rh / 2;

    if (b.kind === 'ihs') {
      renderIhsShapeSvg(elements, b, x, y, rw, rh, cx, cy, baselineY, effectiveScale);
    } else {
      const m = b.layout;
      // Outer assembly / substrate enclosure frame
      const envStroke = m.isMeasuredEnv ? 'var(--svg-assembly-stroke)' : 'var(--svg-area-stroke)';
      const envFill = m.isContiguous ? 'var(--svg-assembly-fill)' : 'none';
      const envDash = m.isMeasuredEnv && m.isContiguous ? '' : 'stroke-dasharray="5 3"';
      elements.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="3" fill="${envFill}" stroke="${envStroke}" stroke-width="${m.isMeasuredEnv ? '1.8' : '1.3'}" ${envDash} />`
      );

      // Internal individual tiles at real scale
      for (const t of m.tiles) {
        const tx = x + t.x * effectiveScale;
        const ty = y + t.y * effectiveScale;
        const tw = Math.max(2, t.w * effectiveScale);
        const th = Math.max(2, t.h * effectiveScale);
        if (t.isFiller) {
          elements.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw.toFixed(1)}" height="${th.toFixed(1)}" rx="1" fill="var(--svg-filler-fill)" stroke="var(--svg-filler-stroke)" stroke-width="0.9" stroke-dasharray="2 2" />`
          );
        } else {
          const fill = t.measured ? 'var(--svg-die-fill)' : 'var(--svg-area-fill)';
          const stroke = t.measured ? 'var(--svg-die-stroke)' : 'var(--svg-area-stroke)';
          const dash = t.measured ? '' : 'stroke-dasharray="3 2"';
          elements.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw.toFixed(1)}" height="${th.toFixed(1)}" rx="1.2" fill="${fill}" stroke="${stroke}" stroke-width="1.2" ${dash} />`
          );
        }
        if (t.label && tw >= 22 && th >= 11) {
          const fontSize = tw >= 46 && th >= 18 ? 9.5 : 8;
          const lbl = shortSvgLabel(t.label, Math.max(3, Math.floor(tw / 5.5)));
          elements.push(
            `<text x="${(tx + tw / 2).toFixed(1)}" y="${(ty + th / 2 + fontSize * 0.35).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="${fontSize}" fill="${t.isFiller ? 'var(--text-muted)' : (t.measured ? 'var(--text)' : 'var(--text-secondary)')}">${esc(lbl)}</text>`
          );
        }
      }

      // Top title & bottom dimension
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${m.isMeasuredEnv ? 'var(--assembly-text)' : 'var(--text)'}">${esc(m.topTitle)}</text>`
      );
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(baselineY + 16).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="10.5" font-weight="${m.isMeasuredEnv ? '600' : '400'}" fill="${m.isMeasuredEnv ? 'var(--assembly-text)' : 'var(--text-secondary)'}">${esc(m.bottomDim)}</text>`
      );
    }

    cursorX += slotW + gapMm * effectiveScale;
  }

  // Scale bar (10 mm)
  const scaleLen = 10 * effectiveScale;
  const sbY = svgH - 11;
  elements.push(
    `<line x1="${padX}" y1="${sbY}" x2="${(padX + scaleLen).toFixed(1)}" y2="${sbY}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<line x1="${padX}" y1="${sbY - 3}" x2="${padX}" y2="${sbY + 3}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<line x1="${(padX + scaleLen).toFixed(1)}" y1="${sbY - 3}" x2="${(padX + scaleLen).toFixed(1)}" y2="${sbY + 3}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<text x="${(padX + scaleLen + 6).toFixed(1)}" y="${sbY + 3.5}" font-family="var(--mono)" font-size="10" fill="var(--text-muted)">10 mm 同比例尺</text>`
  );

  return `
    <div class="diagram-box">
      <div class="diagram-header">
        <span class="diagram-header-title">
          ${headerBadge}
          <span>共 ${totalCount} 顆主動裸晶（${esc(dieSummaryParts.join(' + '))}）</span>
        </span>
        ${headerDimText ? `<span class="diagram-header-dim">${esc(headerDimText)}</span>` : ''}
      </div>
      <svg class="blueprint-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="多晶粒等比例排列與拼接尺寸示意圖">
        ${elements.join('')}
      </svg>
      <div class="diagram-caption">
        <span>${
          layout.isContiguous
            ? '綠框＝多晶粒緊密拼接外框；內部實線藍框＝實測子晶粒、虛線灰框＝僅面積／填充矽（示意排列）'
            : '外虛線框＝多顆獨立裸晶於基板之排列範圍示意（晶粒間有實體間距）；詳細單顆尺寸見下方列表'
        }</span>
        <span class="mono">比例 1 mm ≈ ${effectiveScale.toFixed(1)} px</span>
      </div>
    </div>
  `;
}

function renderDieBlueprintSvg(items, { ihs = null } = {}) {
  // items: [{ label, sublabel, length_mm, width_mm, area_mm2, isAreaOnly, count }]
  // Renders all shapes to the EXACT SAME mm scale for honest side-by-side comparison.
  const shapes = [];

  if (ihs) {
    shapes.push({
      kind: 'ihs',
      label: ihs.title,
      sublabel: ihs.subtitle,
      w: ihs.outer_length_mm,
      h: ihs.outer_width_mm,
      ihsData: ihs
    });
  }

  for (const it of items) {
    if (it.length_mm && it.width_mm) {
      shapes.push({
        kind: 'measured',
        label: it.label,
        sublabel: it.sublabel,
        w: it.length_mm,
        h: it.width_mm,
        dimText: `${fmtNum(it.length_mm)} × ${fmtNum(it.width_mm)} mm`,
        areaText: it.area_mm2 ? `${fmtNum(it.area_mm2, 1)} mm²` : '',
        count: it.count ?? 1
      });
    } else if (it.area_mm2) {
      const side = Math.sqrt(it.area_mm2);
      shapes.push({
        kind: 'area_only',
        label: it.label,
        sublabel: it.sublabel,
        w: side,
        h: side,
        dimText: `僅面積 ${fmtNum(it.area_mm2, 1)} mm²`,
        areaText: `(等面積示意)`,
        count: it.count ?? 1
      });
    }
  }

  if (shapes.length === 0) return '';

  const pxPerMm = 5.2;
  const padX = 28;
  const padTop = 36;
  const padBottom = 42;

  const slotWidthsMm = shapes.map((s) => Math.max(s.w, 26));
  const gapMm = 10;
  const totalMmW =
    slotWidthsMm.reduce((acc, w) => acc + w, 0) + gapMm * Math.max(0, shapes.length - 1);
  const maxMmH = Math.max(...shapes.map((s) => s.h), 12);

  // Scale down only if total width exceeds 560px so everything stays sharp and proportional
  const targetMaxW = 560;
  const effectiveScale = Math.min(pxPerMm, (targetMaxW - padX * 2) / Math.max(totalMmW, 1));
  const contentW = totalMmW * effectiveScale;
  const svgW = Math.max(320, Math.round(contentW + padX * 2));
  const svgH = Math.round(maxMmH * effectiveScale + padTop + padBottom);

  let cursorX = Math.max(padX, (svgW - contentW) / 2);
  const baselineY = padTop + maxMmH * effectiveScale;
  const elements = [];

  // Subtle 10mm reference grid lines
  const gridStep = 10 * effectiveScale;
  if (gridStep >= 16) {
    for (let x = padX; x <= svgW - padX + 1; x += gridStep) {
      elements.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop - 8}" x2="${x.toFixed(1)}" y2="${baselineY}" stroke="var(--svg-grid)" stroke-width="0.75" />`
      );
    }
    for (let y = baselineY; y >= padTop - 8; y -= gridStep) {
      elements.push(
        `<line x1="${padX}" y1="${y.toFixed(1)}" x2="${svgW - padX}" y2="${y.toFixed(1)}" stroke="var(--svg-grid)" stroke-width="0.75" />`
      );
    }
  }

  for (let idx = 0; idx < shapes.length; idx++) {
    const s = shapes[idx];
    const slotW = slotWidthsMm[idx] * effectiveScale;
    const rw = s.w * effectiveScale;
    const rh = s.h * effectiveScale;
    const x = cursorX + (slotW - rw) / 2;
    const y = baselineY - rh;
    const cx = cursorX + slotW / 2;
    const cy = y + rh / 2;

    if (s.kind === 'ihs') {
      renderIhsShapeSvg(elements, s, x, y, rw, rh, cx, cy, baselineY, effectiveScale);
    } else if (s.kind === 'measured') {
      elements.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="1.5" fill="var(--svg-die-fill)" stroke="var(--svg-die-stroke)" stroke-width="1.5" />`
      );
      const countPrefix = s.count > 1 ? `${s.count}× ` : '';
      const topLabel = `${countPrefix}${shortSvgLabel(s.label, 18 - countPrefix.length)}`;
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text)">${esc(topLabel)}</text>`
      );
      if (rw >= 48 && rh >= 24) {
        elements.push(
          `<text x="${cx.toFixed(1)}" y="${(cy + 3).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--accent)">${esc(s.areaText)}</text>`
        );
      }
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(baselineY + 14).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--text)">${esc(s.dimText)}</text>`
      );
    } else {
      elements.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="1.5" fill="var(--svg-area-fill)" stroke="var(--svg-area-stroke)" stroke-width="1.3" stroke-dasharray="4 3" />`
      );
      const countPrefix = s.count > 1 ? `${s.count}× ` : '';
      const topLabel = `${countPrefix}${shortSvgLabel(s.label, 18 - countPrefix.length)}`;
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--text-secondary)">${esc(topLabel)}</text>`
      );
      if (rw >= 44 && rh >= 22) {
        elements.push(
          `<text x="${cx.toFixed(1)}" y="${(cy + 3).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">僅面積</text>`
        );
      }
      elements.push(
        `<text x="${cx.toFixed(1)}" y="${(baselineY + 14).toFixed(1)}" text-anchor="middle" font-family="var(--mono)" font-size="10" fill="var(--text-muted)">${esc(s.dimText)}</text>`
      );
    }

    cursorX += slotW + gapMm * effectiveScale;
  }

  // Scale bar (10 mm)
  const scaleLen = 10 * effectiveScale;
  const sbY = svgH - 10;
  elements.push(
    `<line x1="${padX}" y1="${sbY}" x2="${(padX + scaleLen).toFixed(1)}" y2="${sbY}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<line x1="${padX}" y1="${sbY - 3}" x2="${padX}" y2="${sbY + 3}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<line x1="${(padX + scaleLen).toFixed(1)}" y1="${sbY - 3}" x2="${(padX + scaleLen).toFixed(1)}" y2="${sbY + 3}" stroke="var(--text-secondary)" stroke-width="1.5" />` +
      `<text x="${(padX + scaleLen + 6).toFixed(1)}" y="${sbY + 3.5}" font-family="var(--mono)" font-size="10" fill="var(--text-muted)">10 mm 同比例尺</text>`
  );

  return `
    <div class="diagram-box">
      <svg class="blueprint-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="等比例尺寸示意圖">
        ${elements.join('')}
      </svg>
      <div class="diagram-caption">
        <span>實線藍框＝實測長寬；虛線灰框＝僅公開面積之等面積示意（非實測邊長）</span>
        <span class="mono">比例 1 mm ≈ ${effectiveScale.toFixed(1)} px</span>
      </div>
    </div>
  `;
}

/* ==================== View Renderers ==================== */

function parseSortValue(val) {
  const idx = val.lastIndexOf('_');
  if (idx === -1) return { key: val, dir: 'asc' };
  return { key: val.slice(0, idx), dir: val.slice(idx + 1) === 'asc' ? 'asc' : 'desc' };
}

function comparePositiveNum(aVal, bVal, dir) {
  const aValid = aVal > 0;
  const bValid = bVal > 0;
  if (aValid !== bValid) return aValid ? -1 : 1; // Always keep missing/unknown values at bottom
  if (!aValid && !bValid) return 0;
  return dir === 'asc' ? aVal - bVal : bVal - aVal;
}

function getProductIhsArea(product) {
  const pkg = DB.packages[product.package_id];
  if (pkg?.has_ihs && pkg.ihs?.outer_length_mm && pkg.ihs?.outer_width_mm) {
    return pkg.ihs.outer_length_mm * pkg.ihs.outer_width_mm;
  }
  return 0;
}

function getProductStatusRank(product) {
  if (product.die_configs.length > 1) return 30 + product.die_configs.length;
  const cfg = product.die_configs[0];
  const isMulti = cfg.dies.length > 1 || cfg.dies.some((r) => r.count > 1);
  if (!isMulti) return 0;
  return cfg.assembly_dimensions?.layout === 'contiguous' ? 20 : 10;
}

function parseProcessNodeNm(nodeStr) {
  if (!nodeStr) return 999;
  const angstrom = nodeStr.match(/(\d+(?:\.\d+)?)\s*A\b/i);
  if (angstrom) return Number(angstrom[1]) / 10;
  const num = nodeStr.match(/(\d+(?:\.\d+)?)/);
  return num ? Number(num[1]) : 999;
}

function updateSortHeaderIndicators(tableName, sortValue) {
  const { key, dir } = parseSortValue(sortValue);
  document.querySelectorAll(`th.sortable[data-sort-table="${tableName}"]`).forEach((th) => {
    if (th.dataset.sortKey === key) {
      th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
    } else {
      th.setAttribute('aria-sort', 'none');
    }
  });
  const sel = tableName === 'products' ? $('#sort-products') : $('#sort-dies');
  if (sel && sel.value !== sortValue && [...sel.options].some((o) => o.value === sortValue)) {
    sel.value = sortValue;
  }
}

function toggleTableSort(tableName, key) {
  const isProducts = tableName === 'products';
  const current = parseSortValue(isProducts ? state.pSort : state.dSort);
  const defaults = isProducts ? PRODUCT_SORT_DEFAULTS : DIE_SORT_DEFAULTS;
  const nextDir =
    current.key === key
      ? current.dir === 'asc'
        ? 'desc'
        : 'asc'
      : defaults[key] || 'asc';
  const nextVal = `${key}_${nextDir}`;
  if (isProducts) {
    state.pSort = nextVal;
    renderProductsView();
  } else {
    state.dSort = nextVal;
    renderDiesView();
  }
}

function renderProductsView() {
  const tokens = tokenize(state.q);
  let rows = Object.values(DB.products).filter((p) => {
    if (state.pCategory && p.category !== state.pCategory) return false;
    if (state.pVendor && p.vendor !== state.pVendor) return false;
    if (state.pPlatform && p.platform !== state.pPlatform) return false;
    if (state.pOnlyMixed && p.die_configs.length < 2) return false;
    if (state.pOnlyIhs && !DB.packages[p.package_id]?.has_ihs) return false;
    return matchesTokens(productSearchCache.get(p.id) ?? '', tokens);
  });

  const { key: sortKey, dir: sortDir } = parseSortValue(state.pSort);
  const mul = sortDir === 'asc' ? 1 : -1;

  rows.sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case 'name':
        cmp = a.name.localeCompare(b.name) * mul;
        break;
      case 'platform':
        cmp = ((PLATFORM_ORDER[a.platform] ?? 99) - (PLATFORM_ORDER[b.platform] ?? 99)) * mul;
        break;
      case 'area':
        cmp = comparePositiveNum(getProductMaxArea(a), getProductMaxArea(b), sortDir);
        break;
      case 'ihs': {
        const ia = getProductIhsArea(a);
        const ib = getProductIhsArea(b);
        cmp = (ia - ib) * mul;
        if (cmp === 0) {
          const sa = DB.packages[a.package_id]?.socket ?? '';
          const sb = DB.packages[b.package_id]?.socket ?? '';
          cmp = sa.localeCompare(sb) * mul;
        }
        break;
      }
      case 'status':
        cmp = (getProductStatusRank(a) - getProductStatusRank(b)) * mul;
        break;
      case 'year':
      default:
        cmp = (a.release_year - b.release_year) * mul;
        break;
    }
    return cmp || b.release_year - a.release_year || a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name);
  });

  updateSortHeaderIndicators('products', state.pSort);
  $('#result-count').textContent = `顯示 ${rows.length} / ${DB.meta.stats.product_count} 款型號`;
  const tbody = $('#products-tbody');

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">找不到符合條件的型號，試著減少關鍵字或重設篩選條件。</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((p) => {
      const pkg = DB.packages[p.package_id];
      const isMixed = p.die_configs.length > 1;

      const diesHtml = p.die_configs
        .map((cfg) => {
          const prefix = isMixed
            ? `<span class="badge badge-mixed">${esc(STATUS_LABELS[cfg.status] || cfg.status)}</span>`
            : '';
          const isMultiCfg = cfg.dies.length > 1 || cfg.dies.some((r) => r.count > 1);
          const ad = cfg.assembly_dimensions;
          const assemblyBanner =
            isMultiCfg && ad?.length_mm && ad?.width_mm
              ? `<div class="die-inline-item"><span class="badge badge-assembly">${ad.layout === 'contiguous' ? '整體拼接' : '多 Die 包絡'}</span> <span class="dim-text"><strong>${fmtNum(ad.length_mm)} × ${fmtNum(ad.width_mm)} mm</strong></span></div>`
              : '';
          const parts = cfg.dies
            .map((ref) => {
              const die = DB.dies[ref.die_id];
              if (!die) return '';
              const cnt = ref.count > 1 ? `×${ref.count} ` : '';
              return `
                <button type="button" class="link-chip" data-open-die="${esc(die.id)}" title="檢視共用 ${esc(die.codename)} 的型號">
                  ${cnt}${esc(die.codename)}${die.stepping ? ` (${esc(die.stepping)})` : ''}
                </button>
                <span class="dim-text">${esc(formatDieDimShort(die))}</span>
                ${formatDiePrecisionBadge(die)}
              `;
            })
            .join(' <span class="dim-muted">+</span> ');
          return `${assemblyBanner}<div class="die-inline-item">${prefix}${parts}</div>`;
        })
        .join('');

      let pkgHtml = `<span class="dim-muted">裸晶直觸</span>`;
      if (pkg?.has_ihs && pkg.ihs) {
        const ihsDim = `${fmtNum(pkg.ihs.outer_length_mm)}×${fmtNum(pkg.ihs.outer_width_mm)} mm`;
        const contactNote =
          pkg.ihs.shape === 'notched_square' && pkg.ihs.contact_length_mm
            ? `<div class="cell-sub">平面區 ${fmtNum(pkg.ihs.contact_length_mm)}×${fmtNum(pkg.ihs.contact_width_mm)} mm</div>`
            : '';
        pkgHtml = `
          <div><span class="badge badge-ihs">${esc(pkg.socket)}</span> <span class="dim-text">${ihsDim}</span></div>
          ${contactNote}
        `;
      } else if (pkg?.socket) {
        pkgHtml = `<span class="cell-sub">${esc(pkg.socket)}（裸晶）</span>`;
      }

      const firstCfg = p.die_configs[0];
      const firstIsMulti = firstCfg.dies.length > 1 || firstCfg.dies.some((r) => r.count > 1);
      const statusHtml = isMixed
        ? `<span class="badge badge-mixed">混用 ${p.die_configs.length} 種 Die</span>`
        : firstIsMulti
        ? firstCfg.assembly_dimensions?.layout === 'contiguous'
          ? `<span class="badge badge-assembly">緊密拼接多 Die</span>`
          : `<span class="badge">多 Die 分散組合</span>`
        : `<span class="dim-muted">單一標準</span>`;

      return `
        <tr data-open-product="${esc(p.id)}">
          <td>
            <div class="cell-title">${esc(p.name)}</div>
            <div class="cell-sub">${esc(p.vendor)} · ${esc(CATEGORY_LABELS[p.category] || p.category)} · ${esc(p.series)}</div>
          </td>
          <td><span class="badge">${esc(PLATFORM_LABELS[p.platform] || p.platform)}</span></td>
          <td class="mono">${p.release_year}</td>
          <td><div class="die-inline-list">${diesHtml}</div></td>
          <td>${pkgHtml}</td>
          <td>${statusHtml}</td>
        </tr>
      `;
    })
    .join('');
}

function renderDiesView() {
  const tokens = tokenize(state.q);
  let rows = Object.values(DB.dies).filter((d) => {
    if (state.dVendor && d.vendor !== state.dVendor) return false;
    if (state.dCategory && d.category !== state.dCategory) return false;
    if (state.dPrecision === 'measured' && !(d.dimensions.length_mm && d.dimensions.width_mm)) {
      return false;
    }
    if (state.dPrecision === 'area_only' && d.dimensions.precision !== 'area_only') {
      return false;
    }
    const uniqueCount = new Set((DB.indexes.products_by_die[d.id] ?? []).map((x) => x.product_id)).size;
    if (state.dOnlyShared && uniqueCount < 2) return false;
    return matchesTokens(dieSearchCache.get(d.id) ?? '', tokens);
  });

  const sharedCount = (d) =>
    new Set((DB.indexes.products_by_die[d.id] ?? []).map((x) => x.product_id)).size;
  const dieArea = (d) => d.dimensions.area_mm2 ?? d.dimensions.measured_area_mm2 ?? 0;
  const dieLxwArea = (d) =>
    d.dimensions.length_mm && d.dimensions.width_mm
      ? d.dimensions.length_mm * d.dimensions.width_mm
      : 0;

  const { key: sortKey, dir: sortDir } = parseSortValue(state.dSort);
  const mul = sortDir === 'asc' ? 1 : -1;

  rows.sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case 'name':
        cmp = a.codename.localeCompare(b.codename) * mul;
        break;
      case 'process': {
        cmp = (parseProcessNodeNm(a.process.node) - parseProcessNodeNm(b.process.node)) * mul;
        if (cmp === 0) {
          cmp = `${a.process.foundry} ${a.process.node}`.localeCompare(`${b.process.foundry} ${b.process.node}`) * mul;
        }
        break;
      }
      case 'year':
        cmp = (a.release_year - b.release_year) * mul;
        break;
      case 'lxw':
        cmp = comparePositiveNum(dieLxwArea(a), dieLxwArea(b), sortDir);
        break;
      case 'area':
        cmp = comparePositiveNum(dieArea(a), dieArea(b), sortDir);
        break;
      case 'shared':
      default:
        cmp = (sharedCount(a) - sharedCount(b)) * mul;
        break;
    }
    return cmp || dieArea(b) - dieArea(a) || a.codename.localeCompare(b.codename);
  });

  updateSortHeaderIndicators('dies', state.dSort);
  $('#result-count').textContent = `顯示 ${rows.length} / ${DB.meta.stats.die_count} 顆矽晶粒`;
  const tbody = $('#dies-tbody');

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">找不到符合條件的 Die。</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((d) => {
      const linked = DB.indexes.products_by_die[d.id] ?? [];
      const uniq = [];
      const seen = new Set();
      for (const item of linked) {
        if (!seen.has(item.product_id)) {
          seen.add(item.product_id);
          uniq.push(item);
        }
      }

      const lxwHtml =
        d.dimensions.length_mm && d.dimensions.width_mm
          ? `<span class="dim-text">${fmtNum(d.dimensions.length_mm)} × ${fmtNum(d.dimensions.width_mm)}</span> ${formatDiePrecisionBadge(d)}`
          : `<span class="dim-muted">—</span> ${formatDiePrecisionBadge(d)}`;

      const areaHtml = d.dimensions.area_mm2
        ? `${fmtNum(d.dimensions.area_mm2, 1)}${
            d.dimensions.measured_area_mm2 &&
            Math.abs(d.dimensions.measured_area_mm2 - d.dimensions.area_mm2) >= 2
              ? `<div class="cell-sub">實測 ${fmtNum(d.dimensions.measured_area_mm2, 1)}</div>`
              : ''
          }`
        : '未公開';

      const previewHtml = uniq
        .slice(0, 4)
        .map((x) => `${esc(x.product_name)}${x.is_mixed_die_product ? ' <span class="badge badge-mixed">混</span>' : ''}`)
        .join('、');
      const moreText = uniq.length > 4 ? ` <span class="dim-muted">…等 ${uniq.length} 款</span>` : '';

      return `
        <tr data-open-die="${esc(d.id)}">
          <td>
            <div class="cell-title">${esc(d.codename)}${d.stepping ? ` <span class="badge">${esc(d.stepping)}</span>` : ''}</div>
            <div class="cell-sub">${esc(d.vendor)} · ${esc(CATEGORY_LABELS[d.category] || d.category)} · ${esc(d.architecture)}</div>
          </td>
          <td><span class="mono">${esc(d.process.foundry)} ${esc(d.process.node)}</span></td>
          <td class="mono">${d.release_year}</td>
          <td class="num">${lxwHtml}</td>
          <td class="num">${areaHtml}</td>
          <td class="num"><strong>${uniq.length}</strong> 款</td>
          <td style="max-width: 340px;">${previewHtml}${moreText}</td>
        </tr>
      `;
    })
    .join('');
}

function renderMixedView() {
  const tokens = tokenize(state.q);
  const list = DB.indexes.multi_die_products
    .map((entry) => DB.products[entry.product_id])
    .filter((p) => {
      if (state.mCategory && p.category !== state.mCategory) return false;
      if (state.mVendor && p.vendor !== state.mVendor) return false;
      return matchesTokens(productSearchCache.get(p.id) ?? '', tokens);
    })
    .sort((a, b) => b.release_year - a.release_year || a.name.localeCompare(b.name));

  $('#result-count').textContent = `顯示 ${list.length} / ${DB.meta.stats.multi_die_product_count} 款混用多 Die 型號`;
  const container = $('#mixed-list');

  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state">找不到符合條件的混用型號。</div>';
    return;
  }

  container.innerHTML = list
    .map((p) => {
      const areas = p.die_configs.map(getConfigPrimaryArea).filter((a) => a > 0);
      let diffPill = '';
      if (areas.length >= 2) {
        const minA = Math.min(...areas);
        const maxA = Math.max(...areas);
        if (maxA > minA * 1.02) {
          const pct = Math.round(((maxA - minA) / minA) * 100);
          diffPill = `<span class="badge badge-mixed">面積差距 +${pct}%（${fmtNum(minA, 0)} vs ${fmtNum(maxA, 0)} mm²）</span>`;
        }
      }

      const variantsHtml = p.die_configs
        .map((cfg) => {
          const diesDesc = cfg.dies
            .map((ref) => {
              const die = DB.dies[ref.die_id];
              const cnt = ref.count > 1 ? `×${ref.count} ` : '';
              return `
                <div class="die-inline-item">
                  <button type="button" class="link-chip" data-open-die="${esc(die.id)}">
                    ${cnt}${esc(die.codename)}${die.stepping ? ` (${esc(die.stepping)})` : ''}
                  </button>
                  <span class="dim-text">${esc(formatDieDimShort(die))}</span>
                  ${formatDiePrecisionBadge(die)}
                </div>
              `;
            })
            .join('');

          const idTags = [];
          if (cfg.identifiers) {
            for (const m of cfg.identifiers.chip_marking ?? []) idTags.push(`刻印 ${m}`);
            for (const s of cfg.identifiers.stepping ?? []) idTags.push(`Stepping ${s}`);
            for (const sp of cfg.identifiers.s_spec ?? []) idTags.push(`S-Spec ${sp}`);
          }

          return `
            <div class="variant-box">
              <div class="variant-box-head">
                <span>${esc(cfg.label)}</span>
                <span class="badge">${esc(STATUS_LABELS[cfg.status] || cfg.status)}</span>
              </div>
              ${diesDesc}
              ${
                idTags.length
                  ? `<div class="id-tags">${idTags.map((t) => `<span class="id-tag">${esc(t)}</span>`).join('')}</div>`
                  : ''
              }
              ${cfg.notes ? `<div class="variant-meta">${esc(cfg.notes)}</div>` : ''}
            </div>
          `;
        })
        .join('');

      return `
        <article class="mixed-card">
          <div class="mixed-card-header">
            <div class="mixed-card-title">
              <button type="button" data-open-product="${esc(p.id)}">${esc(p.name)}</button>
              <span class="badge">${esc(p.vendor)}</span>
              <span class="badge">${esc(PLATFORM_LABELS[p.platform] || p.platform)}</span>
              <span class="mono dim-muted">${p.release_year}</span>
            </div>
            <div>${diffPill}</div>
          </div>
          <div class="mixed-variants-grid">${variantsHtml}</div>
        </article>
      `;
    })
    .join('');
}

function renderIhsView() {
  const tokens = tokenize(state.q);
  const ihsPkgs = DB.indexes.desktop_ihs_packages
    .map((id) => DB.packages[id])
    .filter((pkg) => {
      const hay = `${pkg.id} ${pkg.name} ${pkg.socket} ${pkg.vendor} ${pkg.notes ?? ''} ${pkg.ihs?.notes ?? ''}`.toLowerCase();
      return matchesTokens(hay, tokens);
    });

  $('#result-count').textContent = `共 ${ihsPkgs.length} 種桌上型／工作站／伺服器頂蓋（IHS）封裝規範`;
  const grid = $('#ihs-grid');

  grid.innerHTML = ihsPkgs
    .map((pkg) => {
      const linkedProducts = Object.values(DB.products).filter((p) => p.package_id === pkg.id);
      const ihs = pkg.ihs;
      const svg = renderDieBlueprintSvg([], {
        ihs: {
          title: pkg.socket,
          subtitle: SHAPE_LABELS[ihs.shape] || ihs.shape,
          shape: ihs.shape,
          outer_length_mm: ihs.outer_length_mm,
          outer_width_mm: ihs.outer_width_mm,
          contact_length_mm: ihs.contact_length_mm,
          contact_width_mm: ihs.contact_width_mm
        }
      });

      return `
        <article class="ihs-card">
          <div class="ihs-card-head">
            <h3>${esc(pkg.name)}</h3>
            <span class="badge badge-ihs">${linkedProducts.length} 款收錄型號</span>
          </div>
          ${svg}
          <dl class="spec-kv">
            <dt>基板尺寸</dt>
            <dd class="mono">${pkg.substrate_mm ? `${fmtNum(pkg.substrate_mm.length)} × ${fmtNum(pkg.substrate_mm.width)} mm` : '—'}</dd>
            <dt>頂蓋外框</dt>
            <dd class="mono"><strong>${fmtNum(ihs.outer_length_mm)} × ${fmtNum(ihs.outer_width_mm)} mm</strong></dd>
            <dt>有效平面區</dt>
            <dd class="mono">${ihs.contact_length_mm ? `${fmtNum(ihs.contact_length_mm)} × ${fmtNum(ihs.contact_width_mm)} mm` : '同外框'}</dd>
            <dt>頂蓋外型</dt>
            <dd>${esc(SHAPE_LABELS[ihs.shape] || ihs.shape)}</dd>
            ${ihs.thickness_mm ? `<dt>頂蓋厚度</dt><dd class="mono">約 ${fmtNum(ihs.thickness_mm)} mm</dd>` : ''}
            ${ihs.z_height_from_pcb_mm ? `<dt>主板至頂蓋高度</dt><dd class="mono">${esc(ihs.z_height_from_pcb_mm)} mm</dd>` : ''}
            ${ihs.mounting_pattern_mm ? `<dt>散熱器孔距</dt><dd class="mono">${esc(ihs.mounting_pattern_mm)} mm</dd>` : ''}
          </dl>
          ${ihs.notes ? `<div class="callout">${esc(ihs.notes)}</div>` : ''}
          <div>
            <button type="button" class="btn-ghost btn-sm" data-open-package="${esc(pkg.id)}">
              檢視全部 ${linkedProducts.length} 款 ${esc(pkg.socket)} 處理器 →
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

/* ==================== Detail Drawer Renderers ==================== */

function renderProductDetail(productId) {
  const p = DB.products[productId];
  if (!p) return '<p>找不到該型號。</p>';
  const pkg = DB.packages[p.package_id];
  const isMixed = p.die_configs.length > 1;

  const isSingleMultiTile =
    !isMixed &&
    (p.die_configs[0].dies.length > 1 || p.die_configs[0].dies.some((r) => r.count > 1));

  // Build blueprint diagram:
  // - Single-config multi-die / multi-tile -> 2D physical layout & combined assembly blueprint
  // - Mixed-die -> side-by-side variant comparison
  // - Monolithic single-die -> 1:1 die (+ IHS) blueprint
  const diagramItems = [];
  if (isMixed) {
    for (const cfg of p.die_configs) {
      const mainRef = cfg.dies[0];
      const die = DB.dies[mainRef.die_id];
      const totalArea = getConfigPrimaryArea(cfg);
      if (cfg.dies.length === 1 && mainRef.count === 1) {
        diagramItems.push({
          label: `${die.codename}${die.stepping ? ` (${die.stepping})` : ''}`,
          length_mm: die.dimensions.length_mm,
          width_mm: die.dimensions.width_mm,
          area_mm2: die.dimensions.area_mm2 ?? die.dimensions.measured_area_mm2,
          count: 1
        });
      } else {
        diagramItems.push({
          label: cfg.label.split('(')[0].trim(),
          length_mm: cfg.assembly_dimensions?.length_mm ?? null,
          width_mm: cfg.assembly_dimensions?.width_mm ?? null,
          area_mm2: totalArea,
          count: 1
        });
      }
    }
  } else if (!isSingleMultiTile) {
    const cfg = p.die_configs[0];
    for (const ref of cfg.dies) {
      const die = DB.dies[ref.die_id];
      diagramItems.push({
        label: `${die.codename}${die.stepping ? ` (${die.stepping})` : ''}`,
        length_mm: die.dimensions.length_mm,
        width_mm: die.dimensions.width_mm,
        area_mm2: die.dimensions.area_mm2 ?? die.dimensions.measured_area_mm2,
        count: ref.count
      });
    }
  }

  const ihsVisual =
    pkg?.has_ihs && pkg.ihs
      ? {
          title: `${pkg.socket} 頂蓋`,
          subtitle: pkg.ihs.shape === 'notched_square' ? `平面 ${fmtNum(pkg.ihs.contact_length_mm)}×${fmtNum(pkg.ihs.contact_width_mm)}` : 'IHS',
          shape: pkg.ihs.shape,
          outer_length_mm: pkg.ihs.outer_length_mm,
          outer_width_mm: pkg.ihs.outer_width_mm,
          contact_length_mm: pkg.ihs.contact_length_mm,
          contact_width_mm: pkg.ihs.contact_width_mm
        }
      : null;

  const diagramHtml = isSingleMultiTile
    ? renderMultiDieBlueprintSvg(p.die_configs[0], { ihs: ihsVisual })
    : renderDieBlueprintSvg(diagramItems, { ihs: ihsVisual });

  const singleAd = isSingleMultiTile ? p.die_configs[0].assembly_dimensions : null;
  const assemblyCalloutSection =
    isSingleMultiTile && !pkg?.has_ihs
      ? `
        <div class="detail-section">
          <h3>${singleAd?.layout === 'contiguous' ? '整體拼接裸晶尺寸（散熱接觸面）' : '多 Die 裸晶封裝與散熱接觸說明'}</h3>
          <div class="callout ${singleAd?.length_mm ? 'callout-assembly' : ''}">
            ${
              singleAd?.length_mm && singleAd?.width_mm
                ? `<strong>${singleAd.layout === 'contiguous' ? '整體拼裝外框' : '裸晶包絡範圍'}：<span class="mono">${fmtNum(singleAd.length_mm)} × ${fmtNum(singleAd.width_mm)} mm</span></strong>${
                    singleAd.area_mm2 ? `（面積約 <span class="mono">${fmtNum(singleAd.area_mm2, 1)} mm²</span>）` : ''
                  }。`
                : `<strong>多晶粒無頂蓋封裝</strong>（${
                    singleAd?.layout === 'contiguous'
                      ? '多顆晶粒緊密拼接形成平坦散熱接觸面'
                      : '多顆獨立裸晶並排於基板上，彼此間有實體間距'
                  }${
                    singleAd?.area_mm2 ? `，總矽面積約 <span class="mono">${fmtNum(singleAd.area_mm2, 1)} mm²</span>` : ''
                  }）。`
            }
            ${singleAd?.note ? `<div style="margin-top:4px;">${esc(singleAd.note)}</div>` : ''}
          </div>
        </div>
      `
      : '';

  const ihsSection = pkg?.has_ihs && pkg.ihs
    ? `
      <div class="detail-section">
        <h3>頂蓋（IHS）與封裝尺寸</h3>
        <div class="callout callout-ihs">
          <strong>${esc(pkg.name)}</strong>：頂蓋外框 <span class="mono">${fmtNum(pkg.ihs.outer_length_mm)} × ${fmtNum(pkg.ihs.outer_width_mm)} mm</span>
          ${
            pkg.ihs.contact_length_mm && pkg.ihs.shape === 'notched_square'
              ? `（中央連續接觸平面 <span class="mono">${fmtNum(pkg.ihs.contact_length_mm)} × ${fmtNum(pkg.ihs.contact_width_mm)} mm</span>）`
              : ''
          }，
          基板 <span class="mono">${pkg.substrate_mm ? `${fmtNum(pkg.substrate_mm.length)} × ${fmtNum(pkg.substrate_mm.width)} mm` : '—'}</span>
          ${pkg.ihs.mounting_pattern_mm ? `，散熱器孔距 <span class="mono">${esc(pkg.ihs.mounting_pattern_mm)} mm</span>` : ''}。
        </div>
        ${pkg.ihs.notes ? `<p class="cell-sub" style="margin:0;">${esc(pkg.ihs.notes)}</p>` : ''}
      </div>
    `
    : pkg
    ? `
      <div class="detail-section">
        <h3>封裝形式</h3>
        <div class="callout">
          <strong>${esc(pkg.name)}</strong>（無頂蓋裸晶）
          ${
            p.package_override?.substrate_length_mm
              ? ` · 基板 <span class="mono">${fmtNum(p.package_override.substrate_length_mm)} × ${fmtNum(p.package_override.substrate_width_mm)} mm</span>`
              : pkg.substrate_mm
              ? ` · 基板 <span class="mono">${fmtNum(pkg.substrate_mm.length)} × ${fmtNum(pkg.substrate_mm.width)} mm</span>`
              : ''
          }
          ${p.package_override?.notes ? `<div class="cell-sub">${esc(p.package_override.notes)}</div>` : pkg.notes ? `<div class="cell-sub">${esc(pkg.notes)}</div>` : ''}
        </div>
      </div>
    `
    : '';

  const configsHtml = p.die_configs
    .map((cfg) => {
      const diesRows = cfg.dies
        .map((ref) => {
          const die = DB.dies[ref.die_id];
          const d = die.dimensions;
          const dimDetail =
            d.length_mm && d.width_mm
              ? `${fmtNum(d.length_mm)} × ${fmtNum(d.width_mm)} mm（標稱 ${fmtNum(d.area_mm2, 1)} mm²${
                  d.measured_area_mm2 && Math.abs(d.measured_area_mm2 - d.area_mm2) >= 1.5
                    ? `／實測 ${fmtNum(d.measured_area_mm2, 1)} mm²`
                    : ''
                }）`
              : d.area_mm2
              ? `面積 ${fmtNum(d.area_mm2, 1)} mm²（無公開實測邊長）`
              : '尺寸未公開';

          return `
            <div style="display:flex; flex-direction:column; gap:3px; padding:6px 0; border-bottom:1px solid var(--border);">
              <div class="die-inline-item">
                <button type="button" class="link-chip" data-open-die="${esc(die.id)}">
                  ${ref.count > 1 ? `×${ref.count} ` : ''}${esc(die.codename)}${die.stepping ? ` (${esc(die.stepping)})` : ''} →
                </button>
                ${formatDiePrecisionBadge(die)}
                <span class="dim-muted">${esc(die.process.foundry)} ${esc(die.process.node)}</span>
              </div>
              <div class="dim-text">${esc(dimDetail)}</div>
              ${ref.active_note ? `<div class="cell-sub">${esc(ref.active_note)}</div>` : ''}
            </div>
          `;
        })
        .join('');

      const idTags = [];
      if (cfg.identifiers) {
        for (const m of cfg.identifiers.chip_marking ?? []) idTags.push(`刻印 ${m}`);
        for (const s of cfg.identifiers.stepping ?? []) idTags.push(`Stepping ${s}`);
        for (const sp of cfg.identifiers.s_spec ?? []) idTags.push(`S-Spec ${sp}`);
      }

      const exactSiblings = (DB.indexes.products_by_signature[cfg.die_signature]?.products ?? []).filter(
        (x) => x.product_id !== p.id
      );
      const uniqueSiblings = [];
      const seenSib = new Set();
      for (const s of exactSiblings) {
        if (!seenSib.has(s.product_id)) {
          seenSib.add(s.product_id);
          uniqueSiblings.push(s);
        }
      }

      return `
        <div class="variant-box">
          <div class="variant-box-head">
            <span>${esc(cfg.label)}</span>
            <span class="badge ${isMixed ? 'badge-mixed' : ''}">${esc(STATUS_LABELS[cfg.status] || cfg.status)}</span>
          </div>
          ${diesRows}
          ${
            cfg.assembly_dimensions
              ? `<div class="variant-meta"><strong>整體多晶粒範圍：</strong>${
                  cfg.assembly_dimensions.length_mm
                    ? `<span class="mono">${fmtNum(cfg.assembly_dimensions.length_mm)} × ${fmtNum(cfg.assembly_dimensions.width_mm)} mm</span> · `
                    : ''
                }${cfg.assembly_dimensions.area_mm2 ? `<span class="mono">${fmtNum(cfg.assembly_dimensions.area_mm2, 1)} mm²</span> · ` : ''}${esc(cfg.assembly_dimensions.note || '')}</div>`
              : ''
          }
          ${
            idTags.length
              ? `<div class="id-tags">${idTags.map((t) => `<span class="id-tag">${esc(t)}</span>`).join('')}</div>`
              : ''
          }
          ${cfg.notes ? `<div class="variant-meta">${esc(cfg.notes)}</div>` : ''}
          <div class="cell-sub">組合指紋：<span class="mono">${esc(cfg.die_signature)}</span></div>
          ${
            uniqueSiblings.length
              ? `
                <div style="margin-top:4px;">
                  <div class="cell-sub" style="margin-bottom:4px;">使用完全相同晶粒配置的其他型號（${uniqueSiblings.length} 款）：</div>
                  <div class="id-tags">
                    ${uniqueSiblings
                      .map(
                        (s) =>
                          `<button type="button" class="link-chip" data-open-product="${esc(s.product_id)}">${esc(s.product_name)}${s.is_mixed_die_product ? ' [混用]' : ''}</button>`
                      )
                      .join('')}
                  </div>
                </div>
              `
              : ''
          }
        </div>
      `;
    })
    .join('');

  return `
    <div>
      <h2 class="detail-title">${esc(p.name)}</h2>
      <div class="detail-badges">
        <span class="badge badge-vendor">${esc(p.vendor)}</span>
        <span class="badge">${esc(CATEGORY_LABELS[p.category] || p.category)}</span>
        <span class="badge">${esc(PLATFORM_LABELS[p.platform] || p.platform)}</span>
        <span class="badge mono">${p.release_year}</span>
        <span class="badge">${esc(p.series)}</span>
        ${isMixed ? `<span class="badge badge-mixed">⚠ 同型號混用 ${p.die_configs.length} 種 Die</span>` : ''}
      </div>
    </div>

    ${
      isMixed
        ? `<div class="callout callout-warn"><strong>混用提醒：</strong>此市售型號在實際出貨批次中存在多種不同的實體矽晶片版本，下圖已將各版本以相同比例尺並列對照，建議購買或拆裝散熱器前先透過 GPU-Z / CPU-Z 或晶片刻印／S-Spec 確認。</div>`
        : ''
    }

    ${diagramHtml}
    ${assemblyCalloutSection}
    ${ihsSection}

    <div class="detail-section">
      <h3>晶片組成與辨識資訊（點擊 Die 代號反查完整共用家族）</h3>
      ${configsHtml}
    </div>
  `;
}

function renderDieDetail(dieId) {
  const d = DB.dies[dieId];
  if (!d) return '<p>找不到該 Die。</p>';
  const linked = DB.indexes.products_by_die[dieId] ?? [];

  const diagram = renderDieBlueprintSvg([
    {
      label: `${d.codename}${d.stepping ? ` (${d.stepping})` : ''}`,
      length_mm: d.dimensions.length_mm,
      width_mm: d.dimensions.width_mm,
      area_mm2: d.dimensions.area_mm2 ?? d.dimensions.measured_area_mm2,
      count: 1
    }
  ]);

  const rowsHtml = linked
    .map((item) => {
      return `
        <button type="button" class="related-row" data-open-product="${esc(item.product_id)}">
          <div>
            <div class="cell-title">${esc(item.product_name)}</div>
            <div class="cell-sub">
              ${esc(PLATFORM_LABELS[item.platform] || item.platform)} · ${item.release_year} · ${esc(item.variant_label)}
              ${item.active_note ? ` — ${esc(item.active_note)}` : ''}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
            ${item.count > 1 ? `<span class="badge mono">×${item.count}</span>` : ''}
            ${item.is_mixed_die_product ? `<span class="badge badge-mixed">混用</span>` : ''}
            <span class="dim-muted">→</span>
          </div>
        </button>
      `;
    })
    .join('');

  return `
    <div>
      <h2 class="detail-title">${esc(d.vendor)} ${esc(d.codename)}${d.stepping ? ` (${esc(d.stepping)})` : ''}</h2>
      <div class="detail-badges">
        <span class="badge">${esc(CATEGORY_LABELS[d.category] || d.category)}</span>
        <span class="badge">${esc(d.architecture)}</span>
        <span class="badge mono">${esc(d.process.foundry)} ${esc(d.process.node)}</span>
        <span class="badge mono">${d.release_year}</span>
        ${formatDiePrecisionBadge(d)}
      </div>
    </div>

    ${diagram}

    <div class="detail-section">
      <h3>晶片物理規格</h3>
      <dl class="spec-kv">
        <dt>實測長 × 寬</dt>
        <dd class="mono">${d.dimensions.length_mm ? `<strong>${fmtNum(d.dimensions.length_mm)} × ${fmtNum(d.dimensions.width_mm)} mm</strong>` : '未有公開實測邊長'}</dd>
        <dt>標稱淨面積</dt>
        <dd class="mono">${d.dimensions.area_mm2 ? `${fmtNum(d.dimensions.area_mm2, 2)} mm²` : '未公開'}</dd>
        ${
          d.dimensions.measured_area_mm2
            ? `<dt>實測含邊緣面積</dt><dd class="mono">${fmtNum(d.dimensions.measured_area_mm2, 2)} mm²</dd>`
            : ''
        }
        ${
          d.transistors_billion
            ? `<dt>電晶體數量</dt><dd class="mono">${fmtNum(d.transistors_billion, 2)} B（十億）</dd>`
            : ''
        }
        <dt>Die ID</dt>
        <dd class="mono">${esc(d.id)}</dd>
      </dl>
      ${d.dimensions.note ? `<div class="callout">${esc(d.dimensions.note)}</div>` : ''}
      ${d.notes ? `<p class="cell-sub" style="margin:0;">${esc(d.notes)}</p>` : ''}
    </div>

    <div class="detail-section">
      <h3>共用這顆 Die 的型號清單（${linked.length} 筆關聯）</h3>
      <div class="related-list">${rowsHtml || '<div class="empty-state">目前無關聯型號</div>'}</div>
    </div>

    <div class="detail-section">
      <h3>參考來源</h3>
      <ul class="source-list">
        ${(d.sources ?? []).map((s) => `<li>${esc(s)}</li>`).join('')}
      </ul>
    </div>
  `;
}

function renderPackageDetail(packageId) {
  const pkg = DB.packages[packageId];
  if (!pkg) return '<p>找不到該封裝。</p>';
  const linked = Object.values(DB.products)
    .filter((p) => p.package_id === packageId)
    .sort((a, b) => b.release_year - a.release_year || a.name.localeCompare(b.name));

  const ihs = pkg.ihs;
  const diagram = ihs
    ? renderDieBlueprintSvg([], {
        ihs: {
          title: pkg.socket,
          subtitle: SHAPE_LABELS[ihs.shape] || ihs.shape,
          shape: ihs.shape,
          outer_length_mm: ihs.outer_length_mm,
          outer_width_mm: ihs.outer_width_mm,
          contact_length_mm: ihs.contact_length_mm,
          contact_width_mm: ihs.contact_width_mm
        }
      })
    : '';

  return `
    <div>
      <h2 class="detail-title">${esc(pkg.name)}</h2>
      <div class="detail-badges">
        <span class="badge">${esc(pkg.vendor)}</span>
        ${pkg.socket ? `<span class="badge badge-ihs">${esc(pkg.socket)}</span>` : ''}
        <span class="badge">${linked.length} 款處理器</span>
      </div>
    </div>

    ${diagram}

    ${
      ihs
        ? `
          <div class="detail-section">
            <h3>頂蓋（IHS）機械規格</h3>
            <dl class="spec-kv">
              <dt>基板尺寸</dt>
              <dd class="mono">${pkg.substrate_mm ? `${fmtNum(pkg.substrate_mm.length)} × ${fmtNum(pkg.substrate_mm.width)} mm` : '—'}</dd>
              <dt>頂蓋外框</dt>
              <dd class="mono"><strong>${fmtNum(ihs.outer_length_mm)} × ${fmtNum(ihs.outer_width_mm)} mm</strong></dd>
              <dt>有效接觸面</dt>
              <dd class="mono">${ihs.contact_length_mm ? `${fmtNum(ihs.contact_length_mm)} × ${fmtNum(ihs.contact_width_mm)} mm` : '同外框'}</dd>
              ${ihs.thickness_mm ? `<dt>頂蓋厚度</dt><dd class="mono">約 ${fmtNum(ihs.thickness_mm)} mm</dd>` : ''}
              ${ihs.z_height_from_pcb_mm ? `<dt>Z 軸高度</dt><dd class="mono">${esc(ihs.z_height_from_pcb_mm)} mm</dd>` : ''}
              ${ihs.mounting_pattern_mm ? `<dt>散熱器孔距</dt><dd class="mono">${esc(ihs.mounting_pattern_mm)} mm</dd>` : ''}
            </dl>
            ${ihs.notes ? `<div class="callout">${esc(ihs.notes)}</div>` : ''}
          </div>
        `
        : ''
    }

    <div class="detail-section">
      <h3>採用此腳位的處理器（${linked.length} 款）</h3>
      <div class="related-list">
        ${linked
          .map(
            (p) => `
              <button type="button" class="related-row" data-open-product="${esc(p.id)}">
                <div>
                  <div class="cell-title">${esc(p.name)}</div>
                  <div class="cell-sub">${p.release_year} · ${esc(p.series)}</div>
                </div>
                <div style="display:flex; gap:5px; align-items:center;">
                  ${p.die_configs.length > 1 ? '<span class="badge badge-mixed">混用</span>' : ''}
                  <span class="dim-muted">→</span>
                </div>
              </button>
            `
          )
          .join('')}
      </div>
    </div>
  `;
}

/* ==================== Drawer & Navigation ==================== */

function openDrawer(type, id, { pushHistory = true, updateHash = true } = {}) {
  if (pushHistory) {
    const top = state.drawerStack[state.drawerStack.length - 1];
    if (!top || top.type !== type || top.id !== id) {
      state.drawerStack.push({ type, id });
    }
  }

  const drawer = $('#detail-drawer');
  const backdrop = $('#drawer-backdrop');
  const kicker = $('#drawer-kicker');
  const backBtn = $('#drawer-back');
  const body = $('#drawer-body');

  backBtn.hidden = state.drawerStack.length <= 1;

  if (type === 'product') {
    kicker.textContent = '型號詳細規格';
    body.innerHTML = renderProductDetail(id);
  } else if (type === 'die') {
    kicker.textContent = '矽晶粒與共用家族';
    body.innerHTML = renderDieDetail(id);
  } else if (type === 'package') {
    kicker.textContent = '處理器頂蓋 IHS 規範';
    body.innerHTML = renderPackageDetail(id);
  }

  body.scrollTop = 0;
  backdrop.hidden = false;
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');

  if (updateHash) {
    history.replaceState(null, '', `#${type}/${encodeURIComponent(id)}`);
  }
}

function closeDrawer({ updateHash = true } = {}) {
  state.drawerStack = [];
  const drawer = $('#detail-drawer');
  const backdrop = $('#drawer-backdrop');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.hidden = true;
  if (updateHash) {
    history.replaceState(null, '', `#tab=${state.tab}`);
  }
}

function drawerGoBack() {
  if (state.drawerStack.length <= 1) return;
  state.drawerStack.pop();
  const prev = state.drawerStack[state.drawerStack.length - 1];
  openDrawer(prev.type, prev.id, { pushHistory: false, updateHash: true });
}

function switchTab(tab, { updateHash = true } = {}) {
  state.tab = tab;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  $('#view-products').hidden = tab !== 'products';
  $('#view-dies').hidden = tab !== 'dies';
  $('#view-mixed').hidden = tab !== 'mixed';
  $('#view-ihs').hidden = tab !== 'ihs';

  $('#filters-products').hidden = tab !== 'products';
  $('#filters-dies').hidden = tab !== 'dies';
  $('#filters-mixed').hidden = tab !== 'mixed';
  $('#filters-ihs').hidden = tab !== 'ihs';

  if (updateHash && state.drawerStack.length === 0) {
    history.replaceState(null, '', `#tab=${tab}`);
  }
  renderActiveTab();
}

function hasActiveFilters() {
  return Boolean(
    state.q ||
      state.pCategory ||
      state.pVendor ||
      state.pPlatform ||
      state.pOnlyMixed ||
      state.pOnlyIhs ||
      state.dVendor ||
      state.dCategory ||
      state.dPrecision ||
      state.dOnlyShared ||
      state.mCategory ||
      state.mVendor
  );
}

function renderActiveTab() {
  $('#clear-filters').hidden = !hasActiveFilters();
  if (state.tab === 'products') renderProductsView();
  else if (state.tab === 'dies') renderDiesView();
  else if (state.tab === 'mixed') renderMixedView();
  else if (state.tab === 'ihs') renderIhsView();
}

function populateSelectOptions() {
  const productVendors = [...new Set(Object.values(DB.products).map((p) => p.vendor))].sort();
  const dieVendors = [...new Set(Object.values(DB.dies).map((d) => d.vendor))].sort();
  const mixedVendors = [
    ...new Set(DB.indexes.multi_die_products.map((m) => DB.products[m.product_id].vendor))
  ].sort();

  const fill = (sel, values) => {
    const el = $(sel);
    for (const v of values) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      el.appendChild(opt);
    }
  };
  fill('#filter-vendor', productVendors);
  fill('#die-filter-vendor', dieVendors);
  fill('#mixed-filter-vendor', mixedVendors);
}

function applyHashRoute() {
  const hash = location.hash.replace(/^#/, '');
  if (!hash) return;
  if (hash.startsWith('tab=')) {
    const t = hash.slice(4);
    if (['products', 'dies', 'mixed', 'ihs'].includes(t)) {
      closeDrawer({ updateHash: false });
      switchTab(t, { updateHash: false });
    }
  } else if (hash.includes('/')) {
    const [type, rawId] = hash.split('/');
    const id = decodeURIComponent(rawId || '');
    if (type === 'product' && DB.products[id]) {
      openDrawer('product', id, { pushHistory: true, updateHash: false });
    } else if (type === 'die' && DB.dies[id]) {
      openDrawer('die', id, { pushHistory: true, updateHash: false });
    } else if (type === 'package' && DB.packages[id]) {
      openDrawer('package', id, { pushHistory: true, updateHash: false });
    }
  }
}

/* ==================== Theme & Event Wiring ==================== */

function initTheme() {
  const saved = localStorage.getItem('die-db-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved || (prefersDark ? 'dark' : 'light');
  setTheme(theme);

  $('#theme-toggle').addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem('die-db-theme', next);
    setTheme(next);
  });
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('#theme-toggle').textContent = theme === 'dark' ? '淺色模式' : '深色模式';
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#search-input').addEventListener('input', (e) => {
    state.q = e.target.value;
    renderActiveTab();
  });

  $('#clear-filters').addEventListener('click', () => {
    state.q = '';
    state.pCategory = '';
    state.pVendor = '';
    state.pPlatform = '';
    state.pOnlyMixed = false;
    state.pOnlyIhs = false;
    state.dVendor = '';
    state.dCategory = '';
    state.dPrecision = '';
    state.dOnlyShared = false;
    state.mCategory = '';
    state.mVendor = '';

    $('#search-input').value = '';
    $('#filter-category').value = '';
    $('#filter-vendor').value = '';
    $('#filter-platform').value = '';
    $('#filter-only-mixed').checked = false;
    $('#filter-only-ihs').checked = false;
    $('#die-filter-vendor').value = '';
    $('#die-filter-category').value = '';
    $('#die-filter-precision').value = '';
    $('#die-only-shared').checked = false;
    $('#mixed-filter-category').value = '';
    $('#mixed-filter-vendor').value = '';
    renderActiveTab();
  });

  // Product filters
  $('#filter-category').addEventListener('change', (e) => { state.pCategory = e.target.value; renderProductsView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#filter-vendor').addEventListener('change', (e) => { state.pVendor = e.target.value; renderProductsView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#filter-platform').addEventListener('change', (e) => { state.pPlatform = e.target.value; renderProductsView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#sort-products').addEventListener('change', (e) => { state.pSort = e.target.value; renderProductsView(); });
  $('#filter-only-mixed').addEventListener('change', (e) => { state.pOnlyMixed = e.target.checked; renderProductsView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#filter-only-ihs').addEventListener('change', (e) => { state.pOnlyIhs = e.target.checked; renderProductsView(); $('#clear-filters').hidden = !hasActiveFilters(); });

  // Die filters
  $('#die-filter-vendor').addEventListener('change', (e) => { state.dVendor = e.target.value; renderDiesView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#die-filter-category').addEventListener('change', (e) => { state.dCategory = e.target.value; renderDiesView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#die-filter-precision').addEventListener('change', (e) => { state.dPrecision = e.target.value; renderDiesView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#sort-dies').addEventListener('change', (e) => { state.dSort = e.target.value; renderDiesView(); });
  $('#die-only-shared').addEventListener('change', (e) => { state.dOnlyShared = e.target.checked; renderDiesView(); $('#clear-filters').hidden = !hasActiveFilters(); });

  // Mixed filters
  $('#mixed-filter-category').addEventListener('change', (e) => { state.mCategory = e.target.value; renderMixedView(); $('#clear-filters').hidden = !hasActiveFilters(); });
  $('#mixed-filter-vendor').addEventListener('change', (e) => { state.mVendor = e.target.value; renderMixedView(); $('#clear-filters').hidden = !hasActiveFilters(); });

  // Delegated click handler for sortable headers + opening products, dies, packages
  document.addEventListener('click', (e) => {
    const sortTh = e.target.closest('th.sortable[data-sort-table]');
    if (sortTh) {
      e.stopPropagation();
      toggleTableSort(sortTh.dataset.sortTable, sortTh.dataset.sortKey);
      return;
    }
    const dieBtn = e.target.closest('[data-open-die]');
    if (dieBtn) {
      e.stopPropagation();
      openDrawer('die', dieBtn.dataset.openDie);
      return;
    }
    const pkgBtn = e.target.closest('[data-open-package]');
    if (pkgBtn) {
      e.stopPropagation();
      openDrawer('package', pkgBtn.dataset.openPackage);
      return;
    }
    const prodBtn = e.target.closest('[data-open-product]');
    if (prodBtn) {
      e.stopPropagation();
      openDrawer('product', prodBtn.dataset.openProduct);
    }
  });

  $('#drawer-close').addEventListener('click', () => closeDrawer());
  $('#drawer-backdrop').addEventListener('click', () => closeDrawer());
  $('#drawer-back').addEventListener('click', () => drawerGoBack());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.drawerStack.length > 0) {
      closeDrawer();
    } else if (
      e.key === '/' &&
      document.activeElement !== $('#search-input') &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      $('#search-input').focus();
    }
  });

  window.addEventListener('hashchange', applyHashRoute);
}

async function init() {
  initTheme();
  bindEvents();

  try {
    const res = await fetch('./dist/database.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    DB = await res.json();
  } catch (err) {
    const banner = $('#load-error');
    banner.hidden = false;
    banner.textContent = `無法載入 ./dist/database.json（${err.message}）。請透過靜態伺服器（如 npm run dev 或 GitHub Pages）開啟本頁。`;
    return;
  }

  buildSearchCaches();
  populateSelectOptions();

  const s = DB.meta.stats;
  $('#header-meta').textContent = `2016–2026 消費級／工作站／伺服器 · ${s.product_count} 款型號 · ${s.die_count} 顆 Die（${s.dies_with_measured_lxw} 顆實測長寬）· ${s.multi_die_product_count} 款混用 · ${s.desktop_ihs_package_count} 種頂蓋`;
  $('#count-products').textContent = s.product_count;
  $('#count-dies').textContent = s.die_count;
  $('#count-mixed').textContent = s.multi_die_product_count;
  $('#count-ihs').textContent = s.desktop_ihs_package_count;

  renderActiveTab();
  applyHashRoute();
}

init();
