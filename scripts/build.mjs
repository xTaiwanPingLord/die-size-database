#!/usr/bin/env node
/**
 * Silicon Die & Desktop IHS Database Validator and Static Bundle Builder.
 * Zero external dependencies — runs directly on Node.js 18+.
 *
 * Usage:
 *   node scripts/build.mjs                  # Validate & compile dist/database.json + dist/summary.json
 *   node scripts/build.mjs --validate-only  # Validate source JSON files without writing dist/
 *   node scripts/build.mjs --stats          # Validate, build, and print detailed dataset statistics
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const args = new Set(process.argv.slice(2));
const VALIDATE_ONLY = args.has('--validate-only');
const SHOW_STATS = args.has('--stats');

const errors = [];
const warnings = [];

function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    errors.push(`Failed to parse JSON ${path.relative(ROOT_DIR, filePath)}: ${err.message}`);
    return null;
  }
}

function listJsonFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => path.join(dirPath, f));
}

// 1. Load Packages
const packagesFile = path.join(SRC_DIR, 'packages.json');
const packagesDoc = readJson(packagesFile);
const packagesMap = new Map();

if (packagesDoc && Array.isArray(packagesDoc.packages)) {
  for (const pkg of packagesDoc.packages) {
    if (!pkg.id) {
      errors.push('Package entry missing "id" in src/packages.json');
      continue;
    }
    if (packagesMap.has(pkg.id)) {
      errors.push(`Duplicate package id: "${pkg.id}"`);
      continue;
    }
    if (pkg.has_ihs) {
      if (!pkg.ihs || !(pkg.ihs.outer_length_mm > 0) || !(pkg.ihs.outer_width_mm > 0)) {
        errors.push(`Package "${pkg.id}" has has_ihs=true but missing valid ihs outer dimensions.`);
      }
    }
    packagesMap.set(pkg.id, pkg);
  }
} else {
  errors.push('src/packages.json missing "packages" array.');
}

// 2. Load Dies
const diesMap = new Map();
for (const file of listJsonFiles(path.join(SRC_DIR, 'dies'))) {
  const rel = path.relative(ROOT_DIR, file);
  const doc = readJson(file);
  if (!doc || !Array.isArray(doc.dies)) {
    errors.push(`${rel} missing "dies" array.`);
    continue;
  }
  for (const die of doc.dies) {
    if (!die.id) {
      errors.push(`Die entry missing "id" in ${rel}`);
      continue;
    }
    if (diesMap.has(die.id)) {
      errors.push(`Duplicate die id "${die.id}" in ${rel}`);
      continue;
    }

    const d = die.dimensions;
    if (!d) {
      errors.push(`Die "${die.id}" missing dimensions object.`);
    } else {
      const hasL = d.length_mm !== null && d.length_mm !== undefined;
      const hasW = d.width_mm !== null && d.width_mm !== undefined;
      if (hasL !== hasW) {
        errors.push(`Die "${die.id}" must specify BOTH length_mm and width_mm, or neither.`);
      }
      if (hasL && hasW) {
        if (d.length_mm < d.width_mm) {
          errors.push(
            `Die "${die.id}" violates orientation convention (length_mm=${d.length_mm} < width_mm=${d.width_mm}).`
          );
        }
        if (d.precision === 'area_only') {
          errors.push(`Die "${die.id}" has L×W dimensions but precision is set to "area_only".`);
        }
        const computedArea = d.length_mm * d.width_mm;
        const referenceArea = d.measured_area_mm2 ?? d.area_mm2;
        if (referenceArea) {
          const diffPct = (Math.abs(computedArea - referenceArea) / referenceArea) * 100;
          if (diffPct > 20) {
            errors.push(
              `Die "${die.id}" L×W (${computedArea.toFixed(1)} mm²) deviates ${diffPct.toFixed(1)}% from reference area (${referenceArea} mm²).`
            );
          } else if (diffPct > 8) {
            warnings.push(
              `Die "${die.id}" L×W (${computedArea.toFixed(1)} mm²) differs ${diffPct.toFixed(1)}% from reference area (${referenceArea} mm²).`
            );
          }
        }
      }
    }

    diesMap.set(die.id, { ...die, _source_file: rel.replace(/\\/g, '/') });
  }
}

// 3. Load Products & Build Bidirectional Indexes
const productsMap = new Map();
const productsByDie = new Map();
const productsBySignature = new Map();
for (const dieId of diesMap.keys()) {
  productsByDie.set(dieId, []);
}

function computeDieSignature(diesArray) {
  const counts = new Map();
  for (const d of diesArray) {
    counts.set(d.die_id, (counts.get(d.die_id) ?? 0) + d.count);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, cnt]) => `${id}x${cnt}`)
    .join('+');
}

const multiDieProducts = [];

for (const file of listJsonFiles(path.join(SRC_DIR, 'products'))) {
  const rel = path.relative(ROOT_DIR, file);
  const doc = readJson(file);
  if (!doc || !Array.isArray(doc.products)) {
    errors.push(`${rel} missing "products" array.`);
    continue;
  }

  for (const product of doc.products) {
    if (!product.id) {
      errors.push(`Product entry missing "id" in ${rel}`);
      continue;
    }
    if (productsMap.has(product.id)) {
      errors.push(`Duplicate product id "${product.id}" in ${rel}`);
      continue;
    }

    // Validate package_id foreign key & desktop CPU IHS rule
    const pkg = packagesMap.get(product.package_id);
    if (!pkg) {
      errors.push(`Product "${product.id}" references unknown package_id "${product.package_id}".`);
    } else if (
      ((product.platform === 'desktop' && (product.category === 'cpu' || product.category === 'apu')) ||
        (['workstation', 'server'].includes(product.platform) && product.category === 'cpu')) &&
      !pkg.has_ihs
    ) {
      errors.push(
        `Socketed CPU/APU "${product.id}" (${product.platform}) links to package "${product.package_id}" which has has_ihs=false.`
      );
    }

    if (!Array.isArray(product.die_configs) || product.die_configs.length === 0) {
      errors.push(`Product "${product.id}" must have at least one die_config.`);
      continue;
    }

    const isMixedDie = product.die_configs.length > 1;
    const seenVariantIds = new Set();

    for (const cfg of product.die_configs) {
      if (seenVariantIds.has(cfg.variant_id)) {
        errors.push(`Product "${product.id}" has duplicate variant_id "${cfg.variant_id}".`);
      }
      seenVariantIds.add(cfg.variant_id);

      if (!Array.isArray(cfg.dies) || cfg.dies.length === 0) {
        errors.push(`Product "${product.id}" variant "${cfg.variant_id}" has no dies.`);
        continue;
      }

      if (cfg.assembly_dimensions) {
        const ad = cfg.assembly_dimensions;
        const hasL = ad.length_mm !== null && ad.length_mm !== undefined;
        const hasW = ad.width_mm !== null && ad.width_mm !== undefined;
        if (hasL !== hasW) {
          errors.push(
            `Product "${product.id}" (${cfg.variant_id}) assembly_dimensions must specify BOTH length_mm and width_mm, or neither.`
          );
        } else if (hasL && hasW && ad.length_mm < ad.width_mm) {
          errors.push(
            `Product "${product.id}" (${cfg.variant_id}) assembly_dimensions violates orientation convention (${ad.length_mm} < ${ad.width_mm}).`
          );
        }
      }

      for (const dieRef of cfg.dies) {
        if (!diesMap.has(dieRef.die_id)) {
          errors.push(
            `Product "${product.id}" (${cfg.variant_id}) references unknown die_id "${dieRef.die_id}".`
          );
          continue;
        }
        productsByDie.get(dieRef.die_id).push({
          product_id: product.id,
          product_name: product.name,
          vendor: product.vendor,
          category: product.category,
          platform: product.platform,
          release_year: product.release_year,
          variant_id: cfg.variant_id,
          variant_label: cfg.label,
          status: cfg.status,
          count: dieRef.count,
          active_note: dieRef.active_note ?? null,
          is_mixed_die_product: isMixedDie
        });
      }

      const signature = computeDieSignature(cfg.dies);
      cfg.die_signature = signature;
      if (!productsBySignature.has(signature)) {
        productsBySignature.set(signature, {
          signature,
          dies: cfg.dies
            .map((d) => ({
              die_id: d.die_id,
              codename: diesMap.get(d.die_id)?.codename ?? d.die_id,
              count: d.count
            }))
            .sort((a, b) => a.die_id.localeCompare(b.die_id)),
          products: []
        });
      }
      productsBySignature.get(signature).products.push({
        product_id: product.id,
        product_name: product.name,
        vendor: product.vendor,
        category: product.category,
        platform: product.platform,
        release_year: product.release_year,
        variant_id: cfg.variant_id,
        variant_label: cfg.label,
        status: cfg.status,
        is_mixed_die_product: isMixedDie
      });
    }

    if (isMixedDie) {
      multiDieProducts.push({
        product_id: product.id,
        product_name: product.name,
        vendor: product.vendor,
        category: product.category,
        platform: product.platform,
        variants: product.die_configs.map((cfg) => ({
          variant_id: cfg.variant_id,
          label: cfg.label,
          status: cfg.status,
          die_signature: cfg.die_signature,
          die_ids: cfg.dies.map((d) => d.die_id),
          identifiers: cfg.identifiers ?? null
        }))
      });
    }

    productsMap.set(product.id, { ...product, _source_file: rel.replace(/\\/g, '/') });
  }
}

// Check for orphan dies (defined in src/dies/ but never used in any product)
for (const [dieId, list] of productsByDie.entries()) {
  if (list.length === 0) {
    warnings.push(`Orphan die "${dieId}" is not referenced by any product.`);
  }
}

// Print validation results
if (warnings.length > 0) {
  console.warn(`⚠️  Warnings (${warnings.length}):`);
  for (const w of warnings) console.warn(`   - ${w}`);
}

if (errors.length > 0) {
  console.error(`❌ Validation failed with ${errors.length} error(s):`);
  for (const e of errors) console.error(`   - ${e}`);
  process.exit(1);
}

console.log('✅ Validation passed with 0 errors.');

// 4. Compute Shared Dies & Statistics
const sharedDies = [];
const productsByDieObj = {};
for (const [dieId, list] of productsByDie.entries()) {
  productsByDieObj[dieId] = list;
  const uniqueProductIds = [...new Set(list.map((item) => item.product_id))];
  if (uniqueProductIds.length >= 2) {
    const die = diesMap.get(dieId);
    sharedDies.push({
      die_id: dieId,
      codename: die.codename,
      stepping: die.stepping,
      vendor: die.vendor,
      category: die.category,
      product_count: uniqueProductIds.length,
      product_ids: uniqueProductIds
    });
  }
}
sharedDies.sort((a, b) => b.product_count - a.product_count || a.die_id.localeCompare(b.die_id));

const productsBySignatureObj = {};
const sharedSignatures = [];
for (const [sig, entry] of productsBySignature.entries()) {
  productsBySignatureObj[sig] = entry;
  const uniqueIds = [...new Set(entry.products.map((p) => p.product_id))];
  if (uniqueIds.length >= 2) {
    sharedSignatures.push({
      signature: sig,
      dies: entry.dies,
      product_count: uniqueIds.length,
      product_ids: uniqueIds
    });
  }
}
sharedSignatures.sort(
  (a, b) => b.product_count - a.product_count || a.signature.localeCompare(b.signature)
);

const diesList = [...diesMap.values()].map(({ _source_file, ...rest }) => rest);
const productsList = [...productsMap.values()].map(({ _source_file, ...rest }) => rest);
const packagesList = [...packagesMap.values()];

const vendorCounts = {};
const categoryCounts = {};
const platformCounts = {};
for (const p of productsList) {
  vendorCounts[p.vendor] = (vendorCounts[p.vendor] ?? 0) + 1;
  categoryCounts[p.category] = (categoryCounts[p.category] ?? 0) + 1;
  platformCounts[p.platform] = (platformCounts[p.platform] ?? 0) + 1;
}

const stats = {
  package_count: packagesList.length,
  desktop_ihs_package_count: packagesList.filter((p) => p.has_ihs).length,
  die_count: diesList.length,
  dies_with_measured_lxw: diesList.filter(
    (d) => d.dimensions.length_mm !== null && d.dimensions.width_mm !== null
  ).length,
  dies_area_only: diesList.filter((d) => d.dimensions.precision === 'area_only').length,
  product_count: productsList.length,
  desktop_cpu_with_ihs_count: productsList.filter((p) => packagesMap.get(p.package_id)?.has_ihs).length,
  multi_die_product_count: multiDieProducts.length,
  shared_die_count: sharedDies.length,
  die_signature_count: productsBySignature.size,
  shared_signature_count: sharedSignatures.length,
  by_vendor: vendorCounts,
  by_category: categoryCounts,
  by_platform: platformCounts
};

if (SHOW_STATS || !VALIDATE_ONLY) {
  console.log('\n📊 Dataset Summary:');
  console.log(`   Packages / Sockets : ${stats.package_count} (Desktop IHS: ${stats.desktop_ihs_package_count})`);
  console.log(
    `   Silicon Dies       : ${stats.die_count} (Verified L×W: ${stats.dies_with_measured_lxw}, Area-only: ${stats.dies_area_only})`
  );
  console.log(
    `   Retail Products    : ${stats.product_count} (${Object.entries(categoryCounts).map(([k, v]) => `${k.toUpperCase()}: ${v}`).join(', ')})`
  );
  console.log(
    `   Platforms          : ${Object.entries(platformCounts).map(([k, v]) => `${k}: ${v}`).join(', ')}`
  );
  console.log(`   Desktop IHS Linked : ${stats.desktop_cpu_with_ihs_count} products`);
  console.log(`   Shared Dies (2+)   : ${stats.shared_die_count} individual dies shared across SKUs`);
  console.log(`   Shared Signatures  : ${stats.shared_signature_count} exact die layouts shared across SKUs`);
  console.log(`   Mixed-Die SKUs     : ${stats.multi_die_product_count} products use multiple different dies`);
}

if (SHOW_STATS) {
  console.log('\n🔀 Mixed-Die Products (同一型號使用不同 Die):');
  for (const item of multiDieProducts) {
    const diesText = item.variants.map((v) => `${v.label} [${v.die_signature}]`).join('  vs  ');
    console.log(`   - ${item.product_name}: ${diesText}`);
  }
  console.log('\n🧩 Top Shared Dies (一 Die 多型號 Top 10):');
  for (const d of sharedDies.slice(0, 10)) {
    const label = d.stepping ? `${d.codename} (${d.stepping})` : d.codename;
    console.log(`   - ${d.vendor} ${label} -> ${d.product_count} products`);
  }
}

if (VALIDATE_ONLY) {
  process.exit(0);
}

// 5. Write Static Deployment Bundles for GitHub Pages
fs.mkdirSync(DIST_DIR, { recursive: true });

const packagesById = Object.fromEntries(packagesList.map((p) => [p.id, p]));
const diesById = Object.fromEntries(diesList.map((d) => [d.id, d]));
const productsById = Object.fromEntries(productsList.map((p) => [p.id, p]));

const builtAt = new Date().toISOString();

const fullDatabase = {
  meta: {
    schema_version: '1.0.0',
    built_at: builtAt,
    stats
  },
  packages: packagesById,
  dies: diesById,
  products: productsById,
  indexes: {
    products_by_die: productsByDieObj,
    products_by_signature: productsBySignatureObj,
    multi_die_products: multiDieProducts,
    shared_dies: sharedDies,
    shared_signatures: sharedSignatures,
    desktop_ihs_packages: packagesList.filter((p) => p.has_ihs).map((p) => p.id)
  }
};

const summaryBundle = {
  meta: {
    schema_version: '1.0.0',
    built_at: builtAt,
    stats
  },
  products_index: productsList.map((p) => ({
    id: p.id,
    name: p.name,
    aliases: p.aliases ?? [],
    vendor: p.vendor,
    category: p.category,
    platform: p.platform,
    series: p.series,
    release_year: p.release_year,
    package_id: p.package_id,
    has_ihs: packagesMap.get(p.package_id)?.has_ihs ?? false,
    is_mixed_die: p.die_configs.length > 1,
    die_ids: [...new Set(p.die_configs.flatMap((c) => c.dies.map((d) => d.die_id)))],
    die_signatures: [...new Set(p.die_configs.map((c) => c.die_signature))]
  })),
  dies_index: diesList.map((d) => ({
    id: d.id,
    vendor: d.vendor,
    category: d.category,
    codename: d.codename,
    stepping: d.stepping,
    architecture: d.architecture,
    role: d.role,
    area_mm2: d.dimensions.area_mm2,
    length_mm: d.dimensions.length_mm,
    width_mm: d.dimensions.width_mm,
    precision: d.dimensions.precision,
    product_count: [...new Set((productsByDieObj[d.id] ?? []).map((x) => x.product_id))].length
  }))
};

const dbPath = path.join(DIST_DIR, 'database.json');
const summaryPath = path.join(DIST_DIR, 'summary.json');

fs.writeFileSync(dbPath, JSON.stringify(fullDatabase, null, 2) + '\n', 'utf8');
fs.writeFileSync(summaryPath, JSON.stringify(summaryBundle, null, 2) + '\n', 'utf8');

console.log(
  `\n📦 Built static bundles:\n   - dist/database.json (${(fs.statSync(dbPath).size / 1024).toFixed(1)} KB)\n   - dist/summary.json (${(fs.statSync(summaryPath).size / 1024).toFixed(1)} KB)`
);
