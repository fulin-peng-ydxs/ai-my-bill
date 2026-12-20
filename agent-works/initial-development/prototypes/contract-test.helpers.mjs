import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 归档页面随模块存放，交互脚本和原型检查保留原入口
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const prototypeDir = path.resolve(scriptDir, "../../development-process/initial-development/prototypes");
export const css = fs.readFileSync(path.join(prototypeDir, "prototype.css"), "utf8");
export const htmlFiles = fs.readdirSync(prototypeDir).filter((file) => file.endsWith(".html"));
export const readPrototype = (file) => {
  const directory = file === "prototype.js" ? scriptDir : prototypeDir;
  return fs.readFileSync(path.join(directory, file), "utf8");
};
