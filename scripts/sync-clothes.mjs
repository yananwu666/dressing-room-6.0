#!/usr/bin/env node
/**
 * 扫描 assets/clothes/{tops,pants,dresses,others} 下所有 .png，
 * 生成分类 manifest.json 与总表 inventory.json。
 * 用法：node scripts/sync-clothes.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..", "assets", "clothes");
const categories = ["tops", "pants", "dresses", "others"];

const inventory = {
  generatedAt: Date.now(),
};

for (const cat of categories) {
  const dir = path.join(root, cat);
  if (!fs.existsSync(dir)) {
    console.warn(`[sync-clothes] 跳过（目录不存在）: ${dir}`);
    inventory[cat] = [];
    continue;
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort((a, b) => a.localeCompare(b, "en"));
  inventory[cat] = files;
  const manifestPath = path.join(dir, "manifest.json");
  fs.writeFileSync(manifestPath, `${JSON.stringify(files, null, 2)}\n`, "utf8");
  console.log(`[sync-clothes] ${cat}: ${files.length} 个 PNG`);
}

const invPath = path.join(root, "inventory.json");
fs.writeFileSync(invPath, `${JSON.stringify(inventory, null, 2)}\n`, "utf8");
console.log(`[sync-clothes] 已写入 ${path.relative(process.cwd(), invPath)}`);
