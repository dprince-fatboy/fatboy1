// Builds two self-contained pages: dist/app.html (served by the Worker) and
// dist/preview.html (made-up league, no server).
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const font = async (pkg, family) => {
  const data = await readFile(`node_modules/@fontsource-variable/${pkg}/files/${pkg}-latin-wght-normal.woff2`, "base64");
  return `@font-face{font-family:"${family}";font-weight:1 1000;font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
};
const css = [
  await font("sofia-sans", "Sofia Sans Variable"),
  await font("sofia-sans-extra-condensed", "Sofia Sans Extra Condensed Variable"),
  await readFile("web/style.css", "utf8"),
].join("\n");
const html = await readFile("web/index.html", "utf8");

const head = {
  live: `<meta name="robots" content="noindex, nofollow">`,
  preview: `<meta name="claude:search" content="A phone page showing which players in an online college football dynasty have played this week, who needs to ready up, and who is ready. People mark games as played, copy a group-chat reminder, and set the advance time. A League tab has standings, next matchups and head-to-head records, and a Recruiting tab has class rankings and commitment news. A Stats tab has the Heisman Watch, players of the week and season leaders. Tapping a score opens its box score. Football-leather header with laces that fill in; uses a made-up league. Also: league tracker, week tracker.">`,
};

await mkdir("dist", { recursive: true });
for (const [entry, out] of [["live", "app"], ["preview", "preview"]]) {
  const js = await build({ entryPoints: [`web/${entry}.ts`], bundle: true, write: false, format: "esm", target: "es2022", charset: "utf8" });
  const code = js.outputFiles[0].text.replaceAll("</script", "<\\/script");
  // Replacement functions, so "$" in the code isn't treated as a pattern.
  await writeFile(`dist/${out}.html`, html
    .replace("<!--HEAD-->", () => head[entry])
    .replace("/*CSS*/", () => css)
    .replace("/*JS*/", () => code));
}
console.log("Built dist/app.html and dist/preview.html");
