// Smoke tests usando apenas o test runner nativo do Node (sem novas dependências).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("package.json tem scripts de build e teste", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(typeof pkg.scripts.build, "string");
  assert.match(pkg.scripts.test, /node --test/);
});

test("página inicial monta as seções principais", () => {
  const index = read("src/pages/index.js");
  for (const section of ["SectionMain", "SectionAbout", "SectionProjects", "SectionExperiences", "SectionContact"]) {
    assert.ok(index.includes(section), `faltando ${section} em src/pages/index.js`);
  }
});

test("seção de projetos tem ao menos um projeto", () => {
  const projects = read("src/sections/section-projects.js");
  assert.ok(projects.includes("name:"));
  assert.ok(projects.includes("image:"));
});
