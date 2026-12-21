import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const prototypeDir = path.dirname(fileURLToPath(import.meta.url));
export const readPrototype = (file) => fs.readFileSync(path.join(prototypeDir, file), "utf8");
export const css = readPrototype("prototype.css");
export const htmlFiles = fs.readdirSync(prototypeDir).filter((file) => file.endsWith(".html"));
