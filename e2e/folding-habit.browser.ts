import { expect, test, type Page } from "@playwright/test";

interface HabitSnapshot {
  presetId?: string;
  frame: number;
  canvas2d: boolean;
  maximumHeight: number;
  finite: boolean;
}

async function readSnapshot(page: Page): Promise<HabitSnapshot> {
  return page.evaluate(() => {
    const debugWindow = window as typeof window & {
      __presetId?: string;
      __engine?: {
        getState(): {
          time: { frame: number };
          topology: {
            nodes: Array<{ position: { x: number; y: number; z: number } }>;
          };
        };
      };
    };
    const state = debugWindow.__engine?.getState();
    const canvas = document.querySelector<HTMLCanvasElement>("#wallpaper");
    let maximumHeight = 0;
    let finite = true;
    for (const node of state?.topology.nodes ?? []) {
      const { x, y, z } = node.position;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
        finite = false;
      maximumHeight = Math.max(maximumHeight, Math.abs(z));
    }
    return {
      presetId: debugWindow.__presetId,
      frame: state?.time.frame ?? 0,
      // getContext returns the existing context of the same kind, or null.
      canvas2d: Boolean(canvas?.getContext("2d")),
      maximumHeight,
      finite,
    };
  });
}

test("Folding Habit draws its sheet and folds where the pointer draws", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?preset=habit");
  await page.waitForFunction(() => {
    const debugWindow = window as typeof window & {
      __presetId?: string;
      __engine?: { getState(): { time: { frame: number } } };
    };
    return (
      debugWindow.__presetId === "folding-habit" &&
      (debugWindow.__engine?.getState().time.frame ?? 0) >= 2
    );
  });

  const initial = await readSnapshot(page);
  expect(initial.canvas2d).toBe(true);
  expect(initial.finite).toBe(true);

  // Draw a fold across the middle of the sheet.
  await page.mouse.move(420, 340);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(420 + step * 30, 340 + step * 6);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();

  await expect
    .poll(async () => (await readSnapshot(page)).maximumHeight, {
      // A fold already open finishes before the drawn one starts.
      timeout: 20_000,
    })
    .toBeGreaterThan(1);

  await page.waitForTimeout(2500);
  const folded = await readSnapshot(page);
  expect(folded.finite).toBe(true);
  await testInfo.attach("folding-habit-after-drag", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await page.screenshot({
    path: testInfo.outputPath("folding-habit-after-drag.png"),
  });
});
