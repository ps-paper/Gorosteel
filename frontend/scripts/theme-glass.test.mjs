import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 12/11 회귀 시험: 다크 글래스 테마(theme-glass.css)는 흰 글자를 쓰므로,
// 페이지 바탕에 밝은 배경을 까는 규칙이 남아 있으면 제목·안내 글자가 보이지 않는다(/rig 화면 BUG-17).
const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const glass = read("theme-glass.css");
const rig = read("rig.css");

function backgroundOf(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g");
  let value;
  for (const match of css.matchAll(rule)) {
    const decl = /background(?:-color)?\s*:\s*([^;]+);?/.exec(match[2]);
    if (decl) value = decl[1].trim();
  }
  return value;
}

test("rig page background from rig.css is overridden by the dark glass theme", () => {
  assert.equal(backgroundOf(rig, ".dashboard-rig"), "#f5f7fb", "rig.css의 기존 밝은 배경 규칙 확인");
  assert.equal(backgroundOf(glass, ".dashboard-rig"), "transparent");
});

test("dark glass theme keeps light text on a dark page background", () => {
  assert.match(glass, /:root\s*\{[^}]*color-scheme:\s*dark/);
  assert.match(glass, /--ink:\s*#eef3f7/);
});
