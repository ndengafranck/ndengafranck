import { writeFile } from "node:fs/promises";

/**
 * Builds public/images/language-charts.svg:
 *   1. Pie chart — share of your real code by language
 *   2. Skill level per language, graded from code volume + number of repos
 *
 * Usage:
 *   node scripts/update-language-charts.mjs          (live data from GitHub)
 *   node scripts/update-language-charts.mjs --demo   (sample data, for preview)
 */

const username = process.env.GITHUB_USERNAME || "ndengafranck";
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const demo = process.argv.includes("--demo");
const apiRoot = "https://api.github.com";

// ---- Settings you can edit -------------------------------------------------
const IGNORED_LANGUAGES = new Set(["Jupyter Notebook", "Dockerfile", "Makefile"]);
const MAX_SLICES = 6; // everything after this is grouped as "Other"
const MAX_LEVEL_ROWS = 7;
// Level score (0-100) = sqrt(KB of code) * 3 + repos * 4   (capped at 100)
const LEVELS = [
  { name: "Expert", min: 75, color: "#FFD479" },
  { name: "Advanced", min: 50, color: "#77E4D2" },
  { name: "Intermediate", min: 25, color: "#A9B8FF" },
  { name: "Beginner", min: 0, color: "#D4A8FF" },
];
const COLORS = {
  Python: "#3776AB", JavaScript: "#F7DF1E", TypeScript: "#3178C6", Java: "#E76F00",
  C: "#8A9BB0", "C++": "#F34B7D", HTML: "#E34F26", CSS: "#7C5CFF", Dart: "#00B4AB",
  PHP: "#8892BF", Shell: "#89E051", Go: "#00ADD8", Rust: "#DEA584", Kotlin: "#A97BFF",
  Other: "#64748B",
};
const FALLBACK_COLORS = ["#77E4D2", "#FFD479", "#A9B8FF", "#D4A8FF", "#FF9F9F", "#9AE6B4"];
// ----------------------------------------------------------------------------

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "ndengafranck-language-charts",
  "X-GitHub-Api-Version": "2022-11-28",
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

async function getJson(path) {
  const response = await fetch(`${apiRoot}${path}`, { headers });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`GitHub API returned ${response.status} for ${path}: ${detail}`);
  }
  return response.json();
}

async function getRepositories() {
  const repos = [];
  for (let page = 1; ; page += 1) {
    const batch = await getJson(
      `/users/${encodeURIComponent(username)}/repos?type=owner&per_page=100&page=${page}`,
    );
    repos.push(...batch);
    if (batch.length < 100) return repos;
  }
}

async function collectStats() {
  if (demo) {
    return {
      repoCount: 27,
      bytes: new Map([
        ["Python", 420000], ["JavaScript", 310000], ["TypeScript", 150000],
        ["HTML", 90000], ["CSS", 60000], ["Java", 40000], ["C", 20000], ["C++", 12000],
      ]),
      repoLanguages: new Map([
        ["Python", 9], ["JavaScript", 8], ["TypeScript", 4], ["HTML", 2], ["Java", 2], ["C", 1], ["C++", 1],
      ]),
    };
  }

  // Forks and archived repos are skipped so the charts only show code you wrote and maintain.
  const repos = (await getRepositories()).filter((repo) => !repo.fork && !repo.archived);
  const bytes = new Map();
  const repoLanguages = new Map();

  for (const repo of repos) {
    if (repo.language && !IGNORED_LANGUAGES.has(repo.language)) {
      repoLanguages.set(repo.language, (repoLanguages.get(repo.language) || 0) + 1);
    }
    const languages = await getJson(`/repos/${repo.full_name}/languages`);
    for (const [language, count] of Object.entries(languages)) {
      if (IGNORED_LANGUAGES.has(language)) continue;
      bytes.set(language, (bytes.get(language) || 0) + count);
    }
  }
  return { repoCount: repos.length, bytes, repoLanguages };
}

// ---- Helpers ---------------------------------------------------------------
const escapeXml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

const colorFor = (language, index) => COLORS[language] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];

