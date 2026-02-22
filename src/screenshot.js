import { chromium } from 'playwright';

export async function captureScreenshot(url) {
  let browser = null;

  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    console.error('Failed to launch browser:', err);
    return null;
  }

  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    const buffer = await page.screenshot({ fullPage: true });
    return buffer;
  } catch (err) {
    console.error('Failed to capture screenshot:', err);
    return null;
  } finally {
    await browser.close();
  }
}

export default { captureScreenshot };
