"use strict";

async function waitForExample(page) {
  // load/DOMContentLoaded do not await the examples fetch. Native also starts
  // an automatic generation from that response; neither may race the test.
  await page.waitForFunction(()=>typeof samples!=="undefined" && Object.hasOwn(samples,"linear") &&
    document.querySelector("#source").value.length>0 && !busy);
}
module.exports={waitForExample};
