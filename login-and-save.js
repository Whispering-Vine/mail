const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

async function main() {
  const {TOCK_EMAIL,TOCK_PASSWORD} = process.env;
  if (!TOCK_EMAIL || !TOCK_PASSWORD) throw Error("Tock login configuration missing.");
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.goto("https://dashboard.exploretock.com/login?continueTo=%2Fapp%2Fguests%2Fdirectory");
    console.log("Login page loaded");
    await page.getByTestId("login-email-input").fill(TOCK_EMAIL);
    console.log("Email entered");
    await page.getByTestId("login-submit-button").click();
    console.log("Email submitted");
    await page.getByTestId("login-password-input").fill(TOCK_PASSWORD);
    console.log("Password entered");
    await page.getByTestId("login-submit-button").click();
    console.log("Login submitted");
    await page.waitForURL(url=>url.hostname==="dashboard.exploretock.com"&&!url.pathname.includes("/login"),{timeout:30000});
    console.log("Login completed");
    await page.goto("https://dashboard.exploretock.com/app/guests/directory");
    await page.getByText("Whispering Vine - West 4th Street",{exact:true}).first().waitFor({timeout:20000});
    for (const [route,button,filename] of [
      ["/app/guests/directory","Download","guest-directory.csv"],
      ["/venue/marketing","Download CSV","email-opt-in.csv"],
    ]) {
      await page.goto("https://dashboard.exploretock.com"+route);
      console.log("Opened export page",route);
      const [download] = await Promise.all([
        page.waitForEvent("download",{timeout:180000}),
        page.getByRole("button",{name:button,exact:true}).click(),
      ]);
      const target=path.resolve(__dirname,filename);
      await download.saveAs(target);
      fs.chmodSync(target,0o600);
      console.log("Verified download:",filename);
    }
  } finally { await browser.close(); }
}
main().catch(error=>{console.error("Tock browser export failed:",error.name);process.exitCode=1;});
