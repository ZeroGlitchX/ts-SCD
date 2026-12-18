import { copyFile, link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { build, transform } from "esbuild";

// Minify the same bundle that index.html uses for the development preview.
const options = { target: "es2022", legalComments: "inline" };
const expansion = process.argv.includes("--expansion");
const [template, image, fontLicense, hashLicense, preview, css] = await Promise.all([
    readFile("index.html", "utf8"),
    readFile("assets/standby.webp"),
    readFile("assets/press-start-2p-LICENSE.txt", "utf8"),
    readFile("node_modules/fast-sha256/LICENSE", "utf8"),
    expansion ? build({
        ...options, entryPoints: ["scripts/expansion-browser.js"], bundle: true,
        format: "iife", write: false
    }).then(result => result.outputFiles[0].text) : readFile("dist/app.js", "utf8"),
    build({
        ...options, entryPoints: ["styles.css"], bundle: true, minify: true,
        loader: { ".woff2": "dataurl", ".webp": "dataurl" }, write: false
    })
]);
const app = await transform(preview, { ...options, minify: true });
const styles = css.outputFiles[0].text;

// The inline module runs after the document is parsed, like the deferred preview script.
let html = template;
for (const [entry, replacement] of [
    [/<link rel="stylesheet" href="styles\.css">/, `<style>/*\n${fontLicense.trim()}\n\nfast-sha256\n${hashLicense.trim()}\n*/\n${styles}</style>`],
    [/src="assets\/standby\.webp"/, `src="data:image/webp;base64,${image.toString("base64")}"`],
    [/<script defer src="dist\/app\.js"[^\n]*?<\/script>/, `<script type="module">${app.code}</script>`]
]) {
    if (!entry.test(html)) throw new Error("Missing entry in index.html: " + entry);
    html = html.replace(entry, () => replacement);
}
if (/<(?:script|link|img)\b[^>]*\b(?:src|href)="(?!data:)/i.test(html)
    || /(?:^|[:\s,])url\((?!["']?data:)/i.test(styles)) {
    throw new Error("Standalone page references an external asset");
}

if (expansion) {
    // Keep the local hardware diagnostic separate from both playable pages.
    const { checkExpansion } = await import("../dist/cd/probe.js");
    console.table(checkExpansion());
    await writeFile("dist/expansion.html", html);
    console.log("Built dist/expansion.html");
} else {
    // Both paths are portable files, sharing storage where the filesystem allows it.
    const standalone = "dist/ts-SCD.html";
    const index = "dist/app/index.html";
    await mkdir("dist/app", { recursive: true });
    await writeFile(standalone, html);
    await rm(index, { force: true });
    try {
        await link(standalone, index);
    } catch (error) {
        if (!["EXDEV", "EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(error.code)) throw error;
        await copyFile(standalone, index);
    }
    console.log(`Built ${standalone} (${Buffer.byteLength(html)} bytes)`);
}
