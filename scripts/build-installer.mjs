// Test installer'ı her çalıştırmada patch versiyonunu artırır (package.json,
// tauri.conf.json, Cargo.toml senkron kalır), release exe'yi derler ve
// Inno Setup ile output/GameVolt-Setup-<versiyon>.exe üretir — böylece her
// installer öncekinin üzerine yazmadan ayrı bir dosya olarak birikir.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packageJsonPath = path.join(root, "package.json");
const tauriConfPath = path.join(root, "src-tauri", "tauri.conf.json");
const cargoTomlPath = path.join(root, "src-tauri", "Cargo.toml");
const isccPath = "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe";

function bumpPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) throw new Error(`Beklenmeyen versiyon formatı: ${version}`);
  const [, major, minor, patch] = match;
  return `${major}.${minor}.${Number(patch) + 1}`;
}

const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
const newVersion = bumpPatch(packageJson.version);

packageJson.version = newVersion;
writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);

const tauriConf = JSON.parse(readFileSync(tauriConfPath, "utf8"));
tauriConf.version = newVersion;
writeFileSync(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`);

const cargoToml = readFileSync(cargoTomlPath, "utf8");
const updatedCargoToml = cargoToml.replace(/^version = "[^"]+"/m, `version = "${newVersion}"`);
writeFileSync(cargoTomlPath, updatedCargoToml);

console.log(`Versiyon: ${packageJson.version} -> ${newVersion}`);

execFileSync("npm", ["run", "tauri", "build", "--", "--no-bundle"], {
  cwd: root,
  stdio: "inherit",
  shell: true,
});

execFileSync(isccPath, [`/DMyAppVersion=${newVersion}`, "setup.iss"], {
  cwd: path.join(root, "installer"),
  stdio: "inherit",
});

console.log(`\nInstaller hazır: installer/output/GameVolt-Setup-${newVersion}.exe`);
