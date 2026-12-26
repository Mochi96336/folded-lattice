import { expect, test, type Page } from "@playwright/test";

/** Brightest red channel in a small square around a point of the wallpaper. */
async function brightnessNear(page: Page, x: number, y: number): Promise<number> {
  return page.evaluate(
    ([px, py]) => {
      const canvas = document.querySelector<HTMLCanvasElement>("#wallpaper");
      if (!canvas) return -1;
      const scaleX = canvas.width / canvas.clientWidth;
      const scaleY = canvas.height / canvas.clientHeight;
      const copy = document.createElement("canvas");
      copy.width = 9;
      copy.height = 9;
      const context = copy.getContext("2d")!;
      context.drawImage(
        canvas,
        (px! - 4) * scaleX,
        (py! - 4) * scaleY,
        9 * scaleX,
        9 * scaleY,
        0,
        0,
        9,
        9,
      );
      const data = context.getImageData(0, 0, 9, 9).data;
      let brightest = 0;
      for (let index = 0; index < data.length; index += 4) {
        brightest = Math.max(brightest, data[index]!);
      }
      return brightest;
    },
    [x, y],
  );
}

test("Stress Cartography draws on a 2D canvas and puts a load where it is pressed", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?preset=stress");
  await page.waitForFunction(() => {
    const debugWindow = window as typeof window & {
      __presetId?: string;
      __engine?: { getState(): { time: { frame: number } } };
    };
    return (
      debugWindow.__presetId === "stress-cartography" &&
      (debugWindow.__engine?.getState().time.frame ?? 0) >= 2
    );
  });

  const canvas2d = await page.evaluate(() =>
    Boolean(document.querySelector<HTMLCanvasElement>("#wallpaper")?.getContext("2d")),
  );
  expect(canvas2d).toBe(true);

  // Press and hold: the press is a load, drawn as a bright point under it.
  await page.mouse.move(640, 360);
  await page.mouse.down();
  await expect
    .poll(() => brightnessNear(page, 640, 360), { timeout: 10_000 })
    .toBeGreaterThan(180);
  await page.waitForTimeout(1500);
  await page.mouse.up();

  await testInfo.attach("stress-cartography-press", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  expect(errors).toEqual([]);
});
