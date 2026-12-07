import { test, expect, origin, repositoryQuery } from "./connected";

test("Markdown renders Mermaid topology in the workbench and anonymous share", async ({
  page,
  browser,
}) => {
  const anonymous = await browser.newContext({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
  });
  try {
    const shared = await anonymous.newPage();
    await page.emulateMedia({ colorScheme: "light" });
    await shared.emulateMedia({ colorScheme: "dark" });
    await page.goto(
      `/?${repositoryQuery}&m=changes&c=document-reader&ct=file%3Aresearch.md`,
    );
    await shared.goto(
      "/share?repository=https%3A%2F%2Fgithub.com%2Facme%2Ffixture&change=document-reader&integrationBranch=develop&ct=file%3Aresearch.md",
    );

    for (const reader of [page, shared]) {
      const image = reader.getByRole("img", { name: "Mermaid 图表" });
      await expect(image).toBeVisible();
      const svg = await image.evaluate(async (element: HTMLImageElement) => {
        await element.decode();
        const markup = decodeURIComponent(
          element.src.split(",").slice(1).join(","),
        );
        const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
        return {
          width: element.naturalWidth,
          markup,
          background: doc.documentElement.getAttribute("style"),
          label: doc.querySelector(".cluster")?.textContent,
          arrows: doc.querySelectorAll("[marker-start][marker-end]").length,
          lines: doc.querySelector('g[id*="-flowchart-Gateway-"]')?.textContent,
        };
      });
      expect(svg.width).toBeGreaterThan(390);
      expect(
        await image.evaluate((element) => element.clientWidth <= innerWidth),
      ).toBe(true);
      expect(svg.label).toContain("独立实例");
      expect(svg.arrows).toBe(5);
      expect(svg.lines).toContain("网关");
      expect(svg.lines).toContain("鉴权 / 路由");
      expect(svg.markup).toContain(reader === page ? "#fffdfb" : "#292525");
      expect(svg.background).toContain(
        reader === page ? "rgb(248, 248, 246)" : "rgb(25, 25, 27)",
      );
      await expect(
        reader.getByText("Mermaid 图表渲染失败，已显示源码。"),
      ).toBeVisible();
      await expect(
        reader.locator("pre code").filter({ hasText: "Plain --> Text" }),
      ).toBeVisible();

      await reader.getByText("查看图表源码", { exact: true }).click();
      await expect(
        reader.locator("pre code").filter({ hasText: "跨实例单跳转发" }),
      ).toBeVisible();
      await image.click();
      await expect(
        reader.getByRole("dialog", { name: "Mermaid 图表" }),
      ).toBeVisible();
      await reader.keyboard.press("Escape");
      await expect(
        reader.getByRole("dialog", { name: "Mermaid 图表" }),
      ).toHaveCount(0);
    }

    await shared.emulateMedia({ colorScheme: "light" });
    await expect(
      shared.getByRole("img", { name: "Mermaid 图表" }),
    ).toHaveAttribute("src", /%23fffdfb/);
  } finally {
    await anonymous.close();
  }
});