function formatBytes(value) {
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(value / 1000))} KB`;
}

function topWithOther(map) {
  const sorted = [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const head = sorted.slice(0, MAX_SLICES);
  const rest = sorted.slice(MAX_SLICES).reduce((sum, [, v]) => sum + v, 0);
  if (rest > 0) head.push(["Other", rest]);
  return head;
}

function polar(cx, cy, r, angle) {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

function donutSlice(cx, cy, rOuter, rInner, start, end, color) {
  if (end - start >= Math.PI * 2 - 1e-6) {
    return `<circle cx="${cx}" cy="${cy}" r="${(rOuter + rInner) / 2}" stroke="${color}" stroke-width="${rOuter - rInner}" fill="none"/>`;
  }
  const [x1, y1] = polar(cx, cy, rOuter, start);
  const [x2, y2] = polar(cx, cy, rOuter, end);
  const [x3, y3] = polar(cx, cy, rInner, end);
  const [x4, y4] = polar(cx, cy, rInner, start);
  const large = end - start > Math.PI ? 1 : 0;
  return `<path d="M${x1.toFixed(2)} ${y1.toFixed(2)}A${rOuter} ${rOuter} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}L${x3.toFixed(2)} ${y3.toFixed(2)}A${rInner} ${rInner} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}Z" fill="${color}" stroke="#111E31" stroke-width="2"/>`;
}

function donutPanel({ x, title, entries, centerTop, centerBottom }) {
  const total = entries.reduce((sum, [, v]) => sum + v, 0) || 1;
  const cx = x + 150;
  const cy = 195;
  let angle = -Math.PI / 2;
  const slices = entries.map(([name, value], index) => {
    const sweep = (value / total) * Math.PI * 2;
    const svg = donutSlice(cx, cy, 72, 46, angle, angle + sweep, colorFor(name, index));
    angle += sweep;
    return svg;
  }).join("\n    ");

  const legend = entries.map(([name, value], index) => {
    const y = 304 + index * 20;
    const percent = ((value / total) * 100).toFixed(1);
    return `
    <circle cx="${x + 24}" cy="${y - 4}" r="5" fill="${colorFor(name, index)}"/>
    <text x="${x + 38}" y="${y}" fill="#E3EAF5" font-size="12">${escapeXml(name)}</text>
    <text x="${x + 276}" y="${y}" fill="#AAB8CD" font-size="12" text-anchor="end">${percent}%</text>`;
  }).join("");

  return `
  <rect x="${x}" y="90" width="300" height="362" rx="13" fill="#111E31" stroke="#7186A5" stroke-opacity=".22"/>
  <text x="${x + 20}" y="120" fill="#F1F5F9" font-size="12" font-weight="700" letter-spacing=".8">${escapeXml(title)}</text>
  <g>
    ${slices}
  </g>
  <text x="${cx}" y="${cy - 2}" fill="#F1F5F9" font-size="17" font-weight="700" text-anchor="middle">${escapeXml(centerTop)}</text>
  <text x="${cx}" y="${cy + 15}" fill="#91A2BA" font-size="10" text-anchor="middle">${escapeXml(centerBottom)}</text>
  ${legend}`;
}

function gradeLanguage(kb, repos) {
  const score = Math.min(100, Math.round(Math.sqrt(kb) * 3 + repos * 4));
  const level = LEVELS.find((item) => score >= item.min);
  return { score, level };
}

function levelPanel({ x, w, bytes, repoLanguages }) {
  const rows = [...bytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_LEVEL_ROWS)
    .map(([language, count], index) => {
      const graded = gradeLanguage(count / 1000, repoLanguages.get(language) || 1);
      const y = 158 + index * 41;
      const width = Math.max(6, Math.round((graded.score / 100) * (w - 40)));
      return `
    <text x="${x + 20}" y="${y}" fill="#E3EAF5" font-size="12" font-weight="600">${escapeXml(language)}</text>
    <text x="${x + w - 20}" y="${y}" fill="${graded.level.color}" font-size="11" font-weight="700" text-anchor="end">${graded.level.name.toUpperCase()} · ${graded.score}</text>
    <rect x="${x + 20}" y="${y + 9}" width="${w - 40}" height="6" rx="3" fill="#26354B"/>
    <rect x="${x + 20}" y="${y + 9}" width="${width}" height="6" rx="3" fill="${colorFor(language, index)}"/>`;
    }).join("");

  return `
  <rect x="${x}" y="90" width="${w}" height="362" rx="13" fill="#111E31" stroke="#7186A5" stroke-opacity=".22"/>
  <text x="${x + 20}" y="120" fill="#F1F5F9" font-size="12" font-weight="700" letter-spacing=".8">MY LEVEL PER LANGUAGE</text>
  ${rows}`;
}

function createSvg({ repoCount, bytes, repoLanguages }) {
  const generatedAt = new Date().toISOString().slice(0, 10);
  const totalBytes = [...bytes.values()].reduce((sum, v) => sum + v, 0);
  const codeShare = topWithOther(bytes);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="504" viewBox="0 0 1000 504" fill="none" font-family="'Segoe UI', Arial, sans-serif" role="img" aria-labelledby="title description">
  <title id="title">Language charts for @${escapeXml(username)}</title>
  <desc id="description">Pie chart of code by language and estimated skill level per language, based on ${repoCount} public repositories. Updated ${generatedAt}.</desc>
  <defs>
    <linearGradient id="background" x1="20" y1="0" x2="980" y2="504" gradientUnits="userSpaceOnUse">
      <stop stop-color="#101A2D"/>
      <stop offset="1" stop-color="#08111F"/>
    </linearGradient>
  </defs>
  <rect width="1000" height="504" rx="22" fill="url(#background)"/>
  <text x="38" y="43" fill="#77E4D2" font-size="11" font-weight="700" letter-spacing="2">MY SKILLS</text>
  <text x="38" y="68" fill="#C5D1E2" font-size="13">@${escapeXml(username)} · Calculated from my real public code</text>
  <text x="961" y="43" fill="#91A2BA" font-size="11" text-anchor="end">UPDATED ${generatedAt} UTC${demo ? " · SAMPLE DATA" : ""}</text>
  ${donutPanel({ x: 36, title: "MY CODE BY LANGUAGE", entries: codeShare, centerTop: formatBytes(totalBytes), centerBottom: "of code" })}
  ${levelPanel({ x: 350, w: 614, bytes, repoLanguages })}
  <path d="M36 468H964" stroke="#7186A5" stroke-opacity=".24"/>
  <text x="38" y="488" fill="#91A2BA" font-size="10">LEVEL = ESTIMATE FROM CODE VOLUME + NUMBER OF REPOSITORIES (NOT AN EXAM) · FORKS AND ARCHIVED REPOS EXCLUDED</text>
</svg>`;
}

async function main() {
  const stats = await collectStats();
  if (stats.bytes.size === 0) throw new Error("No language data found; refusing to publish an empty chart.");
  const target = new URL("../public/images/language-charts.svg", import.meta.url);
  await writeFile(target, `${createSvg(stats)}\n`, "utf8");
  console.log(`Language charts updated from ${stats.repoCount} repositories${demo ? " (sample data)" : ""}.`);
}

main().catch((error) => {
  console.error(`Language chart update failed: ${error.message}`);
  process.exitCode = 1;
});
