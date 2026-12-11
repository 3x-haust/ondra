import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const axolotl = process.env.AXOLOTL_DIR ?? join(homedir(), "Personal", "axolotl");
const { chromium } = createRequire(join(axolotl, "package.json"))("playwright-core");
const app = process.env.ONDRA_URL ?? "http://localhost:1420";
const work = mkdtempSync(join(tmpdir(), "ondra-site-"));
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});

const webp = (src, out, width) => execFileSync("cwebp", ["-quiet", "-q", "86", ...(width ? ["-resize", String(width), "0"] : []), src, "-o", out]);

async function shoot(scheme, locale, size, out) {
  const page = await browser.newPage({ viewport: size, colorScheme: scheme, locale, deviceScaleFactor: 2 });
  await page.goto(`${app}/?fixture`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  await page.getByText(locale.startsWith("ko") ? "캔버스" : "Canvas", { exact: true }).first().click();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: out });
  await page.close();
}

for (const scheme of ["light", "dark"]) {
  const card = join(work, `card-${scheme}.png`);
  await shoot(scheme, "ko-KR", { width: 1080, height: 700 }, card);
  webp(card, join(site, "public", `card-${scheme}.webp`));
  for (const lang of ["ko", "en"]) {
    const shot = join(work, `app-${scheme}-${lang}.png`);
    await shoot(scheme, lang === "ko" ? "ko-KR" : "en-US", { width: 1440, height: 900 }, shot);
    webp(shot, join(site, "src", "assets", `app-${scheme}-${lang}.webp`), 1800);
  }
}

const icon = readFileSync(join(site, "public", "icon.svg"), "utf8");
for (const [size, name] of [[32, "icon-32.png"], [180, "icon-180.png"]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${icon}`);
  await page.screenshot({ path: join(site, "public", name), omitBackground: true });
  await page.close();
}

const copy = {
  ko: ["에이전트 탭은<br>이제 닫아도 돼요.", "채팅 하나로 말하면 나눠서 동시에 하고, 내가 정할 것만 물어봐요.", "home.png"],
  en: ["Stop babysitting<br>your agents.", "Say it once in one chat. It splits the work, runs it side by side, and only asks when it's your call.", "home-en.png"],
};
const mark = readFileSync(join(site, "..", "brand", "logo", "ondra-mark.svg"), "utf8");
const word = readFileSync(join(site, "..", "brand", "logo", "ondra-wordmark.svg"), "utf8");
for (const [lang, [headline, sub, file]] of Object.entries(copy)) {
  const shotData = readFileSync(join(work, `app-light-${lang}.png`)).toString("base64");
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await og.setContent(`<!doctype html><html><head><style>
    *{box-sizing:border-box;margin:0}
    body{width:1200px;height:630px;overflow:hidden;font-family:-apple-system,"SF Pro Display","Apple SD Gothic Neo",sans-serif;color:#16171b;
      background:radial-gradient(70% 90% at 100% 0%,#d8e4fb 0%,transparent 62%),radial-gradient(60% 80% at 0% 100%,#dcefff 0%,transparent 60%),#f3f4f6}
    .copy{position:absolute;left:72px;top:84px;width:520px}
    .brand{display:flex;align-items:center;gap:14px;font-size:34px;font-weight:700;letter-spacing:-0.03em}
    .brand svg:first-child{width:46px;height:46px}
    .brand svg:last-child{height:34px;width:auto;margin-top:6px}
    h1{margin-top:56px;font-size:62px;line-height:1.2;letter-spacing:-0.035em;font-weight:700}
    p{margin-top:22px;font-size:25px;line-height:1.5;color:#5d6169;letter-spacing:-0.01em}
    img{position:absolute;left:620px;top:96px;width:760px;border-radius:18px;box-shadow:0 0 0 1px rgb(0 0 0 / .08),0 40px 80px -30px rgb(20 30 70 / .45)}
  </style></head><body>
    <div class="copy"><div class="brand">${mark}${word}</div><h1>${headline}</h1><p>${sub}</p></div>
    <img src="data:image/png;base64,${shotData}">
  </body></html>`);
  await og.waitForTimeout(300);
  await og.screenshot({ path: join(site, "public", "og", file) });
  await og.close();
}

await browser.close();
rmSync(work, { recursive: true, force: true });
console.log("site images written");
