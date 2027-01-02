import type { Browser } from "@playwright/test";
import type { Content } from "./content.ts";

// What people of the demo Space have made and show each other: as files, and on their screens in a call.

/** A picture of a website, drawn by the browser, as a designer would share it. */
export async function websitePicture(browser: Browser, content: Content): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 675 } });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><style>
    body { margin: 0; font: 22px/1.5 system-ui, sans-serif; color: #18323a;
      background: linear-gradient(160deg, #d9f3ec, #fdf3d7 60%, #ffd9c7); height: 100vh; }
    nav { display: flex; justify-content: space-between; padding: 36px 64px; font-weight: 600; }
    nav span { opacity: .7; margin-left: 36px; font-weight: 400; }
    h1 { font-size: 76px; line-height: 1.1; margin: 90px 64px 24px; max-width: 15ch; letter-spacing: -0.02em; }
    p { margin: 0 64px; max-width: 36ch; font-size: 26px; }
  </style><nav><div>◭ ${content.space}</div><div><span>Portfolio</span><span>Team</span><span>Blog</span></div></nav>
  <h1>${content.website.pictureTitle}</h1><p>${content.website.pictureText}</p>`);
  const picture = await page.screenshot();
  await context.close();
  return picture;
}

/** The colors of a campaign side by side, as a file among others. */
export async function colorsPicture(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width: 800, height: 450 } });
  const page = await context.newPage();
  await page.setContent(
    `<style>body { margin: 0; height: 100vh; display: flex } i { flex: 1 }</style>${[
      "#f7b267",
      "#f4845f",
      "#7cb518",
      "#2a9d8f",
      "#264653",
    ]
      .map((color) => `<i style="background: ${color}"></i>`)
      .join("")}`,
  );
  const picture = await page.screenshot();
  await context.close();
  return picture;
}
